"""Actual FileLane + Three.js material renderer with bounded synthetic FLMESH02, no real files.
Run: python -B scripts/test-extension-textured-model-browser.py
"""
import asyncio, io, json, runpy, struct
from pathlib import Path
from PIL import Image, ImageChops
from playwright.async_api import expect

base=runpy.run_path(str(Path(__file__).with_name('test-extension-model-browser.py')))
run_browser=base['run_browser']
BRIDGE=base['BRIDGE'].replace("['obj'])],3)","['obj'])],4)")
# Material groups cover each vertex run. First 6 triangles use a 4x4 four-color texture.
def mesh():
    legacy=base['mesh']()
    count=struct.unpack_from('<I',legacy,8)[0]
    body=b'FLMESH02'+struct.pack('<IIII',count,2,1,0)
    body+=struct.pack('<IIIffBBBB',0,6,0,.02,.65,255,255,255,255)
    body+=struct.pack('<IIIffBBBB',6,count-6,0xffffffff,.35,.45,210,180,120,255)
    for i in range(count*3):
        offset=12+i*28
        uv=((0,0),(1,0),(1,1)) if (i//3)%2==0 else ((0,0),(1,1),(0,1))
        body+=legacy[offset:offset+24]+struct.pack('<ffBBBB',*uv[i%3],255,255,255,255)
    body+=struct.pack('<II',4,4)
    for y in range(4):
        for x in range(4):
            color=(255,0,220) if y<2 and x<2 else (0,225,255) if y<2 else (255,200,0) if x<2 else (30,240,45)
            body+=bytes((*color,255))
    return body

async def verify(page,out):
    checks=[]
    def ok(label):checks.append(label);print('PASS',label,flush=True)
    async def calls(command):return await page.evaluate('c=>window.__modes.calls.filter(x=>x[0]===c).map(x=>x[1])',command)
    async def token(route):await route.fulfill(status=200,body=mesh(),content_type='application/octet-stream',headers={'Access-Control-Allow-Origin':'*'})
    thumb_img=io.BytesIO();Image.new('RGB',(24,24),(143,148,158)).save(thumb_img,format='PNG')
    proof=io.BytesIO();Image.new('RGB',(128,128),(10,31,225)).save(proof,format='PNG')
    async def thumb(route): await route.fulfill(status=200,body=thumb_img.getvalue(),content_type='image/png')
    async def asset(route):await route.fulfill(status=200,body=proof.getvalue(),content_type='image/png')
    await page.route('http://model.localhost/**',token)
    await page.route('http://thumb.localhost/**',thumb)
    await page.route('http://synthetic-asset.test/**',asset)
    source_requests=[]
    page.on('request',lambda request:source_requests.append(request.url))
    await page.evaluate("""()=>localStorage.setItem('filelane:projects:v1',JSON.stringify([{id:'ext-mode-project',name:'扩展模式项目',rootPath:'D:/fixtures',workspaceFilePath:'D:/fixtures/.filelane/project.json',createdAt:'1',lastOpenedAt:'1'}]))""")
    await page.reload(wait_until='domcontentloaded')
    nav=page.get_by_role('group',name='工作空间',exact=True)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    vp=page.locator('.fl-vault-viewport [data-entry-id="one"]')
    await expect(vp).to_be_visible(timeout=20000)
    assert not await calls('extension-host:load-model')
    assert not any('threeModelRenderer' in url for url in source_requests)
    await vp.click()
    side=page.get_by_role('complementary',name='资产详情')
    viewer=side.locator('[data-model-format="2"]')
    await expect(viewer).to_be_visible(timeout=30000)
    await expect(viewer).to_have_attribute('aria-busy','false',timeout=30000)
    canvas=viewer.locator('canvas')
    await page.wait_for_timeout(250)
    assert any('threeModelRenderer' in url for url in source_requests)
    def img(data):return Image.open(io.BytesIO(data)).convert('RGB')
    initial=img(await canvas.screenshot())
    initial.save(out/'textured.png')
    # A material tint alone cannot create both magenta- and cyan-dominant pixels
    # on the same source color face. Confirm both actual texture colors rendered.
    pixels=list(initial.getdata())
    assert sum(r>g*1.25 and b>g*1.25 and r>70 and b>70 for r,g,b in pixels)>30
    assert sum(g>r*1.25 and b>r*1.25 and g>70 and b>70 for r,g,b in pixels)>30
    n=len(await calls('extension-host:load-model'))
    assert not await calls('extension-host:render-preview')
    await canvas.focus();await canvas.press('ArrowRight');await canvas.press('ArrowRight');await canvas.press('+')
    await page.wait_for_timeout(200)
    changed=img(await canvas.screenshot())
    changed.save(out/'textured-orbit.png')
    assert ImageChops.difference(initial,changed).getbbox() is not None
    assert len(await calls('extension-host:load-model'))==n
    ok('真实 Three.js 渲染两个不同纹理颜色；旋转缩放不重新解码')
    await viewer.get_by_role('button',name='查看原生材质图').click()
    material=side.locator('[data-model-material-view]')
    await expect(material.locator('img[data-extension-preview]')).to_be_visible(timeout=10000)
    await expect(material.get_by_text('原生材质图',exact=True)).to_be_visible()
    await material.screenshot(path=out/'native-material-mode.png')
    assert await calls('extension-host:render-preview')
    assert len(await calls('extension-host:load-model'))==n
    await material.get_by_role('button',name='返回交互模型').click()
    await expect(viewer).to_be_visible(timeout=20000)
    await expect(viewer).to_have_attribute('aria-busy','false',timeout=20000)
    assert len(await calls('extension-host:load-model'))==n
    ok('同一预览显式切换原生材质 PNG 和交互模型，保留几何和当前视角')
    await viewer.get_by_role('button',name='打开大型模型预览').click()
    d=page.get_by_role('dialog',name='3D 模型预览')
    await expect(d.locator('[data-model-format="2"]')).to_have_attribute('aria-busy','false',timeout=20000)
    await page.wait_for_timeout(150)
    await d.screenshot(path=out/'large-textured.png')
    assert len(await calls('extension-host:load-model'))==n
    await d.get_by_role('button',name='关闭3D 模型预览').click()
    await expect(d).to_have_count(0)
    ok('共享大预览复用多材质几何及实际纹理，不新建原生渲染任务')
    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left');await pane.locator('.fl-fb-scroll').focus();await page.keyboard.press('Control+l')
    addr=pane.get_by_label('地址栏路径')
    if not await addr.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first;rr=await crumb.bounding_box();await crumb.click(position={'x':rr['width']-6,'y':rr['height']/2})
    await addr.fill('D:/fixtures');await addr.press('Enter')
    await pane.get_by_text('alpha.obj',exact=True).first.click()
    browser_preview=page.locator('[aria-label="预览与属性"] [data-model-format="2"]')
    await expect(browser_preview).to_have_attribute('aria-busy','false',timeout=20000)
    await browser_preview.scroll_into_view_if_needed()
    await browser_preview.screenshot(path=out/'browser-textured.png')
    await nav.get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text('扩展模式项目',exact=True).first.click()
    node=page.locator('.react-flow__node[data-id="fixture-file"]')
    await expect(node).to_be_visible(timeout=20000);await node.click()
    canvas_preview=page.locator('.fl-extension-interactive-inspector [data-model-format="2"]')
    await expect(canvas_preview).to_have_attribute('aria-busy','false',timeout=20000)
    await canvas_preview.scroll_into_view_if_needed()
    await canvas_preview.screenshot(path=out/'canvas-textured.png')
    ok('V4 通过原有浏览及画布检查器，共享真实材质互动')
    (out/'results.json').write_text(json.dumps({'checks':checks,'scope':'real headless FileLane/Three.js, synthetic FLMESH02 and original native PNG mock'},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-textured-model-'))
