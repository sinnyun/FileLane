"""Three real reopen + Fit + folder-center click cycles; compare viewport and saved camera.
All generated projects, assets, app data and screenshots for this test stay in a unique OS TEMP directory.
"""
import asyncio,base64,hashlib,importlib.util,json,os,subprocess,sys,tempfile,uuid
from pathlib import Path
from playwright.async_api import async_playwright
root=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('hybrid',root/'scripts/canvas-p6-hybrid-acceptance.py')
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
b=h.base
import argparse, re
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("variant", nargs="?", default="production2", help="Name of a previously built isolated filelane-p6-<variant>.exe")
args=parser.parse_args()
variant=args.variant
if not re.fullmatch(r"[a-z0-9][a-z0-9-]*",variant): parser.error("invalid isolated variant")
if not (root/f"src-tauri/target/debug/filelane-p6-{variant}.exe").is_file(): parser.error("isolated executable missing; use scripts/build-canvas-p6.ps1 first")
b.ROOT=Path(tempfile.gettempdir())/f'filelane-p6-mixed-actions-{variant}';b.ROOT.mkdir(exist_ok=True)
run=uuid.uuid4().hex[:10];out=b.ROOT/run;out.mkdir()
rec=h.fixture(1000,run,'mixed-empty')
path=rec['workspaceFilePath']
initial=b.workspace_document(path)
files={i['id']:{'kind':i['kind'],'path':i['sourcePath']} for i in initial['items'] if i['sourcePath']}
def digest_files():
 return {k: hash_file(Path(v['path'])) for k,v in files.items()}
def hash_file(p):
 if p.is_dir():return ('dir',sorted(x.name for x in p.iterdir()))
 return hashlib.sha256(p.read_bytes()).hexdigest()
original_hash=digest_files()
def compact(i):
 return [i['native_nodes'],i['hybrid_static_count'],i['hybrid_layers'],i['minimap_nodes'],i['selected'],i['zoom']]
async def info(p):
 return compact(await h.stage_info(p))
async def prepare(p):
 await h.open_rec(p,rec)
 await h.arm_cold(p,rec,'mixed-empty')
 return dict(stage=await info(p),matrix=await b.transform(p),area=(await h.stage_info(p))['viewport_canvas'],persistedViewport=b.workspace_document(path).get('viewport'))
async def arm(p,id,selector=None):
 loc=p.locator(h.NATIVE+f'[data-id="{id}"]')
 if selector:loc=loc.locator(selector).first
 rect=await loc.bounding_box()
 if not rect:raise Exception('native target missing '+id)
 x=rect['x']+rect['width']*.5;y=rect['y']+rect['height']*.5
 hit=await p.evaluate("([x,y])=>{let e=document.elementFromPoint(x,y);return {id:e?.closest('.react-flow__node[data-id]')?.dataset.id,classname:e?.className?.toString(),title:e?.getAttribute('title')}}",[x,y])
 return x,y,hit
async def test(p,kind,action,id):
 pre=await prepare(p)
 selector='.fl-rf-image-body' if kind=='image' else None
 x,y,hit=await arm(p,id,selector)
 present=await p.locator(h.NATIVE+f'[data-id="{id}"]').count()
 await p.mouse.move(x,y);await p.wait_for_timeout(500)
 over=dict(stage=await info(p),matrix=await b.transform(p),area=(await h.stage_info(p))['viewport_canvas'])
 hit2=await p.evaluate("([x,y])=>{let e=document.elementFromPoint(x,y);return {id:e?.closest('.react-flow__node[data-id]')?.dataset.id,classname:e?.className?.toString()}}",[x,y])
 if hit2.get('id')!=id:raise Exception(f'{action} actual hit {hit2} != {id}')
 orig=b.saved_position(path,id); stats,_=await b.wait_workspace_quiet(path)
 extra={}
 if action=='click':
  await p.mouse.click(x,y)
 elif action=='right':
  await p.mouse.click(x,y,button='right')
 elif action=='double':
  await p.mouse.dblclick(x,y,delay=45)
 elif action=='drag':
  loc=p.locator(h.NATIVE+f'[data-id="{id}"]')
  before=await loc.bounding_box();vp=await b.transform(p)
  await p.mouse.down()
  await p.mouse.move(x+45,y+30,steps=24)
  mid=await loc.bounding_box();held=b.workspace_stamp(path)
  await p.mouse.up();await b.stable(p)
  end=await loc.bounding_box();expect={'x':orig['x']+(end['x']-before['x'])/vp['zoom'],'y':orig['y']+(end['y']-before['y'])/vp['zoom']}
  got,ok=await b.wait_saved_position(path,id,orig,expect,max(1,.5/vp['zoom']),12)
  extra.update(drag_before=before,drag_mid=mid,drag_end=end,expected=expect,persisted=got,saved=ok,quiet=stats==held)
 await p.wait_for_timeout(1200)
 after=dict(stage=await info(p),matrix=await b.transform(p),area=(await h.stage_info(p))['viewport_canvas'],persistedViewport=b.workspace_document(path).get('viewport'))
 menu=p.locator('.fl-context-menu');light=p.locator('[data-testid=rf-lightbox]')
 light_details=await light.inner_text() if await light.is_visible() else None
 image=await p.locator(h.NATIVE+f'[data-id="{id}"] img').evaluate_all("(xs)=>xs.map(x=>({alt:x.alt,complete:x.complete,w:x.naturalWidth,h:x.naturalHeight}))")
 await p.screenshot(path=str(out/f'{kind}-{action}.png'))
 latest=b.workspace_document(path)
 paths={i['id']:i['sourcePath'] for i in latest['items'] if i['sourcePath']}
 r=dict(kind=kind,action=action,id=id,before=pre,hit=hit,native_present=present,hover=over,hit_after_hover=hit2,after=after,
        menu=await menu.inner_text() if await menu.is_visible() else None,lightbox=light_details,image=image,
        paths_preserved=paths=={k:v['path'] for k,v in files.items()},assets_unchanged=original_hash==digest_files(),**extra)
 print(json.dumps(r,ensure_ascii=False),flush=True)
 return r
async def main():
 port=b.port();env=os.environ.copy()
 env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=f'--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'
 env['WEBVIEW2_USER_DATA_FOLDER']=str(out/'profile')
 proc=subprocess.Popen([str(root/f'src-tauri/target/debug/filelane-p6-{variant}.exe')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 results=[]
 try:
  await b.endpoint(port,proc)
  async with async_playwright() as pw:
   br=await pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
   p=next(pg for ctx in br.contexts for pg in ctx.pages if 'tauri.localhost' in pg.url)
   await p.evaluate("(r)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))}",rec)
   for k,a,id in [('folder','click','n502'),('folder','click','n502'),('folder','click','n502')]:
    try:results.append(await test(p,k,a,id))
    except Exception as e:print(json.dumps({'kind':k,'action':a,'error':str(e)}),flush=True);results.append({'kind':k,'action':a,'error':str(e)})
 finally:
  proc.terminate()
  try:proc.wait(timeout=8)
  except subprocess.TimeoutExpired:proc.kill();proc.wait()
  (out/'results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf8')
  print('EVIDENCE',out,flush=True)
asyncio.run(main())

