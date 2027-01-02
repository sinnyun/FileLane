"""Headless Chrome on the real FileLane UI; synthetic native IPC and PNGs.
Run python -B scripts/test-extension-host-browser.py. No real files / workers / desktop."""
import asyncio, base64, json, runpy
from pathlib import Path
from playwright.async_api import expect

run_browser = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))['main']

BRIDGE = r"""
const oldMock=BridgeService.prototype.invokeMock;
let installed=[], version='1.0.0';
const demoPath='D:/fixtures/design.demo';
const demoEntry={id:'demo',kind:'asset',title:'design.demo',category:'fixture',tags:[],sourcePath:demoPath,
  diskIdentity:{status:'online'},storageMode:'indexed',fileMeta:{ext:'demo',sizeBytes:5,thumbState:'none'},createdAt:'1',updatedAt:'1'};
const otherEntry={...demoEntry,id:'other',title:'plain.xyz',sourcePath:'D:/fixtures/plain.xyz',fileMeta:{ext:'xyz',sizeBytes:5,thumbState:'none'}};
const record=(enabled=false)=>({manifest:{schemaVersion:1,id:'filelane.sample.media',name:'示例媒体扩展',version,
  description:'本地测试格式媒体渲染',worker:{entry:'worker.exe'},capabilities:[
    {kind:'thumbnail',extensions:['demo']},{kind:'preview',extensions:['demo']},{kind:'tool'}]},
  enabled,active:enabled});
window.__ext={calls:[],nextZip:null,previewFail:false,cached:false};
BridgeService.prototype.isTauri=()=>true;
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.toAssetUrl=(path,rev)=>'http://synthetic-asset.test/'+encodeURIComponent(path)+'?v='+encodeURIComponent(rev||'');
BridgeService.prototype.invoke=async function(cmd,p){
 const m=window.__ext;
 m.calls.push([cmd,p]);
 switch(cmd){
 case 'extension-host:list':return {extensions:installed};
 case 'public-archive:pick-file':return {path:m.nextZip,cancelled:!m.nextZip};
 case 'extension-host:install':
   version=p.path.includes('v2')?'2.0.0':'1.0.0'; installed=[record()]; return installed[0];
 case 'extension-host:set-enabled':
   installed=[record(p.enabled)];return installed[0];
 case 'extension-host:uninstall':installed=[];return {removed:true};
 case 'extension-host:render-preview':return {path:m.previewFail?null:'D:/fixtures/cache/preview.png'};
 case 'thumb:request-batch':
   setTimeout(()=>this.ctx.emit('thumb:batch-ready',{generation:1,items:p.items.map(i=>({id:i.id,lodLevel:'lod1',cachePath:'D:/fixtures/cache/thumb.png',assetUrl:null,cacheVersion:version}))}),0);
   return {queued:p.items.length};
 case 'asset-vault:list':return {activeVaultId:'vault',vaults:[{id:'vault',name:'示例资产库',dir:'D:/fixture-vault',active:true,exists:true,entryCount:2}]};
 case 'asset-vault:get-facets':return {vaultId:'vault',vaultName:'示例资产库',vaultDir:'D:/fixture-vault',totalCount:2,totalBytes:10,sources:[],virtualFolders:[],smartFolders:[],collections:[],categories:[],tags:[],exts:[],kinds:[],statuses:[],storageModes:[]};
 case 'asset-vault:query-layout':return {vaultId:'vault',totalCount:2,elapsedMs:1,items:[demoEntry,otherEntry].map(e=>({id:e.id,kind:e.kind,thumbState:e.id==='demo'&&m.cached?'ready':'none',thumbProviderVer:e.id==='demo'&&m.cached?'extension:filelane.sample.media@1.0.0-digest':null,aspectRatio:1.33,isDir:false,ext:e.fileMeta.ext,storageMode:e.storageMode,status:'online',rev:e.updatedAt}))};
 case 'asset-vault:fetch-window':return {vaultId:'vault',entries:[m.cached?{...demoEntry,fileMeta:{...demoEntry.fileMeta,thumbState:'ready',thumbProviderVer:'extension:filelane.sample.media@1.0.0-digest'}}:demoEntry,otherEntry]};
 case 'public-archive:load':return {store:{version:2,storageDir:'D:/fixture-vault',entries:[demoEntry,otherEntry],updatedAt:'1'}};
 case 'fs:list-children':return {parentPath:p.parentPath,entries:p.parentPath?.toLowerCase().includes('fixtures')?[demoEntry,otherEntry].map(e=>({id:e.id,path:e.sourcePath,name:e.title,kind:'file',size:5,mtimeMs:1,mimeType:null})):[],totalCount:2,directFolderCount:0,directFileCount:2,totalRecursiveCount:2};
 }
 return oldMock.call(this,cmd,p);
};
"""
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5MsAAAAASUVORK5CYII=')

