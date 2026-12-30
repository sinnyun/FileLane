"""Native FileLane thumbnail benchmark. Only accepts an isolated static test binary/profile.
Example: python scripts/test-thumbnail-perf-isolated.py --root "%TEMP%\\filelane-thumb-perf-XXXX" --exe baseline-v017.exe --label before
See docs/archive/evidence/thumbnail-perf-evidence/README.md. Requires Python, Pillow, psutil, Playwright.
"""
import argparse, asyncio, hashlib, io, json, os, socket, subprocess, tempfile, time, urllib.request, uuid
from pathlib import Path
from PIL import Image, ImageDraw
import psutil
from playwright.async_api import async_playwright

COUNT = 192
RUN = None
def within(path, root):
    path=Path(path).resolve()
    if path!=root and root not in path.parents: raise ValueError("Not an isolated path: "+str(path))
    return path

def stamp(path): return path.stat().st_mtime_ns // 1_000_000
def token(path,ms=None): return hashlib.sha256(f"{path}:{stamp(path) if ms is None else ms}:lod1".encode()).hexdigest()
def fixtures(out):
    dirs={k:out/'suite'/k for k in ('native','grid','probe','empty','uncached')}
    for d in dirs.values(): d.mkdir(exist_ok=True,parents=True)
    for i in range(COUNT):
        p=dirs['native']/f"perf-{i:03}.jpg"
        if not p.exists():
            im=Image.new('RGB',(2048,1536),((i*67)%230,(i*7)%160,(i*117)%210))
            d=ImageDraw.Draw(im)
            for x in range(0,2048,32):
                d.line((x,0,(x+761)%2048,1535),fill=((x+i)%256,(2*x+i)%256,217),width=3)
            d.text((50,50),p.stem,fill='white'); im.save(p,quality=89)
        q=dirs['grid']/p.name
        if not q.exists(): q.write_bytes(p.read_bytes())
        cold=dirs['uncached']/p.name
        if not cold.exists():cold.write_bytes(p.read_bytes())
    return dirs
def png(color):
    b=io.BytesIO(); Image.new('RGB',(160,120),color).save(b,format='PNG',compress_level=0); return b.getvalue()
def process_sample(proc):
    a=proc.cpu_times(); b=proc.io_counters()
    return time.perf_counter(),a.user+a.system,b.read_bytes,b.write_bytes
def delta(before,after):
    t=after[0]-before[0]
    return dict(wall_ms=round(t*1000,1),process_cpu_ms=round(1000*(after[1]-before[1]),1),
                process_core_pct=round(100*(after[1]-before[1])/t,1),process_read_bytes=after[2]-before[2],process_write_bytes=after[3]-before[3])
def seed(cache_dir,paths):
    # Recreate only these synthetic unmarked caches, never touch normal/global app files.
    result={}
    for p in paths:
        target=within(cache_dir/(token(p)+'.png'),RUN/'app')
        with Image.open(p) as im: im.thumbnail((256,256)); im.save(target,'PNG')
        result[target]=target.read_bytes()
    return result
IPC="([c,p])=>window.__TAURI_INTERNALS__.invoke('ipc_invoke',{command:c,payload:p})"
EVENTS="""async()=>{const a=window.__TAURI_INTERNALS__; window.thumbProbeEvents=[];
await a.invoke('plugin:event|listen',{event:'ipc:push',target:{kind:'Any'},handler:a.transformCallback(e=>{
 if(e.payload?.event==='thumb:batch-ready') for(const v of e.payload.payload.items){
 window.thumbProbeEvents.push({id:v.id,t:performance.now(),ok:!!v.cachePath});}})});}"""
