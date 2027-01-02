"""Actual selected toolbar pointer reachability at canvas edges in real headless Chrome.
Reuses the existing isolated browser fixture; native file API simulated/read-only.
"""
import asyncio,json,runpy
from pathlib import Path
from playwright.async_api import expect

base=runpy.run_path(str(Path(__file__).with_name('test-folder-focus-toolbar-browser.py')))
host=base['host']


def fixture(out):
    rec,tree=base['fixture'](out)
    project=Path(rec['project']['rootPath'])
    docpath=Path(rec['project']['workspaceFilePath'])
    doc=json.loads(docpath.read_text(encoding='utf8'))
    left=next(n for n in doc['items'] if n['id']=='internal-focus')
    left['position']={'x':-60,'y':100}
    right=project/'右侧资料';right.mkdir();(right/'右侧样本.txt').write_text('fixture',encoding='utf8')
    clone={**left,'id':'right-edge','title':'右侧资料','sourcePath':str(right),'position':{'x':900,'y':100}}
    doc['items'].append(clone)
    docpath.write_text(json.dumps(doc,ensure_ascii=False),encoding='utf8')
    rec['right']=str(right)
    return rec,tree


async def exercise(page,out,rec):
    checks=[]
    project=rec['project']
    await page.evaluate("(p)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([p]))",project)
    await page.reload(wait_until='domcontentloaded')
    await page.get_by_role('group',name='工作空间').get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text(project['name'],exact=True).first.click()
    canvas=page.get_by_test_id('rf-workspace')
    await expect(canvas).to_be_visible(timeout=15000)
    await page.wait_for_timeout(1100)

    async def measure(button):
        return await button.evaluate("""e=>{
           const r=e.getBoundingClientRect(),t=e.closest('.fl-rf-node-toolbar'),b=t.getBoundingClientRect(),c=t.closest('.react-flow').getBoundingClientRect();
           const safe=e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
           const shift=[parseFloat(t.style.getPropertyValue('--fl-node-toolbar-shift-x')||'0'),parseFloat(t.style.getPropertyValue('--fl-node-toolbar-shift-y')||'0')];
           return {toolbar:[b.left,b.top,b.right,b.bottom],canvas:[c.left,c.top,c.right,c.bottom],shift,hit:safe};
        }""")
    async def assert_toolbar(button):
        await expect(button).to_be_visible(timeout=15000)
        end=asyncio.get_running_loop().time()+4
        while True:
            measured=await measure(button)
            l,t,r,b=measured['toolbar'];cl,ct,cr,cb=measured['canvas']
            if measured['hit'] and l>=cl-1 and t>=ct-1 and r<=cr+1 and b<=cb+1: return measured
            if asyncio.get_running_loop().time()>end: raise AssertionError(measured)
            await page.wait_for_timeout(80)
    toolbar=canvas.locator('.fl-rf-node-toolbar')
    overlay=page.get_by_test_id('focused-folder-overlay')
    for node_id,side,marker in [('internal-focus','left','内部甲.txt'),('right-edge','right','右侧样本.txt')]:
        node=canvas.locator(f'.react-flow__node[data-id="{node_id}"]')
        header=node.locator('.fl-rf-folder-header .fl-rf-folder-title').first
        await expect(header).to_be_visible(timeout=15000)
        await header.click()
        button=toolbar.get_by_test_id('focus-folder-toolbar')
        measured=await assert_toolbar(button)
        assert abs(measured['shift'][0])>2 or abs(measured['shift'][1])>2, 'edge case never actually needed clamping'
        if side=='left':assert measured['shift'][0]>0,measured
        else:assert measured['shift'][0]<0,measured
        await page.screenshot(path=out/f'toolbar-{side}.png')
        await button.click() # Actual Playwright pointer, never forced.
        await expect(overlay.get_by_text(marker,exact=True).first).to_be_visible(timeout=16000)
        await overlay.get_by_role('button',name='关闭聚焦文件浏览器',exact=True).click()
        await expect(overlay).to_have_count(0)
        checks.append({'case':side,'realPointerClick':True,**measured})
        print('PASS toolbar edge',side,measured,flush=True)

    # Select the left node before narrowing: onlyRenderVisibleElements
    # correctly unmounts the far-right node when it leaves the viewport.
    left=canvas.locator('.react-flow__node[data-id="internal-focus"]')
    await left.locator('.fl-rf-folder-header .fl-rf-folder-title').first.click()
    # Now the selected node is visible in both viewport sizes.
    await page.set_viewport_size({'width':960,'height':640})
    button=toolbar.get_by_test_id('focus-folder-toolbar')
    measured=await assert_toolbar(button)
    await page.screenshot(path=out/'toolbar-narrow.png')
    checks.append({'case':'narrow-resize','realPointerHit':True,**measured})
    (out/'toolbar-clamp-results.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2),encoding='utf8')


if __name__=='__main__':
    host.fixture=fixture
    host.exercise=exercise
    asyncio.run(host.browser_only())
