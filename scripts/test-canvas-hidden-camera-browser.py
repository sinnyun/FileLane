"""Real headless FileLane canvas -> hidden browser regression, synthetic IPC only.
Exercise the queued project auto-fit during the workspaces retained by WorkspaceScope.
Run: python -B scripts/test-canvas-hidden-camera-browser.py
"""
import asyncio,json,runpy
from pathlib import Path
from playwright.async_api import expect

base=runpy.run_path(str(Path(__file__).with_name('test-extension-modes-browser.py')))
run_browser=base['run_browser']


async def verify(page,out):
    errors=[]; bad_svg=[]; results=[]
    page.on('pageerror',lambda exc:errors.append(str(exc)))
    page.on('console',lambda msg:bad_svg.append(msg.text[:350]) if 'NaN' in msg.text and any(x in msg.text for x in ['<svg>','<pattern>','<circle>']) else None)
    project={'id':'hidden-camera-fixture','name':'扩展模式项目','rootPath':'D:/fixtures',
        'workspaceFilePath':'D:/fixtures/.filelane/project.json','createdAt':'1','lastOpenedAt':'1'}
    await page.evaluate("(p)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([p]))",project)
    await page.reload(wait_until='domcontentloaded')
    group=page.get_by_role('group',name='工作空间',exact=True)
    browse=group.get_by_role('button',name='浏览',exact=True)
    project_button=group.get_by_role('button',name='项目',exact=True)
    for delay in (0,5,20,45,65,100,150,220):
        await project_button.click()
        home=page.locator('.fl-project-home:visible')
        await expect(home).to_be_visible()
        # Switch as soon as the new canvas mounts, either before or during the
        # previous delayed fit. Use the actual workspace button, not a mock store.
        await page.evaluate("""delay=>{
            window.__hideCameraDone=false;
            const observer=new MutationObserver(()=>{
                if(!document.querySelector('[data-workspace=project]:not([hidden]) .react-flow'))return;
                observer.disconnect();
                setTimeout(()=>{
                    const button=[...document.querySelectorAll('[aria-label="工作空间"] button')].find(x=>x.textContent.trim()==='浏览');
                    if(button){button.click();window.__hideCameraDone=true;}
                },delay);
            });
            observer.observe(document.body,{childList:true,subtree:true,attributes:true});
        }""",delay)
        await home.get_by_text(project['name'],exact=True).first.click()
        await page.wait_for_function("window.__hideCameraDone")
        await expect(page.get_by_test_id('browser-workspace')).to_be_visible(timeout=12000)
        # Prior D3 animation lasts 250ms: allow the full vulnerable interval.
        await page.wait_for_timeout(400)
        assert await page.evaluate("document.querySelector('#root').childElementCount>0")
        assert not errors,errors
        assert not bad_svg,bad_svg
        await project_button.click()
        canvas=page.locator('[data-workspace=project]:visible').get_by_test_id('rf-workspace')
        await expect(canvas).to_be_visible(timeout=12000)
        transform=await canvas.locator('.react-flow__viewport').evaluate("e=>{const s=getComputedStyle(e).transform;const m=new DOMMatrixReadOnly(s);return [m.e,m.f,m.a].every(Number.isFinite)&&m.a>0?s:null}")
        assert transform is not None,'invalid camera after returning'
        await expect(canvas.locator('.react-flow__node[data-id="fixture-file"]')).to_be_visible()
        close=page.get_by_role('button',name='关闭 '+project['name'],exact=True)
        await close.click()
        await expect(home).to_be_visible()
        results.append({'delayBeforeHideMs':delay,'finiteCamera':True,'transform':transform})
        print('PASS rapid actual project/browse switch',delay,transform,flush=True)
    (out/'hidden-camera-browser.json').write_text(json.dumps({'samples':results,'pageErrors':errors,'nonfiniteGeometryWarnings':bad_svg},ensure_ascii=False,indent=2),encoding='utf8')
    await page.screenshot(path=out/'hidden-camera-recovered.png')


if __name__=='__main__':
    asyncio.run(run_browser(base['BRIDGE'],verify,'filelane-hidden-camera-'))