GRIDMON="""({suffix,minIndex,mode})=>{
 window.perfGridResult=null;let start=performance.now(),frames=[],counts=[],first=null,maxGap=0,prev=start;
 const arm=()=>{start=prev=performance.now();requestAnimationFrame(sample)};document.addEventListener(mode==='scroll_last'?'scroll':'dblclick',arm,{capture:true,once:true});
 const sample=()=>{const now=performance.now(); maxGap=Math.max(maxGap,now-prev);prev=now;
 const s=document.querySelector('.fl-fb-scroll');const sr=s?.getBoundingClientRect();
 const cards=[...document.querySelectorAll('.fl-fb-card[data-item-id]')].filter(c=>{
 const name=c.dataset.itemId.match(/perf-(\\d{3})\\.jpg$/i); if(!name||+name[1]<minIndex)return false;
 const r=c.querySelector('.fl-fb-thumb')?.getBoundingClientRect();return r&&sr&&r.bottom>sr.top+1&&r.top<sr.bottom-1&&r.right>sr.left&&r.left<sr.right;});
 const good=cards.filter(c=>[...c.querySelectorAll('img')].some(i=>i.complete&&i.naturalWidth)).length;
 if(cards.length){if(first===null)first=now-start; counts.push([Math.round(now-start),cards.length,good]);}
 if(cards.length&&good===cards.length){window.perfGridResult={visible:good,first_cards_ms:Math.round(first),first_ready_ms:counts.find(x=>x[2]>0)?.[0],half_ready_ms:counts.find(x=>x[2]>=good*.5)?.[0],all_ready_ms:Math.round(now-start),max_frame_gap_ms:Math.round(maxGap)}; return;}
 if(now-start>30000){window.perfGridResult={error:'Timed out waiting for visible images',last:counts.slice(-1)};return;}
 requestAnimationFrame(sample);};
}"""
async def wait(page,expr,arg=None,timeout=30):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        if await page.evaluate(expr,arg):return
        await asyncio.sleep(.025)
    raise TimeoutError(expr)
