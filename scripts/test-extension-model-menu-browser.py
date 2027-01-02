"""Real shared FileContextMenu + global floating Three.js preview. Synthetic files / native bridge.
Run python -B scripts/test-extension-model-menu-browser.py
"""
import asyncio,io,json,runpy
from pathlib import Path
from PIL import Image
from playwright.async_api import expect
base=runpy.run_path(str(Path(__file__).with_name('test-extension-textured-model-browser.py')))
run_browser=base['run_browser']
BRIDGE=base['BRIDGE'].replace("'old.txt'","'old.obj'").replace(
 "case 'extension-host:list':", """case 'host:system-quicklook':return {sent:true};
 case 'fs:open-entry':return {opened:true};
 case 'extension-host:list':""")

async def verify(page,out):
    checks=[]
    def ok(label):checks.append(label);print('PASS',label,flush=True)
    async def calls(command): return await page.evaluate('c=>window.__modes.calls.filter(x=>x[0]===c).map(x=>x[1])',command)
    async def token(route):
        await route.fulfill(status=200,body=base['mesh'](),content_type='application/octet-stream',headers={'Access-Control-Allow-Origin':'*'})
    png=io.BytesIO();Image.new('RGB',(24,24),(130,145,160)).save(png,format='PNG')
    async def thumb(route): await route.fulfill(status=200,body=png.getvalue(),content_type='image/png')
    await page.route('http://model.localhost/**',token)
    await page.route('http://thumb.localhost/**',thumb)
    await page.route('http://synthetic-asset.test/**',thumb)
    await page.evaluate("""()=>localStorage.setItem('filelane:projects:v1',JSON.stringify([{id:'ext-mode-project',name:'扩展模式项目',rootPath:'D:/fixtures',workspaceFilePath:'D:/fixtures/.filelane/project.json',createdAt:'1',lastOpenedAt:'1'}]))""")
    await page.reload(wait_until='domcontentloaded')
    nav=page.get_by_role('group',name='工作空间',exact=True)
    menu=page.get_by_test_id('browser-context-menu')
    action=menu.get_by_role('menuitem',name='查看 3D 模型')
    dialog=page.get_by_role('dialog',name='3D 模型预览')
    async def open_model(item, screenshot=None):
        await item.click(button='right')
        await expect(action).to_be_visible()
        if screenshot: await menu.screenshot(path=out/screenshot)
        await action.click()
        await expect(menu).to_have_count(0)
        await expect(dialog).to_have_count(1)
        await expect(dialog.locator('[data-model-format="2"]')).to_have_attribute('aria-busy','false',timeout=25000)
    async def close_model():
        await dialog.get_by_role('button',name='关闭3D 模型预览').click()
        await expect(dialog).to_have_count(0)

    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left')
    await pane.locator('.fl-fb-scroll').focus();await page.keyboard.press('Control+l')
    addr=pane.get_by_label('地址栏路径')
    if not await addr.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first;rr=await crumb.bounding_box();await crumb.click(position={'x':rr['width']-6,'y':rr['height']/2})
    await addr.fill('D:/fixtures');await addr.press('Enter')
    toggle=page.get_by_role('button',name='收起预览面板')
    if await toggle.is_visible():await toggle.click()
    await expect(page.locator('[aria-label="预览与属性"]')).to_have_count(0)
    alpha=pane.get_by_text('alpha.obj',exact=True).first
    beta=pane.get_by_text('beta.txt',exact=True).first
    await open_model(alpha,'browser-menu.png')
    assert (await calls('extension-host:load-model'))[-1]['path']=='D:/fixtures/alpha.obj'
    await dialog.screenshot(path=out/'browser-floating.png')
    # Same draggable/resizable FloatingPanel used by Settings, not an OS window.
    await expect(dialog.locator('[data-floating-panel-resize]')).to_have_count(8)
    assert await dialog.get_attribute('data-floating-panel-id')=='extension-model-preview'
    initial=await dialog.bounding_box();head=await dialog.locator('[data-floating-panel-drag]').bounding_box()
    await page.mouse.move(head['x']+150,head['y']+head['height']/2);await page.mouse.down()
    await page.mouse.move(head['x']+205,head['y']+head['height']/2+36,steps=8);await page.mouse.up()
    moved=await dialog.bounding_box()
    assert abs(moved['x']-initial['x']-55)<3 and abs(moved['y']-initial['y']-36)<3,(initial,moved)
    corner=await dialog.locator('[data-floating-panel-resize="se"]').bounding_box()
    x=corner['x']+corner['width']/2;y=corner['y']+corner['height']/2
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+68,y+42,steps=8);await page.mouse.up()
    resized=await dialog.bounding_box()
    assert abs(resized['width']-moved['width']-68)<3 and abs(resized['height']-moved['height']-42)<3,(moved,resized)
    await dialog.screenshot(path=out/'resized-floating.png')
    await page.keyboard.press('Escape');await expect(dialog).to_have_count(0)
    await open_model(alpha)
    restored=await dialog.bounding_box()
    assert all(abs(restored[key]-resized[key])<3 for key in ('x','y','width','height')),(resized,restored)
    await close_model()
    ok('通用 FloatingPanel 八向调整手柄、真实头部移动、右下角调整大小、复开位置尺寸持久化')
    await expect(page.locator('[data-model-viewer]')).to_have_count(0)
    ok('浏览右侧面板完全关闭仍直接打开唯一大预览；ESC 关闭后无模型视图')
    await beta.click(button='right');await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    await alpha.click();await beta.click(modifiers=['Control']);await alpha.click(button='right')
    await expect(menu).to_be_visible();await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    await alpha.click(button='right')
    # Some views preserve an existing multi-selection on context click; explicitly select single.
    if not await action.is_visible():
        await page.keyboard.press('Escape');await alpha.click();await alpha.click(button='right')
    await expect(menu.get_by_role('menuitem',name='快速预览')).to_be_visible()
    await menu.get_by_role('menuitem',name='快速预览').click()
    await page.wait_for_timeout(100)
    assert (await calls('host:system-quicklook'))[-1]['path']=='D:/fixtures/alpha.obj'
    assert not await dialog.count()
    await alpha.click(button='right')
    await menu.get_by_role('menuitem',name='默认程序打开').click()
    assert (await calls('fs:open-entry'))[-1]['path']=='D:/fixtures/alpha.obj'
    ok('普通文件及多选不显示；系统 QuickLook 和默认打开仍走原命令')
    await page.evaluate('window.__modes.holdModel=true')
    await alpha.click(button='right');await action.click()
    await expect(dialog.get_by_text('正在读取 3D 模型…')).to_be_visible()
    await page.wait_for_timeout(80)
    old=(await calls('extension-host:load-model'))[-1]['requestId']
    await close_model()
    await page.wait_for_function("id=>window.__modes.calls.some(([c,p])=>c==='extension-host:cancel-task'&&p.requestId===id)",arg=old)
    await page.wait_for_timeout(1000)
    await expect(dialog).to_have_count(0)
    await page.evaluate('window.__modes.holdModel=false')
    ok('大窗加载中关闭取消唯一后台请求，过期响应不重新打开窗口')

    await nav.get_by_role('button',name='资产库',exact=True).click()
    viewport=page.locator('.fl-vault-viewport')
    asset=viewport.locator('[data-entry-id="one"]')
    offline=viewport.locator('[data-entry-id="offline"]')
    ordinary=viewport.locator('[data-entry-id="two"]')
    await asset.click()
    side=page.get_by_role('complementary',name='资产详情')
    inline=side.locator('[data-model-format="2"]')
    await expect(inline).to_have_attribute('aria-busy','false',timeout=25000)
    n=len(await calls('extension-host:load-model'))
    await open_model(asset,'asset-menu.png')
    await expect(side.locator('[data-model-viewer]')).to_have_count(0)
    assert len(await calls('extension-host:load-model'))==n
    await dialog.screenshot(path=out/'asset-floating.png')
    await close_model()
    await expect(inline).to_have_attribute('aria-busy','false',timeout=25000)
    assert len(await calls('extension-host:load-model'))==n
    ok('资产已打开右侧预览时共享同一几何、暂停其GPU显示，大窗关闭后恢复')
    await offline.click(button='right');await expect(menu).to_be_visible();await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    await ordinary.click();await asset.click(modifiers=['Control']);await asset.click(button='right')
    await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    ok('离线实体和混合多选资产不提供入口')

    await nav.get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text('扩展模式项目',exact=True).first.click()
    node=page.locator('.react-flow__node[data-id="fixture-file"]')
    await expect(node).to_be_visible(timeout=20000)
    await open_model(node,'canvas-menu.png')
    await dialog.screenshot(path=out/'canvas-floating.png');await close_model()
    ok('画布实体节点使用同一共享右键菜单和大预览')

    await page.get_by_role('button',name='设置',exact=True).click()
    d=page.get_by_role('dialog',name='设置');await d.get_by_role('tab',name='插件管理',exact=True).click();await d.get_by_role('button',name='已安装扩展',exact=True).click()
    row=d.locator('[data-extension-id="demo.model"]')
    await row.get_by_role('button',name='禁用 通用模型').click()
    await expect(row.get_by_text('已禁用',exact=True)).to_be_visible()
    await d.get_by_role('button',name='关闭设置').click()
    await node.click(button='right');await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    await expect(dialog).to_have_count(0)
    await page.get_by_role('button',name='设置',exact=True).click()
    await d.get_by_role('tab',name='插件管理',exact=True).click();await d.get_by_role('button',name='已安装扩展',exact=True).click()
    await row.get_by_role('button',name='卸载 通用模型').click()
    await d.get_by_role('button',name='确认卸载').click()
    await expect(row).to_have_count(0)
    await d.get_by_role('button',name='关闭设置').click()
    await node.click(button='right');await expect(action).to_have_count(0);await page.keyboard.press('Escape')
    await expect(dialog).to_have_count(0)
    ok('禁用或卸载均立即撤回共享菜单，原窗口不残留')
    (out/'results.json').write_text(json.dumps({'scope':'real headless FileLane shared menu and Three.js; synthetic native bridge/model','checks':checks},ensure_ascii=False,indent=2),encoding='utf8')
if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-model-menu-'))
