"""Real FileLane + WebGL in isolated headless Chrome, simulated model token and IPC.
Run python -B scripts/test-extension-model-browser.py. No real user files or desktop.
"""
import asyncio, io, json, math, runpy, struct
from pathlib import Path
from playwright.async_api import expect
from PIL import Image, ImageChops

run_browser=runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))['main']
BRIDGE=runpy.run_path(str(Path(__file__).with_name('test-extension-modes-browser.py')))['BRIDGE']
BRIDGE=BRIDGE.replace("'alpha.txt'","'alpha.obj'").replace("D:/fixtures/alpha.txt","D:/fixtures/alpha.obj").replace("mimeType:'text/plain'","mimeType:'model/obj'").replace("title:'alpha.txt'","title:'alpha.obj'")
BRIDGE=BRIDGE.replace("rec('demo.legacy'", """rec('demo.model','通用模型',[{kind:'preview',previewMode:'mesh',extensions:['obj']},{kind:'thumbnail',extensions:['obj']},cap('inspector','info','模型属性',['obj'])],3),
 rec('demo.legacy'""")
BRIDGE=BRIDGE.replace("['two','beta.txt','online']", "['two','beta.txt','online'],['bad','bad.obj','online']")
BRIDGE=BRIDGE.replace("case 'extension-host:cancel-task'", """case 'extension-host:load-model':
   if(m.holdModel) await wait(900);
   return {path:p.path.endsWith('bad.obj') ? 'b'.repeat(64)+'.flmesh':'a'.repeat(64)+'.flmesh'};
 case 'extension-host:render-preview':return {path:'D:/fixtures/cache/preview.png'};
 case 'thumb:request-batch':
   setTimeout(()=>this.ctx.emit('thumb:batch-ready',{generation:1,items:p.items.map(i=>({id:i.id,lodLevel:'lod1',cachePath:'D:/fixtures/cache/thumb.png',assetUrl:null,cacheVersion:'1'}))}),0);
   return {queued:p.items.length};
 case 'extension-host:cancel-task'""")
BRIDGE+=r"""
BridgeService.prototype.toAssetUrl=(path,rev)=>'http://synthetic-asset.test/'+encodeURIComponent(path)+'?v='+encodeURIComponent(rev||'');
"""

def mesh():
    # Asymmetric, fixture-only colored cuboid; valid opaque per-face normals.
    pts=[(-.8,-.6,.9),(.8,-.6,.9),(.8,.6,.9),(-.8,.6,.9),(-.8,-.6,-.9),(.8,-.6,-.9),(.8,.6,-.9),(-.8,.6,-.9)]
    quads=[(0,1,2,3,(255,100,60)),(1,5,6,2,(50,185,245)),(4,0,3,7,(90,220,155)),
           (4,5,1,0,(120,120,255)),(3,2,6,7,(255,220,70)),(5,4,7,6,(200,110,245))]
    faces=[(i,j,k,col) for a,b,c,d,col in quads for i,j,k in [(a,b,c),(a,c,d)]]
    raw=b'FLMESH01'+struct.pack('<I',len(faces))
    for ia,ib,ic,col in faces:
        a,b,c=[pts[i] for i in (ia,ib,ic)]
        u=[b[i]-a[i] for i in range(3)]
        v=[c[i]-a[i] for i in range(3)]
        n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]
        l=math.sqrt(sum(x*x for x in n)); n=[x/l for x in n]
        for point in (a,b,c):raw+=struct.pack('<ffffffBBBB',*point,*n,*col,255)
    return raw