async def surface(page,proc,dirs,label,out,report):
    async def ipc(c,p=None):return await page.evaluate(IPC,[c,p])
    h=await ipc('host:get-info')
    cache_dir=within(h['cacheDir'],out/'app')/'thumbnails'/'lod1'
    within(h['configDir'],out/'app');cache_dir.mkdir(parents=True,exist_ok=True)
    await page.evaluate(EVENTS)
    imgs=sorted(dirs['native'].glob('*.jpg'))
    seeds=seed(cache_dir,imgs)
    seeded_mtimes={p:p.stat().st_mtime_ns for p in seeds}
    def write_report():
        (out/(label+'.json')).write_text(json.dumps(report,indent=2),encoding='utf8')
    async def run_batch(phase):
        prefix=phase+'-'
        desc=[dict(id=prefix+str(i),sourcePath=str(p),archiveSource=None,mtimeMs=stamp(p),targetLod='lod1') for i,p in enumerate(imgs)]
        before=process_sample(proc)
        start=await page.evaluate('()=>performance.now()')
        reply=await ipc('thumb:request-batch',dict(items=desc))
        if not reply['queued']:raise AssertionError(reply)
        await wait(page,'([p,n])=>new Set(window.thumbProbeEvents.filter(i=>i.ok&&i.id.startsWith(p)).map(i=>i.id)).size===n',[prefix,len(imgs)],timeout=120)
        times=await page.evaluate('([p,t])=>window.thumbProbeEvents.filter(i=>i.id.startsWith(p)).map(i=>i.t-t).sort((a,b)=>a-b)',[prefix,start])
        r=delta(before,process_sample(proc));r.update(count=len(times),p50_ready_ms=round(times[len(times)//2]),p95_ready_ms=round(times[int(.95*(len(times)-1))]),all_ready_ms=round(times[-1]))
        report[phase]=r; print(phase,r,flush=True);write_report()
    # Old caches only for the legacy trial. Measure idle with no queued work.
    await asyncio.sleep(1.3);before=process_sample(proc);await asyncio.sleep(2.5)
    report['idle_before_open']=delta(before,process_sample(proc))
    await run_batch('legacy')
    r=report['legacy']
    r['cache_files_rewritten']=sum(path.read_bytes()!=data or path.stat().st_mtime_ns!=seeded_mtimes[path] for path,data in seeds.items())
    r['cache_bytes_identical']=sum(path.read_bytes()==data for path,data in seeds.items())
    write_report()
    await run_batch('reopen')
    # Different source paths, exact same fixtures, genuinely missing disk caches.
    cold=out/'suite'/'cold_batch';cold.mkdir(exist_ok=True)
    for p in imgs:
        dst=cold/p.name
        if not dst.exists(): dst.write_bytes(p.read_bytes())
    imgs=sorted(cold.glob('*.jpg'))
    for p in imgs:
        target=within(cache_dir/(token(p)+'.png'),out/'app')
        if target.exists():target.unlink()
    await run_batch('cold')
    grid=sorted(dirs['grid'].glob('*.jpg'))
    # Browser workspace may normalize Windows paths; seed both spellings. Only the one used is touched.
    seeds=seed(cache_dir,grid)
    for p in grid:
        real=cache_dir/(token(p)+'.png');other=cache_dir/(token(p.as_posix(),stamp(p))+'.png')
        if other!=real:other.write_bytes(seeds[real]);seeds[other]=seeds[real]
    for p in sorted(dirs['uncached'].glob('*.jpg')):
        for fingerprint in {token(p),token(p.as_posix(),stamp(p))}:
            candidate=within(cache_dir/(fingerprint+'.png'),out/'app')
            if candidate.is_file():candidate.unlink()
    def tabs(i,p):return dict(tabs=[dict(id=i,path=str(p),viewMode='grid',groupBy='none',zoom=100,sortBy='name',sortDir='asc',query='')],activeTabId=i)
    state=dict(layoutMode='single',activePane='left',splitRatio=.5,sidebarOpen=False,previewOpen=False,panes=dict(left=tabs('l',out/'suite'),right=tabs('r',dirs['empty'])))
    await page.evaluate("(s)=>localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(s))",state)
    await page.reload(wait_until='domcontentloaded')
    await page.get_by_role('button',name='浏览',exact=True).click(timeout=30000)
    async def go_directory(name):
        await page.locator(f'.fl-fb-card[data-item-id$="{name}"]').first.dblclick(timeout=10000)
    async def go_up():
        button=page.get_by_role('button',name='上级文件夹',exact=True)
        if await button.count():await button.first.click()
        else:await page.keyboard.press('Alt+ArrowUp')
        await page.locator('.fl-fb-card[data-item-id$="grid"]').first.wait_for(timeout=6000)
    async def grid_phase(phase,action,minidx=0):
        await page.evaluate(GRIDMON,dict(suffix='grid',minIndex=minidx,mode=phase))
        before=process_sample(proc);await action()
        await wait(page,'()=>window.perfGridResult!==null',timeout=35)
        r=await page.evaluate('window.perfGridResult');r.update(delta(before,process_sample(proc)));report[phase]=r
        print(phase,r,flush=True);write_report()
        if 'error' in r:raise AssertionError(r)
    await grid_phase('visible_legacy',lambda:go_directory('grid'))
    # Capture just this synthetic surface, never the user's desktop.
    await page.locator('.fl-fb-scroll').first.screenshot(path=out/(label+'-grid.png'))
    await asyncio.sleep(.7)
    report['grid_files_rewritten_first_view']=sum(p.read_bytes()!=b for p,b in seeds.items())
    async def scroll():
        await page.locator('.fl-fb-scroll').first.evaluate('s=>s.scrollTo(0,s.scrollHeight)')
    await grid_phase('scroll_last',scroll,COUNT//2)
    await go_up();await grid_phase('visible_revisit',lambda:go_directory('grid'));await go_up()
    await grid_phase('visible_cold',lambda:go_directory('uncached'));await go_up()
    probe=dirs['probe']/'probe-color.png';probe.write_bytes(png('red'))
    await go_directory('probe');img=page.locator('.fl-fb-card[data-item-id$="probe-color.png"] img').first
    async def color(channel):
        end=time.monotonic()+18
        while time.monotonic()<end:
            if await img.count() and await img.is_visible() and await img.evaluate('i=>i.complete&&i.naturalWidth>0'):
                shot=await img.screenshot(timeout=2500)
                with Image.open(io.BytesIO(shot)) as im:
                    values=list(im.convert('RGB').resize((16,16)).getdata())
                    if sum(a[channel]>max(a[(channel+1)%3],a[(channel+2)%3])+50 for a in values)>100:return
            await asyncio.sleep(.15)
        raise AssertionError('displayed probe pixels did not change')
    await color(0); old=probe.stat();v1=await img.get_attribute('src')
    probe.write_bytes(png('blue'));os.utime(probe,ns=(old.st_atime_ns,old.st_mtime_ns))
    start=time.monotonic();await color(2)
    report['external_overwrite']=dict(red_to_blue=True,same_path=True,same_byte_count=old.st_size==probe.stat().st_size,same_mtime=old.st_mtime_ns==probe.stat().st_mtime_ns,asset_url_changed=v1!=await img.get_attribute('src'),observed_ms=round(1000*(time.monotonic()-start)));write_report()

async def run(args):
    global RUN
    out=RUN=Path(args.root).resolve();tmp=Path(tempfile.gettempdir()).resolve()
    assert out.parent==tmp and out.name.startswith('filelane-thumb-perf-')
    exe=within(out/args.exe,out); assert exe.is_file() and args.label.isalnum()
    cfg=json.loads((out/'override.json').read_text(encoding='utf-8-sig'))
    assert cfg['identifier']=='dev.filelane.thumbnail-benchmark' and Path(cfg['app']['appDirectoriesOverride']).resolve()==out/'app'
    assert b'dev.filelane.thumbnail-benchmark' in exe.read_bytes(), 'Build the special test binary first; never use normal FileLane'
    dirs=fixtures(out)
    with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    env=dict(os.environ,WEBVIEW2_USER_DATA_FOLDER=str(out/('web-'+args.label+'-'+uuid.uuid4().hex[:8])),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-address=127.0.0.1 --remote-debugging-port={port} --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows')
    child=subprocess.Popen([str(exe)],cwd=out,env=env);proc=psutil.Process(child.pid)
    report=dict(label=args.label,binary_sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),inputs=COUNT,image_size='2048x1536 JPEG',fixture_sha256=hashlib.sha256(b''.join(hashlib.sha256(p.read_bytes()).digest() for p in sorted(dirs['native'].glob('*.jpg')))).hexdigest())
    try:
        for _ in range(100):
            if child.poll()!=None:raise RuntimeError(f'private app exited {child.returncode}')
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/version',timeout=.35):break
            except OSError:await asyncio.sleep(.25)
        async with async_playwright() as pw:
            b=await pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
            page=next(p for c in b.contexts for p in c.pages if 'tauri.localhost' in p.url or 'tauri://localhost' in p.url)
            await wait(page,'()=>!!window.__TAURI_INTERNALS__')
            try:await surface(page,proc,dirs,args.label,out,report)
            except Exception as err:
                report['error']=str(err);(out/(args.label+'.json')).write_text(json.dumps(report,indent=2),encoding='utf8')
                (out/(args.label+'-ui.txt')).write_text(await page.locator('body').inner_text(),encoding='utf8')
                raise
    finally:
        for p in reversed([proc,*proc.children(recursive=True)]):
            try:p.terminate()
            except psutil.NoSuchProcess: pass
if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('--root',required=True);a.add_argument('--exe',required=True);a.add_argument('--label',required=True);asyncio.run(run(a.parse_args()))
