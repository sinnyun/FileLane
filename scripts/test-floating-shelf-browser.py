"""Headless Chromium integration for the temporary file collection tray.
Run from repository root: python -B scripts/test-floating-shelf-browser.py.
Only synthetic aliases and an isolated browser profile are used. Bridge records
requests, never touches the real filesystem or clipboard, and OLE is not tested.
"""
import asyncio
import base64
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.request import urlopen

from playwright.async_api import async_playwright, expect

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('markup_host', HERE/'test-browser-markup-isolated.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)

SHELF_KEY = 'filelane.shelf.v1'
PANEL = '[data-floating-panel-id="shelf"]'
DROP = '[data-drop-shelf]'


async def run_ui(page, out, record):
    evidence = []
    def ok(name, **detail):
        evidence.append(dict(check=name, **detail))
        (out/'checks.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf8')
        print('PASS',name,flush=True)
    async def shelf_items():
        return await page.evaluate("()=>JSON.parse(sessionStorage.getItem('filelane.shelf.v1')||'[]')")
    async def calls():
        return await page.evaluate('()=>window.__shelfTrace')
    def file(scope,name):
        return scope.locator('[data-item-id], [data-marquee-key]').filter(has_text=name).first
    async def hit(locator):
        await locator.scroll_into_view_if_needed()
        return await locator.evaluate("""e=>{const r=e.getBoundingClientRect();
        for(const fx of [.5,.25,.75,.1,.9])for(const fy of [.5,.25,.75,.1,.9]){
          const x=r.x+r.width*fx,y=r.y+r.height*fy;if(e.contains(document.elementFromPoint(x,y)))return [x,y]
        } throw Error('no exposed hit target: '+e.className)}""")
    async def gesture(src,dest,escape=False,alt=False):
        start=await hit(src); end=await hit(dest)
        await page.mouse.move(*start); await page.mouse.down()
        if alt: await page.keyboard.down('Alt')
        try:
            await page.mouse.move(*end,steps=18)
            if escape: await page.keyboard.press('Escape')
        finally:
            if alt: await page.keyboard.up('Alt')
            await page.mouse.up()
    async def wait_items(n):
        for _ in range(50):
            items=await shelf_items()
            if len(items)==n:return items
            await asyncio.sleep(.08)
        raise AssertionError(f'expected {n} references; got {items!r}')

    await page.evaluate("""([p,s])=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([p]));localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(s));sessionStorage.removeItem('filelane.shelf.v1');
      localStorage.setItem('filelane.floatingPanel.shelf.v1',JSON.stringify({x:905,y:120,width:510,height:590}))}""", [record['project'],host.state(record)])
    await page.reload(wait_until='domcontentloaded')
    nav=page.get_by_label('工作空间')
    await nav.get_by_role('button',name='浏览',exact=True).click()
    workspace=page.get_by_test_id('browser-workspace')
    browser=workspace.get_by_test_id('bw-pane-left')
    await expect(host.item(browser,'原浏览标记.txt')).to_be_visible(timeout=20000)
    trigger=workspace.get_by_role('button',name=re.compile('^收集篮'))
    await trigger.click()
    panel=page.locator(PANEL)
    await expect(panel).to_be_visible()
    await expect(panel.locator(DROP)).to_be_visible()
    await expect(panel.locator('[data-floating-panel-resize]')).to_have_count(8)
    assert await shelf_items()==[]
    ok('shared floating panel opens even empty, exposes drop surface and 8 resize handles')

    src=host.item(browser,'原浏览标记.txt')
    await gesture(src,panel.locator(DROP))
    got=(await wait_items(1))[0]
    assert got['path'].endswith('原浏览标记.txt')
    await expect(file(panel,'原浏览标记.txt')).to_be_visible()
    assert not any(c[0] in ('fs:move-entry','fs:copy-entry','fs:delete-entry') for c in await calls())
    await gesture(src,panel.locator(DROP))
    assert len(await shelf_items())==1
    await gesture(host.item(browser,'结构.json'),panel.locator(DROP),escape=True)
    assert len(await shelf_items())==1
    ok('browser pointer drop stores a path reference, duplicate and Esc add no duplicate or mutation')

    # External system notification routed with physical coordinates. This calls
    # the actual router and registered recipients, rather than simulating OLE.
    await panel.locator(DROP).evaluate("""e=>{const r=e.getBoundingClientRect(),s=devicePixelRatio;
      window.__shelfExternal({type:'drop',position:{x:(r.x+r.width*.5)*s,y:(r.y+r.height*.55)*s},
      paths:['F:/外部验收/外部.txt','f:/外部验收/外部.txt','F:/外部验收/文件夹']})}""")
    got=await wait_items(3)
    assert any(i['isDir'] and i['path'].endswith('文件夹') for i in got),got
    await panel.locator(DROP).evaluate("""e=>{const r=e.getBoundingClientRect(),s=devicePixelRatio;
      window.__shelfExternal({type:'drop',position:{x:(r.x+r.width*.5)*s,y:(r.y+r.height*.55)*s},paths:[]})}""")
    assert len(await shelf_items())==3
    ok('actual external router physical-coordinate receipt, canonical duplicate and empty drop; external directory kind retained')
    search=panel.get_by_placeholder('搜索收集文件')
    await search.fill('外部.txt')
    await expect(file(panel,'外部.txt')).to_be_visible()
    await expect(file(panel,'原浏览标记.txt')).to_have_count(0)
    await search.fill('')
    view=panel.locator('summary[aria-label^="视图模式"]')
    await view.click()
    await panel.get_by_role('button',name='列表',exact=True).click()
    await expect(panel.locator('.fl-fb-grid[data-view="list"]')).to_be_visible()
    if not await view.evaluate('e=>e.closest("details").open'): await view.click()
    await panel.get_by_role('button',name='网格',exact=True).click()
    if await view.evaluate('e=>e.closest("details").open'): await view.click()
    await expect(panel.locator('.fl-fb-grid[data-view="grid"]')).to_be_visible()
    ok('shared FileBrowserView search and grid/list controls actually update the shelf')

    # Browser target must be an exposed real directory. Copy's expected bridge
    # request is captured; no synthetic disk contents are mutated by collection.
    await gesture(file(panel,'原浏览标记.txt'),host.item(browser,'资料文件夹'))
    for _ in range(60):
        transfers=[c for c in await calls() if c[0]=='fs:copy-entry' or c[0]=='fs:tools' and c[1].get('op')=='transfer']
        if transfers: break
        await asyncio.sleep(.07)
    assert transfers and all(c[1].get('mode','copy')=='copy' for c in transfers),transfers
    assert any(str(c[1].get('targetDir') or c[1].get('target')).endswith('资料文件夹') for c in transfers),transfers
    assert len(await shelf_items())==3
    ok('shelf card drag to file browser chooses copy only, retains original reference and target folder')
    await file(panel,'原浏览标记.txt').click()
    await file(panel,'外部.txt').click(modifiers=['Control'])
    baseline=len([c for c in await calls() if c[0]=='fs:copy-entry' or c[0]=='fs:tools' and c[1].get('op')=='transfer'])
    await gesture(file(panel,'原浏览标记.txt'),host.item(browser,'资料文件夹'))
    for _ in range(55):
        allcopies=[c for c in await calls() if c[0]=='fs:copy-entry' or c[0]=='fs:tools' and c[1].get('op')=='transfer'][baseline:]
        if len(allcopies)>=2:break
        await asyncio.sleep(.08)
    assert len(allcopies)==2 and all(c[1].get('mode','copy')=='copy' for c in allcopies),allcopies
    assert len(await shelf_items())==3
    ok('Ctrl multiselection drag copies both selected references; shelf retains all references')
    await file(panel,'原浏览标记.txt').click()

    # Native outbound handoff through Alt. A test bridge logs fs:drag; no actual
    # OS data object or recipient is involved in headless Chromium.
    await gesture(file(panel,'原浏览标记.txt'),host.item(browser,'资料文件夹'),alt=True)
    await page.wait_for_timeout(200)
    drags=[r for r in await calls() if r[0]=='fs:drag']
    assert drags and any(p.endswith('原浏览标记.txt') for p in drags[-1][1]['paths'])
    ok('Alt-drag dispatches existing native drag command (mocked), no actual OLE handoff')

    rect0=await panel.bounding_box()
    title=panel.locator('[data-floating-panel-drag]')
    resize=panel.locator('[data-floating-panel-resize="se"]')
    x,y=await hit(title)
    await page.mouse.move(x,y);await page.mouse.down()
    await page.mouse.move(x-130,y+38,steps=12);await page.mouse.up()
    rect1=await panel.bounding_box()
    assert rect1['x']<rect0['x']-40,(rect0,rect1)
    x,y=await hit(resize)
    await page.mouse.move(x,y);await page.mouse.down()
    await page.mouse.move(x+25,y+22,steps=8);await page.mouse.up()
    rect2=await panel.bounding_box()
    assert rect2['width']>rect1['width']+10 and rect2['height']>rect1['height']+10
    await panel.screenshot(path=out/'floating-shelf.png')
    ok('floating panel physical title drag and corner resize',before=rect0,after=rect2)

    await nav.get_by_role('button',name='项目',exact=True).click()
    await expect(panel).to_have_count(1)
    assert len(await shelf_items())==3
    home=page.locator('.fl-project-home')
    if await home.is_visible(): await home.get_by_text(record['project']['name'],exact=True).first.click()
    canvas=page.locator('[data-drop-canvas]')
    await expect(canvas).to_be_visible(timeout=20000)
    assert len(await shelf_items())==3
    # Move one collected source into the project canvas at an uncovered pane coordinate.
    pane=page.locator('.react-flow__pane')
    xy=await pane.evaluate("""e=>{const r=e.getBoundingClientRect();
      for(let y=r.y+18;y<r.bottom-20;y+=24)for(let x=r.x+18;x<r.right-20;x+=24)
      if(document.elementFromPoint(x,y)===e)return[x,y];
      throw Error('no uncovered pane coordinate')}""")
    start=await hit(file(panel,'原浏览标记.txt'))
    await page.mouse.move(*start);await page.mouse.down();await page.mouse.move(*xy,steps=18);await page.mouse.up()
    await expect(page.locator('.react-flow__node').filter(has_text='原浏览标记')).to_be_visible(timeout=16000)
    assert len(await shelf_items())==3
    ok('same shelf in project; drag to canvas adds reference, not move; source remains in shelf')
    # Canvas file node is different from the browser source; dropping it onto
    # the shelf must restore its original canvas coordinates.
    preview=page.locator('.react-flow__node[data-id="preview-image"]')
    await expect(preview).to_be_visible()
    old_transform=await preview.evaluate('e=>e.style.transform')
    await gesture(preview,panel.locator(DROP))
    got=await wait_items(4)
    assert any(i['path'].endswith('聚焦图片.png') for i in got)
    assert await preview.evaluate('e=>e.style.transform')==old_transform
    ok('project disk node to shelf retains old node identity/position and records only source path')
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    child=folder.get_by_text('聚焦-02.txt',exact=True).first
    await expect(child).to_be_visible(timeout=10000)
    old_folder=await folder.evaluate('e=>e.style.transform')
    await gesture(child,panel.locator(DROP))
    got=await wait_items(5)
    assert any(i['path'].endswith('聚焦-02.txt') for i in got)
    assert await folder.evaluate('e=>e.style.transform')==old_folder
    ok('project folder internal file drag stores original file reference without repositioning folder')

    # Closure then reload retains references and last geometry. Actual focus
    # behavior may vary by surface; use the shared floating close button.
    await page.reload(wait_until='domcontentloaded')
    await nav.get_by_role('button',name='浏览',exact=True).click()
    await expect(host.item(browser,'原浏览标记.txt')).to_be_visible(timeout=20000)
    if not await panel.is_visible(): await trigger.click()
    await expect(panel).to_be_visible()
    assert len(await shelf_items())==5
    actual=await panel.bounding_box()
    assert all(abs(actual[k]-rect2[k])<2 for k in ['x','y','width','height']),(actual,rect2)
    await file(panel,'外部.txt').click()
    # Use remove/clear UI (shared session storage; never delete underlying file).
    remove=panel.get_by_role('button',name=re.compile('移出|移除'))
    if await remove.first.is_visible(): await remove.first.click()
    else: await page.keyboard.press('Delete')
    await wait_items(4)
    await panel.get_by_role('button',name=re.compile('清空')).click()
    await wait_items(0)
    assert not any(c[0] in ('fs:move-entry','fs:delete-entry') for c in await calls())
    ok('reload persists geometry and path list; remove/clear reference only, no delete command')
    await panel.get_by_role('button',name='关闭收集篮').click()
    await expect(panel).to_have_count(0)
    await gesture(host.item(browser,'原浏览标记.txt'),trigger)
    await expect(panel).to_be_visible()
    await wait_items(1)
    ok('drag to closed toolbar trigger automatically reopens the shelf and adds a reference')


async def main():
    out=Path(tempfile.mkdtemp(prefix='filelane-shelf-browser-'))
    print('EVIDENCE',out,flush=True)
    record, tree=host.fixture(out)
    before=host.focus.fingerprints(tree)
    root=HERE.parent
    listings={}
    for d in [tree,*[p for p in tree.rglob('*') if p.is_dir() and '.filelane' not in p.parts]]:
        rows=[]
        for p in d.iterdir():
            if p.name.startswith('.'):continue
            rows.append(dict(id=str(p),name=p.name,path=str(p),kind='folder' if p.is_dir() else 'image' if p.suffix=='.png' else 'file',
                             size=p.stat().st_size,mtimeMs=1700000000000,mimeType='image/png' if p.suffix=='.png' else None))
        listings[str(d)]=rows
    doc=json.loads(Path(record['project']['workspaceFilePath']).read_text(encoding='utf8'))
    png='data:image/png;base64,'+base64.b64encode((record['linked']/'聚焦图片.png').read_bytes()).decode()
    def alias(obj):
        return json.loads(json.dumps(obj,default=str,ensure_ascii=False).replace(json.dumps(str(tree),ensure_ascii=False)[1:-1],json.dumps(r'F:\演示资料',ensure_ascii=False)[1:-1]))
    record=alias(record); listings=alias(listings); doc=alias(doc)
    bridge=r"""
const _shelfListings=LISTINGS,_shelfDoc=PROJECT,_shelfPath=WORKSPACEPATH;
const _originMock=BridgeService.prototype.invokeMock;
window.__shelfTrace=[];
BridgeService.prototype.isTauri=function(){return true};
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.toAssetUrl=function(p){return p.endsWith('聚焦图片.png')?SYNTHETICIMAGE:''};
BridgeService.prototype.invoke=async function(command,req){
 window.__shelfTrace.push([command,structuredClone(req??{})]);
 const exact=(a,b)=>String(a).replaceAll('\\','/').toLowerCase()===String(b).replaceAll('\\','/').toLowerCase();
 const external=[{id:'ext-file',name:'外部.txt',path:'F:/外部验收/外部.txt',kind:'file',size:30,mtimeMs:1700000000000},{id:'ext-folder',name:'文件夹',path:'F:/外部验收/文件夹',kind:'folder',size:0,mtimeMs:1700000000000}];
 const row=p=>[...Object.values(_shelfListings).flat(),...external].find(x=>exact(x.path,p));
 if(command==='host:list-quick-access')return{entries:[{id:'synthetic',label:'示例项目',path:_shelfDoc.rootPath}]};
 if(command==='fs:list-children'){const key=Object.keys(_shelfListings).find(k=>exact(k,req.parentPath)),rows=key?_shelfListings[key]:exact(req.parentPath,'F:/外部验收')?external:[]; return{entries:rows.slice(req.offset||0,(req.offset||0)+(req.limit||500)),parentPath:req.parentPath,totalCount:rows.length,directFolderCount:rows.filter(r=>r.kind==='folder').length,directFileCount:rows.filter(r=>r.kind!=='folder').length,totalRecursiveCount:rows.length}};
 if(command==='host:file-identities')return req.paths.map(p=>p.toLowerCase());
 if(command==='host:open-workspace'){if(req.path===_shelfPath)return structuredClone(_shelfDoc);throw Error('WORKSPACE_NOT_FOUND')}
 if(command==='fs:windows-search')return{entries:[],totalCount:0};
 if(command==='fs:move-entry'||command==='fs:delete-entry')throw Error('Unsafe operation in isolated bridge');
 if(command==='fs:copy-entry'||(command==='fs:tools'&&req.op==='transfer')){const p=req.sourcePath||req.paths?.[0],target=req.targetDir||req.target; if(req.mode==='move')throw Error('unexpected move');return{changed:true,newPath:target+'\\'+p.split(/[\\/]/).at(-1)}}
 if(command==='fs:drag')return{started:true};
 if(command==='fs:tools'&&req.op==='stat'){const found=row(req.paths?.[0]||req.target);return{changed:!!found,kind:found?.kind,isDir:found?.kind==='folder',entry:found,entries:found?[found]:[]}}
 return _originMock.call(this,command,req)
};
""".replace('LISTINGS',json.dumps(listings,ensure_ascii=True)).replace('PROJECT',json.dumps(doc,ensure_ascii=True)).replace('WORKSPACEPATH',json.dumps(record['project']['workspaceFilePath'])).replace('SYNTHETICIMAGE',json.dumps(png))
    # This method exposes the production receiver set to the isolated test
    # transport, bypassing only actual native Tauri webview event transport.
    router=""";const __shelfTestRouter=createExternalDropRouter(receivers,()=>{});window.__shelfExternal=(payload)=>__shelfTestRouter.receive(payload);"""
    port=host.host.port()
    cfg=dict(optimizeDeps={'include':['@xyflow/system']},root=str(root),configFile=str(root/'vite.config.ts'),cacheDir=str(out/'vite-cache'),server=dict(host='127.0.0.1',port=port,strictPort=True))
    runner=out/'vite.mjs'
    runner.write_text('import {createServer} from '+json.dumps((root/'node_modules/vite/dist/node/index.js').as_uri())+';const s=await createServer('+json.dumps(cfg)+');await s.listen();',encoding='utf8')
    with (out/'vite.log').open('wb') as log:
        process=subprocess.Popen([shutil.which('node'),str(runner)],cwd=root,stdout=log,stderr=log,stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            url=f'http://127.0.0.1:{port}'
            for _ in range(150):
                if process.poll() is not None:raise RuntimeError('private Vite exited')
                try:
                    with urlopen(url,timeout=.5):break
                except OSError:await asyncio.sleep(.2)
            async with async_playwright() as pw:
                chrome=await pw.chromium.launch(channel='chrome',headless=True)
                try:
                    page=await chrome.new_page(viewport={'width':1440,'height':900})
                    async def append_route(route,code):
                        response=await route.fetch()
                        await route.fulfill(response=response,body=(await response.text())+'\n'+code)
                    await page.route('**/src/core/services/bridge.service.ts*',lambda r:append_route(r,bridge))
                    await page.route('**/src/core/file-tools/externalDrop.ts*',lambda r:append_route(r,router))
                    await page.goto(url,wait_until='domcontentloaded')
                    try: await run_ui(page,out,record)
                    except Exception:
                        await page.screenshot(path=out/'failure.png')
                        (out/'failure-ui.txt').write_text(await page.locator('body').inner_text(),encoding='utf8')
                        (out/'trace.json').write_text(json.dumps(await page.evaluate('window.__shelfTrace'),ensure_ascii=False,indent=2),encoding='utf8')
                        raise
                finally: await chrome.close()
            assert host.focus.fingerprints(tree)==before
            print('PASS unchanged source fixture SHA-256; headless Chromium/mocked bridge only',flush=True)
        finally:
            process.terminate()
            try:process.wait(timeout=8)
            except subprocess.TimeoutExpired:process.kill()
if __name__=='__main__':asyncio.run(main())
