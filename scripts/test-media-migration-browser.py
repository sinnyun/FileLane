"""Actual headless FileLane media/report surfaces, synthetic bridge, no user files.
Run python -B scripts/test-media-migration-browser.py.
"""
import asyncio, io, json, runpy
from pathlib import Path
from PIL import Image
from playwright.async_api import expect

base=runpy.run_path(str(Path(__file__).with_name('test-extension-modes-browser.py')))
run_browser=base['run_browser']
BRIDGE=base['BRIDGE']+r"""
const printId='io.filelane.extensions.print-dimensions',imageId='io.filelane.extensions.image-metadata',svgId='io.filelane.extensions.svg';
records.push(rec(printId,'印刷尺寸与分辨率',[
 cap('inspector','print-dimensions','印刷尺寸与分辨率',['png','psd','psb']),
 cap('tool','print-dimensions-batch','批量印刷尺寸检查',['png','psd','psb'])]));
records.push(rec(imageId,'图像元数据',[
 cap('inspector','image-metadata','图像元数据',['jpg','jpeg','tif','tiff']),
 cap('tool','image-metadata-batch','批量图像元数据',['jpg','jpeg','tif','tiff'])]));
records.push(rec(svgId,'SVG 渲染',[{kind:'thumbnail',extensions:['svg']},{kind:'preview',extensions:['svg']}],1));
const newMedia=[['jpeg','photo.jpg','online'],['print','print.png','online'],['svg','legacy.svg','online'],['svg-offline','offline.svg','offline']].map(([id,title,status])=>({
 id,title,kind:'asset',sourcePath:'D:/fixtures/'+title,category:'fixture',tags:[],storageMode:'indexed',
 diskIdentity:{status},fileMeta:{ext:title.split('.').at(-1),sizeBytes:120,thumbState:'none'},createdAt:'1',updatedAt:'1'}));
entries.push(...newMedia);
const oldModeInvoke=BridgeService.prototype.invoke;
BridgeService.prototype.toAssetUrl=(path,rev)=>'http://synthetic-asset.test/'+encodeURIComponent(path)+'?v='+encodeURIComponent(rev||'');
BridgeService.prototype.invoke=async function(cmd,p){
 if(cmd==='fs:list-children'){
    const rows=p.parentPath?.toLowerCase().includes('fixtures')?entries.filter(e=>e.diskIdentity.status==='online').map(e=>({id:e.id,path:e.sourcePath,name:e.title,kind:/[.](jpg|png|svg)$/.test(e.title)?'image':'file',size:120,mtimeMs:1,mimeType:null})):[];
    return {parentPath:p.parentPath,entries:rows,totalCount:rows.length,directFolderCount:0,directFileCount:rows.length,totalRecursiveCount:rows.length};
 }
 if(cmd==='host:open-workspace'){
    if(p.path.endsWith('.v2'))throw Error('WORKSPACE_NOT_FOUND');
    const make=(id,kind,title,sourcePath,x,y,w,h,metadata)=>({id,kind,title,sourcePath,archiveSource:null,mimeType:null,position:{x,y},size:{width:w,height:h},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata});
    return {version:1,name:'扩展模式项目',rootPath:'D:/fixtures',viewport:{x:0,y:0,zoom:1,width:900,height:600,bounds:{minX:0,minY:0,maxX:900,maxY:600}},
      items:[make('svg-node','image','legacy.svg','D:/fixtures/legacy.svg',80,80,170,142,{size:120,mtimeMs:1}),
             make('focus-folder','folder','测试文件夹','D:/fixtures',360,40,380,300,{lazyDirectory:true,viewMode:'grid',sizePolicy:'manual',collapsed:true})],
      relations:[],savedAt:'2026-12-31T00:00:00Z'};
 }
 if(cmd==='thumb:request-batch'){
    window.__modes.calls.push([cmd,p]);
    setTimeout(()=>this.ctx.emit('thumb:batch-ready',{generation:p.generation||1,items:p.items.map(i=>({id:i.id,lodLevel:'lod1',cachePath:'D:/fixtures/cache/native-thumb.png',assetUrl:null,cacheVersion:'native-fixture'}))}),0);
    return {queued:p.items.length};
 }
 if(cmd==='extension-host:render-preview'){
    window.__modes.calls.push([cmd,p]);
    if(!p.path.toLowerCase().endsWith('.svg')) throw Error('unexpected override of common format');
    return {path:window.__modes.failPreview?null:'D:/fixtures/cache/svg.png'};
 }
 if(cmd==='extension-host:inspect'){
    const v=await oldModeInvoke.call(this,cmd,p);
    if(p.path.endsWith('.jpg')&&active(imageId))v.groups.push({extensionId:imageId,capabilityId:'image-metadata',label:'图像元数据',report:{summary:'真实格式声明（浏览器夹具）',fields:[{label:'宽度像素',value:120,unit:'px'}]}});
    if(p.path.endsWith('.png')&&active(printId))v.groups.push({extensionId:printId,capabilityId:'print-dimensions',label:'印刷尺寸与分辨率',report:{summary:'印刷尺寸夹具',fields:[{label:'宽度',value:101.6,unit:'mm'}]}});
    return v;
 }
 if(cmd==='extension-host:run-tool'&&[printId,imageId].includes(p.id)){
    window.__modes.calls.push([cmd,p]);
    return {extensionId:p.id,capabilityId:p.capabilityId,label:'报告',report:{summary:'格式报告完成',fields:[{label:'宽度像素',value:120,unit:'px'}]}};
 }
 if(cmd==='host:system-quicklook'){window.__modes.calls.push([cmd,p]);return {sent:true};}
 if(cmd==='fs:open-entry'){window.__modes.calls.push([cmd,p]);return {opened:true};}
 return oldModeInvoke.call(this,cmd,p);
};
"""