async def verify(page,out):
    checks=[]
    def ok(label):checks.append(label);print('PASS',label,flush=True)
    async def calls(command):return await page.evaluate('c=>window.__modes.calls.filter(x=>x[0]===c).map(x=>x[1])',command)
    async def token(route):
        valid='a'*64 in route.request.url
        await route.fulfill(status=200,body=mesh() if valid else b'bad mesh',
            content_type='application/octet-stream',headers={'Access-Control-Allow-Origin':'*'})
    png=io.BytesIO(); Image.new('RGB',(24,24),(143,148,158)).save(png,format='PNG')
    async def thumb(route):await route.fulfill(status=200,body=png.getvalue(),content_type='image/png')
    await page.route('http://model.localhost/**',token)
    await page.route('http://thumb.localhost/**',thumb)
    await page.route('http://synthetic-asset.test/**',thumb)
    await page.evaluate("""()=>localStorage.setItem('filelane:projects:v1',JSON.stringify([{id:'ext-mode-project',name:'扩展模式项目',rootPath:'D:/fixtures',workspaceFilePath:'D:/fixtures/.filelane/project.json',createdAt:'1',lastOpenedAt:'1'}]))""")
    await page.reload(wait_until='domcontentloaded')
    nav=page.get_by_role('group',name='工作空间',exact=True)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    viewport=page.locator('.fl-vault-viewport')
    item=viewport.locator('[data-entry-id="one"]')
    bad=viewport.locator('[data-entry-id="bad"]')
    ordinary=viewport.locator('[data-entry-id="two"]')
    await expect(item).to_be_visible(timeout=20000)
    await expect(item.locator('img')).to_be_visible()
    assert not await calls('extension-host:load-model')
    ok('网格只用共用静态缩略图，不按卡片加载模型')
    await item.click()
    side=page.get_by_role('complementary',name='资产详情')
    viewer=side.locator('[data-model-viewer]')
    await expect(viewer).to_be_visible()
    canvas=viewer.locator('canvas')
    await canvas.focus()
    await page.wait_for_timeout(160)
    def img(data):return Image.open(io.BytesIO(data)).convert('RGB')
    before=img(await canvas.screenshot())
    # At least 2 colors from a physically rendered surface, not merely a visible empty canvas.
    assert max(max(px)-min(px) for px in before.getdata())>70
    start_count=len(await calls('extension-host:load-model'))
    box=await canvas.bounding_box()
    await page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
    await page.mouse.down()
    await page.mouse.move(box['x']+box['width']/2+40,box['y']+box['height']/2+25,steps=8)
    await page.mouse.up()
    await page.wait_for_timeout(120)
    rotated=img(await canvas.screenshot())
    assert ImageChops.difference(before,rotated).getbbox() is not None
    await page.mouse.wheel(0,-140)
    await page.wait_for_timeout(120)
    zoomed=img(await canvas.screenshot())
    assert ImageChops.difference(rotated,zoomed).getbbox() is not None
    await canvas.press('Home');await page.wait_for_timeout(120)
    reset=img(await canvas.screenshot())
    before.save(out/'before.png'); rotated.save(out/'rotated.png'); zoomed.save(out/'zoomed.png');reset.save(out/'reset.png')
    assert before.size==reset.size
    diff=ImageChops.difference(before,reset).crop((4,4,before.width-4,before.height-4))
    changed=sum(1 for px in diff.getdata() if max(px)>8)
    assert changed/(diff.width*diff.height)<.005,(changed,diff.size)
    assert len(await calls('extension-host:load-model'))==start_count
    await viewer.screenshot(path=out/'asset-inspector.png')
    ok('WebGL 实际渲染像素、拖动旋转、滚轮缩放、重置，无重复模型 Worker 请求')
    await viewer.get_by_role('button',name='打开大型模型预览').click()
    modal=page.get_by_role('dialog',name='3D 模型预览')
    await expect(modal.locator('[data-model-viewer] canvas')).to_be_visible()
    await page.wait_for_timeout(150)
    await modal.screenshot(path=out/'large-preview.png')
    assert len(await calls('extension-host:load-model'))==start_count
    await modal.get_by_role('button',name='关闭3D 模型预览').click()
    await expect(modal).to_have_count(0)
    await expect(viewer).to_be_visible()
    ok('放大使用共享悬浮面板和同一几何，不重新解析')
    await item.dblclick()
    lightbox=page.get_by_role('dialog',name='预览 alpha.obj')
    await expect(lightbox.locator('[data-model-viewer] canvas')).to_be_visible()
    await expect(lightbox.get_by_role('button',name='系统预览')).to_be_visible()
    await lightbox.locator('canvas').focus()
    await lightbox.locator('canvas').press('ArrowRight')
    await expect(lightbox).to_be_visible()
    await lightbox.screenshot(path=out/'lightbox.png')
    await page.keyboard.press('Escape')
    await expect(lightbox).to_have_count(0)
    ok('资产大预览共享交互模型，保留系统预览和关闭')
    await bad.click()
    await expect(side.get_by_text('交互模型不可用，显示静态预览')).to_be_visible()
    await expect(side.locator('img[data-extension-preview]')).to_be_visible()
    await page.evaluate("window.__modes.holdModel=true")
    await ordinary.click();await item.click()
    await expect(side.get_by_text('正在读取 3D 模型…')).to_be_visible()
    await page.wait_for_timeout(100)
    req=(await calls('extension-host:load-model'))[-1]['requestId']
    await ordinary.click()
    assert any(c['requestId']==req for c in await calls('extension-host:cancel-task'))
    await page.wait_for_timeout(1050)
    await expect(side.locator('[data-model-viewer]')).to_have_count(0)
    await page.evaluate("window.__modes.holdModel=false")
    ok('坏缓存退回 PNG，快速换文件取消请求并不显示过时模型')
    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left');await pane.locator('.fl-fb-scroll').focus();await page.keyboard.press('Control+l')
    addr=pane.get_by_label('地址栏路径')
    if not await addr.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first;rr=await crumb.bounding_box();await crumb.click(position={'x':rr['width']-6,'y':rr['height']/2})
    await addr.fill('D:/fixtures');await addr.press('Enter')
    await pane.get_by_text('alpha.obj',exact=True).first.click()
    bp=page.locator('[aria-label="预览与属性"] [data-model-viewer]')
    await expect(bp).to_be_visible(); await bp.scroll_into_view_if_needed()
    await expect(bp.get_by_role('button',name='打开大型模型预览')).to_be_visible()
    before_drag=await calls('fs:drag')
    bcanvas=bp.locator('canvas'); await bcanvas.focus();await bcanvas.press('ArrowLeft')
    bb=await bcanvas.bounding_box()
    await page.mouse.move(bb['x']+bb['width']/2,bb['y']+bb['height']/2)
    await page.mouse.down()
    await page.mouse.move(bb['x']+bb['width']/2+35,bb['y']+bb['height']/2+20,steps=6)
    await page.mouse.up()
    await bp.screenshot(path=out/'browser.png')
    assert before_drag==await calls('fs:drag')
    ok('普通浏览复用同一模型界面，单独拖出原文件仍由原按钮管理')
    await nav.get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text('扩展模式项目',exact=True).first.click()
    node=page.locator('.react-flow__node[data-id="fixture-file"]')
    await expect(node).to_be_visible(timeout=15000)
    await node.click()
    cp=page.locator('.fl-extension-interactive-inspector [data-model-viewer]')
    await expect(cp).to_be_attached();await cp.scroll_into_view_if_needed();await expect(cp).to_be_visible()
    await cp.screenshot(path=out/'canvas.png')
    ok('画布真实文件节点通过现有 Inspector 条件贡献交互预览')
    await page.get_by_role('button',name='设置',exact=True).click()
    d=page.get_by_role('dialog',name='设置');await d.get_by_role('tab',name='插件管理',exact=True).click();await d.get_by_role('button',name='已安装扩展',exact=True).click()
    row=d.locator('[data-extension-id="demo.model"]')
    await expect(row.get_by_text('交互 3D 预览',exact=False)).to_be_visible()
    await row.get_by_role('button',name='禁用 通用模型').click()
    await expect(row.get_by_text('已禁用',exact=True)).to_be_visible()
    await d.get_by_role('button',name='关闭设置').click()
    await expect(cp).to_have_count(0)
    ok('设置声明 V3 交互模型；禁用自动撤除交互贡献')
    (out/'results.json').write_text(json.dumps({'scope':'headless real FileLane/WebGL, synthetic FLMESH01 and native IPC','checks':checks},ensure_ascii=False,indent=2),encoding='utf8')
if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-model-preview-'))
