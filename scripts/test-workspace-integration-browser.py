"""Headless Chromium acceptance of the common browser/canvas file tool surface.

No real OS file commands: native bridge requests are simulated and asserted.
Other project-library read-only UI and Rust native fixture checks are separate.
Run: python -B scripts/test-workspace-integration-browser.py
"""
import asyncio
import json
from pathlib import Path
import runpy

from playwright.async_api import expect

base = runpy.run_path(str(Path(__file__).with_name("test-extension-modes-browser.py")))
run_browser = base["run_browser"]
BRIDGE = base["BRIDGE"] + r"""
const modeInvoke=BridgeService.prototype.invoke;
BridgeService.prototype.invoke=async function(cmd,p){
    if(cmd==='extension-host:run-tool' && window.__modes.holdNextTool){
        window.__modes.holdNextTool=false;
        const ready=modeInvoke.call(this,cmd,p);
        await new Promise(resolve=>window.__modes.releaseTool=resolve);
        return await ready;
    }
    if(cmd==='fs:clipboard-set'){
        window.__modes.calls.push([cmd,p]);
        return {supported:true,ok:true};
    }
    if(cmd==='fs:clipboard-has-files'){
        window.__modes.calls.push([cmd,p]);
        return {supported:true,hasFiles:false,sequence:0};
    }
    if(cmd==='shell:build-menu')return {supported:false,sessionId:null,items:[]};
    return modeInvoke.call(this,cmd,p);
};
"""