async def verify(page,out):
    checks=[]
    def ok(name): checks.append(name); print('PASS',name,flush=True)
    async def image(route): await route.fulfill(status=200,body=PNG,content_type='image/png')
    await page.route('http://thumb.localhost/**',image)
    await page.route('http://synthetic-asset.test/**',image)
    nav=page.get_by_role('group',name='工作空间',exact=True)
    async def calls(name):
        return await page.evaluate('c=>window.__ext.calls.filter(x=>x[0]===c).map(x=>x[1])',name)
    async def settings():
        await page.get_by_role('button',name='设置',exact=True).click()
        dialog=page.get_by_role('dialog',name='设置')
        await dialog.get_by_role('tab',name='插件管理',exact=True).click()
        await dialog.get_by_role('button',name='已安装扩展',exact=True).click()
        await expect(dialog.locator('#fl-settings-heading-plugins')).to_be_visible()
        return dialog
    async def close(dialog):
        await dialog.get_by_role('button',name='关闭设置').click()
        await expect(dialog).to_have_count(0)
    async def enable(dialog):
        await dialog.get_by_role('button',name='启用 示例媒体扩展').click()
        await dialog.get_by_role('button',name='确认启用').click()
        await expect(dialog.get_by_text('已启用',exact=True)).to_be_visible()
    async def install(dialog,path):
        await page.evaluate('path=>window.__ext.nextZip=path',path)
        await dialog.get_by_role('button',name='安装 / 更新 ZIP').click()
        await dialog.get_by_role('button',name='确认安装').click()
        await expect(dialog.get_by_text('已禁用',exact=True)).to_be_visible()

    await nav.get_by_role('button',name='资产库',exact=True).click()
    demo=page.locator('.fl-vault-viewport [data-entry-id=demo]')
    other=page.locator('.fl-vault-viewport [data-entry-id=other]')
    await expect(demo).to_be_visible(timeout=25000)
    await expect(demo.locator('img')).to_have_count(0)
    dialog=await settings()
    await dialog.get_by_role('button',name='安装 / 更新 ZIP').click()
    assert not await calls('extension-host:install')
    await expect(dialog.get_by_role('group',name='确认扩展操作')).to_have_count(0)
    ok('实际设置入口、ZIP 选择取消不写入')
    await install(dialog,'D:/fixtures/demo-v1.zip')
    await expect(dialog.get_by_text('仅声明',exact=True)).to_be_visible()
    assert (await calls('extension-host:install'))[-1]=={'path':'D:/fixtures/demo-v1.zip'}
    await dialog.screenshot(path=out/'installed.png')
    await close(dialog)
    await expect(demo.locator('img')).to_have_count(0)
    ok('ZIP 安装默认禁用，未实现工具仅声明')
    dialog=await settings()
    await enable(dialog)
    await dialog.screenshot(path=out/'enabled.png')
    await close(dialog)
    await expect(demo.locator('img')).to_be_visible()
    assert 'filelane.sample.media%401.0.0' in (await demo.locator('img').get_attribute('src'))
    await expect(other.locator('img')).to_have_count(0)
    ok('扩展开启后未知格式走既有卡片协议，其他文件不触发')
    await demo.click()
    preview=page.get_by_role('complementary',name='资产详情').locator('[data-extension-preview]')
    await expect(preview).to_be_visible()
    assert (await calls('extension-host:render-preview'))[-1]=={'path':'D:/fixtures/design.demo','maxSize':512}
    await demo.dblclick()
    lightbox=page.locator('.fl-vault-lightbox')
    await expect(lightbox.locator('[data-extension-preview]')).to_be_visible()
    assert (await calls('extension-host:render-preview'))[-1]['maxSize']==1024
    await page.screenshot(path=out/'preview.png')
    await page.keyboard.press('Escape')
    await expect(lightbox).to_have_count(0)
    ok('真实资产详情和 lightbox 共用宿主 PNG 预览')
    await page.evaluate("window.__ext.previewFail=true;window.__ext.cached=true")
    await other.click(); await demo.click()
    await expect(preview).to_have_count(0)
    await expect(page.get_by_role('complementary',name='资产详情').locator('.fl-bw-preview-media img')).to_be_visible()
    await page.evaluate("window.__ext.previewFail=false")
    ok('扩展预览失败安全回退缩略图而不破坏原资产操作')

    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left')
    await pane.locator('.fl-fb-scroll').focus()
    await page.keyboard.press('Control+l')
    address=pane.get_by_label('地址栏路径')
    if not await address.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first
        rr=await crumb.bounding_box()
        await crumb.click(position={'x':rr['width']-6,'y':rr['height']/2})
    await address.fill('D:/fixtures'); await address.press('Enter')
    target=pane.get_by_text('design.demo',exact=True).first
    await expect(target).to_be_visible()
    await target.click()
    await expect(page.locator('[aria-label="预览与属性"] [data-extension-preview]')).to_be_visible()
    assert any(i['sourcePath']=='D:/fixtures/design.demo' for req in await calls('thumb:request-batch') for i in req['items'])
    ok('普通文件浏览实际共享批量缩略及右侧预览')
    dialog=await settings()
    await install(dialog,'D:/fixtures/demo-v2.zip')
    await expect(dialog.get_by_text('v2.0.0',exact=True)).to_be_visible()
    await close(dialog)
    await expect(page.locator('[data-extension-preview]')).to_have_count(0)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    await expect(demo.locator('img')).to_have_count(0)
    ok('更新后旧版本贡献立即撤注册，新版必须重新启用')
    dialog=await settings(); await enable(dialog); await close(dialog)
    await expect(demo.locator('img')).to_be_visible()
    assert 'filelane.sample.media%402.0.0' in (await demo.locator('img').get_attribute('src'))
    await demo.click(); await expect(preview).to_be_visible()
    dialog=await settings()
    await dialog.get_by_role('button',name='禁用 示例媒体扩展').click()
    await expect(dialog.get_by_text('已禁用',exact=True)).to_be_visible()
    await close(dialog)
    await expect(demo.locator('img')).to_have_count(0)
    await expect(preview).to_have_count(0)
    ok('禁用后缩略和预览回到原有行为')
    dialog=await settings()
    await enable(dialog)
    await dialog.get_by_role('button',name='卸载 示例媒体扩展').click()
    await dialog.get_by_role('button',name='取消',exact=True).click()
    assert not await calls('extension-host:uninstall')
    await dialog.get_by_role('button',name='卸载 示例媒体扩展').click()
    await dialog.get_by_role('button',name='确认卸载').click()
    await expect(dialog.get_by_text('还没有安装功能扩展')).to_be_visible()
    await close(dialog)
    await expect(demo.locator('img')).to_have_count(0)
    await expect(preview).to_have_count(0)
    ok('卸载确认可取消，卸载后不存在媒体贡献和资产记录仍显示')
    (out/'results.json').write_text(json.dumps({'scope':'Headless Chrome, simulated native IPC and PNG', 'passed':checks},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__': asyncio.run(run_browser(BRIDGE,verify,'filelane-extension-host-'))
