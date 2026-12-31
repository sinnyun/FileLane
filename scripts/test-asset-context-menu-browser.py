"""Real Chromium pointer/keyboard on FileLane's asset library; desktop IPC is simulated.
Run: python -B scripts/test-asset-context-menu-browser.py
No access to real assets, shell, clipboard, or the user's desktop. Evidence goes to TEMP.
"""
import asyncio, json, re, shutil, socket, subprocess, tempfile
from pathlib import Path
from urllib.request import urlopen
from playwright.async_api import async_playwright, expect

BRIDGE = r"""
const oldMock=BridgeService.prototype.invokeMock;
const rows=[
 ['managed','托管海报','D:/demo/files/asset-id/poster.jpg','managed','online'],
 ['indexed','索引图','E:/demo/photo.png','indexed','online'],
 ['offline','离线图','E:/demo/missing.png','indexed','offline'],
 ['palette','配色',null,'managed','online'],
];
const entries=rows.map(([id,title,sourcePath,storageMode,status])=>({id,title,sourcePath,storageMode,
  kind:id==='palette'?'palette':'asset',category:'demo',tags:[],createdAt:'2026-12-30',updatedAt:'2026-12-30',
  diskIdentity:{status},fileMeta:{thumbState:'none'},...(id==='palette'?{paletteColors:['#844444']}: {})}));
window.__assetCalls=[];
BridgeService.prototype.isTauri=()=>true;
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.invoke=async function(cmd,p){
 window.__assetCalls.push([cmd,p]);
 switch(cmd){
 case 'asset-vault:list': return {activeVaultId:'v',vaults:[{id:'v',name:'示例库',dir:'D:/demo',active:true,exists:true,entryCount:entries.length}]};
 case 'asset-vault:get-facets': return {vaultId:'v',vaultName:'示例库',vaultDir:'D:/demo',totalCount:entries.length,totalBytes:1234,sources:[],virtualFolders:[],smartFolders:[],collections:[],categories:[],tags:[],exts:[],kinds:[],statuses:[],storageModes:[]};
 case 'asset-vault:query-layout': return {vaultId:'v',totalCount:entries.length,elapsedMs:1,items:entries.map(e=>({id:e.id,kind:e.kind,thumbState:'none',aspectRatio:1.33,isDir:false,ext:e.sourcePath?.split('.').at(-1)||'',storageMode:e.storageMode,status:e.diskIdentity.status,rev:e.updatedAt}))};
 case 'asset-vault:fetch-window': return {vaultId:'v',entries:entries.filter(e=>p.ids.includes(e.id))};
 case 'asset-vault:batch-mutate': if (!p.removeFromVault) throw Error('unexpected mutation'); return {changed:p.ids.length,removed:p.ids.length};
 case 'public-archive:load':return {store:{version:2,storageDir:'D:/demo',entries,updatedAt:'1'}};
 case 'fs:open-entry':return {opened:true};
 case 'fs:reveal-entry':return {revealed:true};
 case 'fs:clipboard-set':return {supported:true,ok:true};
 case 'fs:clipboard-has-files':return {supported:true,hasFiles:true};
 case 'shell:list-open-with':return {apps:[],supported:false};
 }
 return oldMock.call(this,cmd,p);
};
"""