async def verify(page,out):
    checks=[]
    def ok(name):
        checks.append(name)
        (out/'media-migration-browser.json').write_text(json.dumps({'scope':'Actual headless Chromium; simulated IPC; no real file modification','checks':checks},ensure_ascii=False,indent=2),encoding='utf8')
        print('PASS',name,flush=True)
    async def calls(cmd):return await page.evaluate('c=>window.__modes.calls.filter(([name])=>name===c).map(x=>x[1])',cmd)
    png=io.BytesIO();Image.new('RGBA',(64,32),(180,48,32,255)).save(png,format='PNG')
    async def img(route):await route.fulfill(status=200,body=png.getvalue(),content_type='image/png')
    await page.route('http://synthetic-asset.test/**',img);await page.route('http://thumb.localhost/**',img)
    await page.evaluate("""()=>localStorage.setItem('filelane:projects:v1',JSON.stringify([{id:'media-fixture',name:'扩展模式项目',rootPath:'D:/fixtures',workspaceFilePath:'D:/fixtures/.filelane/project.json',createdAt:'1',lastOpenedAt:'1'}]))""")
    await page.reload(wait_until='domcontentloaded')
    nav=page.get_by_role('group',name='工作空间',exact=True)
    menu=page.get_by_test_id('browser-context-menu')
    preview=page.get_by_role('dialog',name='扩展文件预览')
    action=menu.get_by_role('menuitem',name='扩展预览',exact=True)
    async def open_preview(target,file='legacy.svg'):
        await target.click(button='right');await expect(action).to_be_visible();await action.click()
        await expect(preview).to_be_visible()
        await expect(preview.locator('img[data-extension-preview]')).to_be_visible(timeout=15000)
        assert (await calls('extension-host:render-preview'))[-1]['path'].endswith(file)
        assert await preview.get_attribute('data-floating-panel-id')=='extension-file-preview'
    async def close_preview():
        await preview.get_by_role('button',name='关闭扩展文件预览',exact=True).click()
        await expect(preview).to_have_count(0)

    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left');await pane.locator('.fl-fb-scroll').focus();await page.keyboard.press('Control+l')
    addr=pane.get_by_label('地址栏路径')
    if not await addr.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first;rr=await crumb.bounding_box();await crumb.click(position={'x':rr['width']-6,'y':rr['height']/2})
    await addr.fill('D:/fixtures');await addr.press('Enter')
    photo=pane.get_by_text('photo.jpg',exact=True).first
    printed=pane.get_by_text('print.png',exact=True).first
    legacy=pane.get_by_text('legacy.svg',exact=True).first
    await photo.click()
    side=page.locator('[aria-label="预览与属性"]')
    await expect(side.locator('[data-extension-inspector]').get_by_text('图像元数据')).to_be_visible()
    await expect(side.locator('[data-extension-preview]')).to_have_count(0)
    await photo.click(button='right')
    await expect(menu.locator('[data-extension-tool="io.filelane.extensions.image-metadata:image-metadata-batch"]')).to_be_visible()
    await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    await printed.click()
    await expect(side.locator('[data-extension-inspector]').get_by_text('印刷尺寸与分辨率')).to_be_visible()
    await expect(side.locator('[data-extension-preview]')).to_have_count(0)
    assert not any(x['path'].endswith(('.png','.jpg')) for x in await calls('extension-host:render-preview'))
    ok('M1 PNG/M2 JPEG 报告出现在既有浏览详情，非媒体-provider，常用图片不会请求外置预览')
    await open_preview(legacy);await page.screenshot(path=out/'01-browser-svg.png');await close_preview()
    await legacy.click(button='right');await menu.get_by_role('menuitem',name='快速预览').click()
    assert (await calls('host:system-quicklook'))[-1]['path'].endswith('legacy.svg')
    await legacy.click(button='right');await menu.get_by_role('menuitem',name='默认程序打开').click()
    assert (await calls('fs:open-entry'))[-1]['path'].endswith('legacy.svg')
    ok('SVG 显式扩展预览复用通用浮窗，QuickLook 和系统打开仍走原命令')

    await nav.get_by_role('button',name='资产库',exact=True).click()
    vault=page.locator('.fl-vault-viewport')
    asset=lambda id:vault.locator('[data-entry-id="'+id+'"]')
    await expect(asset('jpeg')).to_be_visible(timeout=25000)
    await asset('jpeg').click()
    await expect(page.get_by_role('complementary',name='资产详情').locator('[data-extension-inspector]').get_by_text('图像元数据')).to_be_visible(timeout=15000)
    await open_preview(asset('svg'));await page.screenshot(path=out/'02-asset-svg.png');await close_preview()
    await asset('svg-offline').click(button='right');await expect(menu).to_be_visible();await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    ok('资产详情消费同一检查声明；在线SVG显式可用、离线禁止调用')

    await nav.get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text('扩展模式项目',exact=True).first.click()
    canvas=page.get_by_test_id('rf-workspace');await expect(canvas).to_be_visible(timeout=25000)
    node=canvas.locator('.react-flow__node[data-id="svg-node"]')
    await expect(node).to_be_visible(timeout=15000)
    await open_preview(node);await page.screenshot(path=out/'03-canvas-svg.png');await close_preview()
    ok('画布本地图片节点复用同一扩展静态浮窗')

    folder=canvas.locator('.react-flow__node[data-id="focus-folder"]')
    await folder.locator('.fl-rf-folder-header .fl-rf-folder-title').first.click()
    btn=canvas.get_by_test_id('focus-folder-toolbar')
    await expect(btn).to_be_visible(timeout=15000);await btn.click()
    focused=page.get_by_test_id('focused-folder-browser');await expect(focused).to_be_visible(timeout=20000)
    target=focused.get_by_text('legacy.svg',exact=True).first
    await expect(target).to_be_visible(timeout=20000)
    await open_preview(target);await page.screenshot(path=out/'04-focus-svg.png');await close_preview()
    ok('聚焦文件夹内的共享文件卡也能从同一右键动作打开扩展静态浮窗')
    await page.get_by_role('button',name='关闭聚焦文件浏览器').click()

    await nav.get_by_role('button',name='浏览',exact=True).click();await expect(pane).to_be_visible()
    await page.evaluate('window.__modes.failPreview=true')
    await legacy.click(button='right');await action.click()
    await expect(preview.get_by_role('alert')).to_contain_text('原文件未改变')
    await close_preview();await page.evaluate('window.__modes.failPreview=false')
    ok('显式预览失败给出安全说明，不修改原件，可关闭回原视图')
    await page.get_by_role('button',name='设置',exact=True).click()
    settings=page.get_by_role('dialog',name='设置')
    await settings.get_by_role('tab',name='插件管理',exact=True).click()
    await settings.get_by_role('button',name='已安装扩展',exact=True).click()
    row=settings.locator('[data-extension-id="io.filelane.extensions.svg"]')
    await row.get_by_role('button',name='禁用 SVG 渲染').click()
    await expect(row.get_by_text('已禁用',exact=True)).to_be_visible()
    await settings.get_by_role('button',name='关闭设置').click()
    await legacy.click(button='right');await expect(action).to_have_count(0);await expect(menu.get_by_role('menuitem',name='快速预览')).to_be_visible()
    await page.keyboard.press('Escape')
    assert not any(x['path'].endswith(('.png','.jpg')) for x in await calls('extension-host:render-preview'))
    ok('真实管理入口禁用历史 SVG 后显式扩展动作撤销，原系统预览仍在，JPG/PNG未被劫持')


if __name__=='__main__':
    asyncio.run(run_browser(BRIDGE,verify,'filelane-media-migration-'))