async def verify(page,out):
    checks=[]
    root='D:/fixtures'
    tool='extension-host:run-tool'
    text_id='demo.text:stats'
    hash_id='demo.hash:sha'
    menu=page.get_by_test_id('browser-context-menu')
    report=page.locator('[data-extension-tool-report]')
    nav=page.get_by_role('group',name='工作空间',exact=True)
    tools_button=page.get_by_role('button',name='文件工具',exact=True)
    dialog=page.get_by_role('dialog',name='文件工具')
    project={'id':'ext-mode-project','name':'扩展模式项目','rootPath':root,
             'workspaceFilePath':root+'/.filelane/project.json','createdAt':'1','lastOpenedAt':'1'}

    def ok(name, **facts):
        checks.append(dict(check=name,**facts))
        (out/'workspace-integration.json').write_text(json.dumps({
            'scope':'real headless Chromium; simulated native bridge; no OS file commands',
            'checks':checks},ensure_ascii=False,indent=2),encoding='utf8')
        print('PASS',name,flush=True)

    async def calls(command):
        return await page.evaluate('c=>window.__modes.calls.filter(x=>x[0]===c).map(x=>x[1])',command)

    async def ids(scope):
        return sorted(await scope.locator('[data-extension-tool]').evaluate_all(
            "(xs)=>xs.map(x=>x.getAttribute('data-extension-tool'))"))

    async def panel_list(expected):
        await tools_button.click()
        await expect(dialog).to_be_visible()
        assert await ids(dialog)==sorted(expected),(await ids(dialog),expected)

    async def close_tools():
        await dialog.get_by_role('button',name='关闭文件工具').click()
        await expect(dialog).to_have_count(0)

    async def check_context(target, expected):
        await target.click(button='right')
        await expect(menu).to_be_visible()
        assert await ids(menu)==sorted(expected),(await ids(menu),expected)

    async def show_report(expected, paths):
        await expect(report.get_by_text(expected,exact=True)).to_be_visible()
        assert (await calls(tool))[-1]['paths']==paths,(await calls(tool))[-1]
        await page.get_by_role('button',name='关闭扩展工具报告').click()
        await expect(report).to_have_count(0)

    async def open_background(panel):
        toggle=panel.locator('.fl-task-panel-toggle')
        if await toggle.get_attribute('aria-expanded')=='false': await toggle.click()
        await panel.get_by_role('button',name='扩展任务',exact=True).click()
        rules=panel.get_by_role('region',name='扩展后台规则')
        await expect(rules).to_be_visible()
        rule=rules.locator('details').filter(has_text='文字监控')
        if not await rule.evaluate('(e)=>e.open'): await rule.locator('summary').click()
        job=rule.locator('[data-background-id="demo.watch-text:watch"]')
        await expect(job).to_be_visible()
        return job

    async def selected_draft(job, names):
        await job.get_by_role('button',name='用当前选区替换').click()
        await expect(job.get_by_text('输入文件（'+str(len(names))+'/16）')).to_be_visible()
        paths=await job.locator('code').all_inner_texts()
        assert sorted(x.replace(chr(92),'/') for x in paths)==sorted(names),(paths,names)

    lib_project_path=root+'/library-demo'
    lib={'name':'合成联动库','path':root,'projects':[{
        'name':'合成联动项目','path':lib_project_path,'files':[
            {'relPath':'online.txt','size':5,'mtimeMs':1,'offline':False},
            {'relPath':'offline.txt','size':5,'mtimeMs':1,'offline':True},
        ],'cover':'','originalCover':'','coverFile':'','fileTags':{},'searches':[],
        'projectType':'测试','summary':'仅测试','tags':[],'checked':'','scanned':1,'hasFolioMeta':True,
    }]}
    await page.evaluate("""async lib=>{
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('keyval-store',1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('keyval'))r.result.createObjectStore('keyval')};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
        await new Promise((resolve,reject)=>{const tx=db.transaction('keyval','readwrite');tx.objectStore('keyval').put({libs:[lib]},'filelane.library.v1');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});db.close();
        localStorage.setItem('filelane.library.location',JSON.stringify({library:lib.path,selected:lib.projects[0].path,detail:true}));
    }""",lib)
    await page.evaluate("(p)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([p]))", project)
    await page.reload(wait_until='domcontentloaded')
    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left')
    await pane.locator('.fl-fb-scroll').focus()
    await page.keyboard.press('Control+l')
    address=pane.get_by_label('地址栏路径')
    if not await address.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first
        r=await crumb.bounding_box()
        await crumb.click(position={'x':r['width']-6,'y':r['height']/2})
    await address.fill(root); await address.press('Enter')
    alpha=pane.get_by_text('alpha.txt',exact=True).first
    beta=pane.get_by_text('beta.txt',exact=True).first
    image=pane.get_by_text('logo.png',exact=True).first
    await alpha.click()
    await panel_list([text_id,hash_id])
    await page.screenshot(path=out/'01-browser-tools.png')
    await dialog.locator('[data-extension-tool="'+text_id+'"]').click()
    await show_report('统计完成',[root+'/alpha.txt'])
    await check_context(alpha,[text_id,hash_id])
    await menu.locator('[data-extension-tool="'+text_id+'"]').click()
    await show_report('统计完成',[root+'/alpha.txt'])
    ok('浏览同一单选文件，面板/菜单工具集合及宿主参数一致',paths=[root+'/alpha.txt'])

    await alpha.click();await beta.click(modifiers=['Control'])
    await panel_list([text_id,hash_id])
    await close_tools()
    await check_context(beta,[text_id,hash_id])
    await menu.locator('[data-file-action="copy"]').click()
    c=(await calls('fs:clipboard-set'))[-1]
    assert c['mode']=='copy' and set(c['paths'])=={root+'/alpha.txt',root+'/beta.txt'},c
    ok('浏览同型多选，菜单和面板均保留完整选区，复制命令只包含所选路径')
    browser_task=page.get_by_test_id('task-panel')
    browser_job=await open_background(browser_task)
    nconfigs=len(await calls('extension-host:configure-background'))
    await selected_draft(browser_job,[root+'/alpha.txt',root+'/beta.txt'])
    assert len(await calls('extension-host:configure-background'))==nconfigs
    await browser_job.get_by_role('button',name='保存设置').click()
    await expect(browser_job.get_by_role('button',name='执行一次')).to_be_enabled()
    saved=(await calls('extension-host:configure-background'))[-1]
    assert not saved['enabled'] and set(saved['paths'])=={root+'/alpha.txt',root+'/beta.txt'},saved
    await page.screenshot(path=out/'02-browser-background.png')
    await browser_task.locator('.fl-task-panel-toggle').click()
    ok('浏览任务栏使用真实多选创建规则草稿，保存之前不调用宿主，保存后保持暂停')

    await alpha.click();await image.click(modifiers=['Control'])
    await panel_list([hash_id])
    await close_tools()
    await check_context(image,[hash_id])
    await page.screenshot(path=out/'02-browser-mixed-menu.png')
    await page.keyboard.press('Escape')
    await expect(menu).to_have_count(0)
    ok('浏览混选不向仅支持 txt 的扩展部分传递文件，Esc 关闭浮层')

    await alpha.click(button='right')
    await nav.get_by_role('button',name='项目库',exact=True).click()
    await expect(menu).to_have_count(0); await expect(dialog).to_have_count(0)
    await expect(page.locator('.fl-library')).to_be_visible()
    ok('切换项目库时浏览菜单与工具面板不遗留')
    library=page.locator('.fl-library')
    await library.get_by_text('online.txt',exact=True).first.click()
    await library.get_by_role('button',name='任务记录',exact=True).click()
    history=page.get_by_role('dialog',name='任务记录')
    library_job=await open_background(history.get_by_test_id('task-panel'))
    await expect(library_job.get_by_text('输入文件（2/16）')).to_be_visible()
    before=len(await calls('extension-host:configure-background'))
    await selected_draft(library_job,[lib_project_path+'/online.txt'])
    assert len(await calls('extension-host:configure-background'))==before
    await history.get_by_role('button',name='关闭',exact=True).click()
    await library.get_by_text('offline.txt',exact=True).first.click()
    await library.get_by_role('button',name='任务记录',exact=True).click()
    library_job=await open_background(history.get_by_test_id('task-panel'))
    await library_job.get_by_role('button',name='用当前选区替换').click()
    await expect(library_job.get_by_role('alert')).to_contain_text('当前完整选区不可用')
    await expect(library_job.get_by_text('输入文件（2/16）')).to_be_visible()
    assert len(await calls('extension-host:configure-background'))==before
    await page.screenshot(path=out/'03-library-reject-offline.png')
    await history.get_by_role('button',name='关闭',exact=True).click()
    ok('项目库在线本地文件可替换草稿；离线归档项拒绝、跨工作区保留原规则，未调用检出')

    await nav.get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text(project['name'],exact=True).first.click()
    canvas=page.get_by_test_id('rf-workspace')
    await expect(canvas).to_be_visible(timeout=25000)
    node=canvas.locator('.react-flow__node[data-id="fixture-file"]')
    await expect(node).to_be_visible()
    await node.click()
    await panel_list([text_id,hash_id])
    await page.screenshot(path=out/'03-canvas-tools.png')
    await close_tools()
    await check_context(node,[text_id,hash_id])
    await menu.locator('[data-extension-tool="'+hash_id+'"]').click()
    await show_report('校验完成',[root+'/alpha.txt'])
    ok('画布真实文件节点面板和菜单复用相同扩展注册与来源路径')

    task_panel=page.get_by_test_id('task-panel')
    await expect(task_panel).to_be_visible()
    toggle=task_panel.locator('.fl-task-panel-toggle')
    if await toggle.get_attribute('aria-expanded')=='false': await toggle.click()
    task_rows=task_panel.locator('[data-task-id^="extension-tool-"]')
    await expect(task_rows).to_have_count(3)
    assert await task_rows.evaluate_all("(xs)=>xs.every(e=>e.dataset.taskStatus==='completed')")
    ok('浏览、画布的三个扩展执行在项目的同一任务面板产生三个已完成记录')
    canvas_job=await open_background(task_panel)
    await expect(canvas_job.get_by_text('输入文件（2/16）')).to_be_visible()
    await selected_draft(canvas_job,[root+'/alpha.txt'])
    await canvas_job.get_by_role('button',name='撤销未保存修改').click()
    await expect(canvas_job.get_by_text('输入文件（2/16）')).to_be_visible()
    await task_panel.get_by_role('button',name='运行记录').click()
    ok('画布同一节点可作为后台草稿输入，撤销恢复原全局规则且不自动运行')

    await page.evaluate('window.__modes.holdNextTool=true')
    await check_context(node,[text_id,hash_id])
    await menu.locator('[data-extension-tool="'+hash_id+'"]').click()
    await expect(report).to_be_visible()
    running=task_panel.locator('[data-task-id^="extension-tool-"][data-task-status="running"]')
    await expect(running).to_have_count(1)
    await report.get_by_role('button',name='取消任务',exact=True).click()
    await expect(running.get_by_role('button',name='已请求取消')).to_be_disabled()
    await expect(running).to_have_count(1)
    await page.screenshot(path=out/'04-cancel-ack-pending.png')
    cancel_calls=await calls('extension-host:cancel-task')
    assert len(cancel_calls)==1
    assert cancel_calls[0]['requestId']==(await calls(tool))[-1]['requestId']
    # The simulated worker still returns a successful report. A cancel request
    # did not itself set the terminal task status.
    await page.evaluate('window.__modes.releaseTool()')
    await show_report('校验完成',[root+'/alpha.txt'])
    await expect(task_rows).to_have_count(4)
    assert await task_rows.evaluate_all("(xs)=>xs.every(e=>e.dataset.taskStatus==='completed')")
    ok('报告取消请求贯通任务面板；真实停止尚未发生时保持运行状态，收到最终成功才转已完成')

    await nav.get_by_role('button',name='浏览',exact=True).click()
    await expect(menu).to_have_count(0)
    await expect(pane).to_be_visible()
    await expect(alpha).to_be_visible()
    await alpha.click()
    await panel_list([text_id,hash_id])
    await close_tools()
    assert len(await calls(tool))==4
    ok('返回浏览工作区选区可再次调用，共用工具未重复注册或自动执行')
    await page.screenshot(path=out/'05-return-browser.png')

    await nav.get_by_role('button',name='资产库',exact=True).click()
    vault=page.locator('.fl-vault-viewport')
    asset=lambda name: vault.locator('[data-entry-id="'+name+'"]')
    await expect(asset('one')).to_be_visible(timeout=20000)
    await asset('one').click()
    await expect(page.locator('[data-testid=task-panel]:visible')).to_have_count(1)
    asset_job=await open_background(page.locator('[data-workspace=archive]:visible').get_by_test_id('task-panel'))
    await expect(asset_job.get_by_text('输入文件（2/16）')).to_be_visible()
    await selected_draft(asset_job,[root+'/alpha.txt'])
    await asset('offline').click(modifiers=['Control'])
    await asset_job.get_by_role('button',name='用当前选区替换').click()
    await expect(asset_job.get_by_role('alert')).to_contain_text('当前完整选区不可用')
    await expect(asset_job.get_by_text('输入文件（1/16）')).to_be_visible()
    await page.screenshot(path=out/'06-asset-reject-mixed.png')
    assert len(await calls('extension-host:configure-background'))==1
    assert len(await calls('extension-host:run-background'))==0
    assert all(a.get('action') in ('status','lockStatus','mounts','inspect','stats','mountStatus','mountInfos') for a in await calls('library:archive'))
    ok('资产库实际多选含离线资源时拒绝完整选区；四工作区调用一套全局规则，没有自动运行或隐式保存')

    for command in ['fs:move-entry','fs:delete-entries','fs:rename-entry','fs:copy-entry']:
        assert not await calls(command),command
    ok('没有进行磁盘移动、删除、改名、复制，不使用实际系统剪贴板')


if __name__=='__main__':
    asyncio.run(run_browser(BRIDGE,verify,'filelane-workspace-integration-'))