async def verify(page, out):
    checks = []
    def ok(label): checks.append(label); print('PASS', label, flush=True)
    async def calls(cmd):
        return await page.evaluate('c => window.__assetCalls.filter(([k]) => k === c).map(x=>x[1])',cmd)
    nav = page.get_by_role('group', name='工作空间', exact=True)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    viewport = page.locator('.fl-vault-viewport')
    menu = page.get_by_test_id('browser-context-menu')
    entry=lambda i:viewport.locator('[data-entry-id="'+i+'"]')
    await expect(viewport.get_by_text('托管海报',exact=True)).to_be_visible(timeout=20000)
    for mode in ['等高流','瀑布流','网格','列表']:
        await page.get_by_role('button',name=mode+'视图',exact=True).click()
        await entry('indexed').click()
        await entry('managed').click(button='right')
        await expect(menu).to_be_visible()
        await expect(entry('indexed')).not_to_have_class(re.compile('is-selected'))
        for action in ['paste','delete','cut','rename']:
            await expect(menu.locator('[data-file-action="'+action+'"]')).to_be_disabled()
        await expect(menu.get_by_text('更多选项')).to_have_count(0)
        if mode=='等高流': await page.screenshot(path=out/'menu.png')
        await menu.get_by_role('menuitem',name='默认程序打开').click()
        assert (await calls('fs:open-entry'))[-1] == {'path':'D:/demo/files/asset-id/poster.jpg'}
        ok(mode+'右键选择实际目标并通过共享菜单打开托管文件')
    await entry('indexed').click(button='right')
    await menu.get_by_role('menuitem',name='在资源管理器中显示').click()
    assert (await calls('fs:reveal-entry'))[-1]=={'path':'E:/demo/photo.png'}
    ok('索引文件定位走真实来源路径')
    await entry('managed').click()
    await entry('indexed').click(modifiers=['Control'])
    await entry('indexed').click(button='right')
    await expect(menu).to_have_attribute('aria-label','已选 2 项右键菜单')
    await menu.locator('[data-file-action="copy"]').click()
    assert (await calls('fs:clipboard-set'))[-1]=={'mode':'copy','paths':['D:/demo/files/asset-id/poster.jpg','E:/demo/photo.png']}
    ok('多选右键保留所有目标且只复制不剪切')
    await entry('offline').click(modifiers=['Control'])
    await entry('managed').click(button='right')
    await expect(menu.get_by_role('status')).to_contain_text('离线或缺失')
    await expect(menu.locator('[data-file-action="copy"]')).to_have_count(0)
    await page.keyboard.press('Escape'); await expect(menu).to_have_count(0)
    ok('混合离线选区不对部分文件执行磁盘操作；Esc关闭')
    await entry('palette').click(button='right')
    await expect(menu.get_by_role('status')).to_contain_text('无本地文件')
    await menu.get_by_text('资产预览').click()
    await expect(page.locator('.fl-vault-lightbox')).to_be_visible()
    await page.keyboard.press('Escape')
    ok('无路径配色不显示磁盘命令，保留资产预览')
    await entry('managed').click()
    await entry('indexed').click(modifiers=['Control'])
    await entry('managed').click(button='right')
    await menu.get_by_text('从资产库移除…').click()
    await expect(page.get_by_text('从资产库移除 2 项？')).to_be_visible()
    await page.get_by_role('button',name='取消',exact=True).click()
    assert not await calls('asset-vault:batch-mutate')
    await entry('indexed').click(button='right')
    await menu.get_by_text('从资产库移除…').click()
    await page.get_by_role('button',name='仅移除索引',exact=True).click()
    assert (await calls('asset-vault:batch-mutate'))[-1]=={'ids':['managed','indexed'],'removeFromVault':True}
    for cmd in ['shell:build-menu','asset-vault:delete-files','fs:delete-entries','fs:rename-entry','fs:move-entry']:
        assert not await calls(cmd),cmd
    ok('仅移除索引必须确认，可取消、无删除或改名磁盘调用')
    await entry('managed').click(button='right'); await nav.get_by_role('button',name='浏览',exact=True).click()
    await expect(menu).to_have_count(0)
    ok('离开工作区不残留浮层')
    (out/'results.json').write_text(json.dumps({'passed':checks,'scope':'headless Chromium / simulated IPC'},ensure_ascii=False,indent=2),encoding='utf8')

async def main(bridge_source=BRIDGE, verify_page=verify, prefix='filelane-assetmenu-'):
    out=Path(tempfile.mkdtemp(prefix=prefix))
    print('EVIDENCE',out,flush=True)
    root=Path(__file__).resolve().parent.parent
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
    cfg=dict(root=str(root),configFile=str(root/'vite.config.ts'),optimizeDeps={'include':['@xyflow/system']},cacheDir=str(out/'cache'),server=dict(host='127.0.0.1',port=port,strictPort=True))
    runner=out/'serve.mjs'
    runner.write_text('import {createServer} from '+json.dumps((root/'node_modules/vite/dist/node/index.js').as_uri())+';const s=await createServer('+json.dumps(cfg)+');await s.listen();',encoding='utf8')
    with (out/'vite.log').open('wb') as log:
        server=subprocess.Popen([shutil.which('node'),str(runner)],cwd=root,stdout=log,stderr=log,stdin=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        try:
            url=f'http://127.0.0.1:{port}/'
            for _ in range(150):
                if server.poll() is not None: raise RuntimeError('private server failed')
                try:
                    with urlopen(url,timeout=.5): break
                except OSError: await asyncio.sleep(.2)
            async with async_playwright() as pw:
                browser=await pw.chromium.launch(channel='chrome',headless=True)
                try:
                    page=await browser.new_page(viewport={'width':1440,'height':900})
                    page.set_default_timeout(8000)
                    async def bridge(route):
                        r=await route.fetch(); await route.fulfill(response=r,body=(await r.text())+'\n'+bridge_source)
                    await page.route('**/src/core/services/bridge.service.ts*',bridge)
                    await page.goto(url,wait_until='domcontentloaded')
                    try: await verify_page(page,out)
                    except Exception:
                        (out/'failure-ui.txt').write_text(await page.locator('body').inner_text(),encoding='utf8')
                        raise
                finally: await browser.close()
        finally:
            server.terminate()
            try: server.wait(timeout=8)
            except subprocess.TimeoutExpired: server.kill()
if __name__=='__main__': asyncio.run(main())
