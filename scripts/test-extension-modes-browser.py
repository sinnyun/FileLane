"""Real FileLane Chrome UI with simulated native bridge; no user files or desktop.
Run: python -B scripts/test-extension-modes-browser.py"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect
run_browser=runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))['main']

BRIDGE=r"""
const oldMock=BridgeService.prototype.invokeMock;
const rec=(id,name,capabilities,protocolVersion=2)=>({manifest:{schemaVersion:1,id,name,version:'1.0.0',worker:{entry:'worker.exe',protocolVersion},capabilities},enabled:true,active:true});
const cap=(kind,id,label,extensions=[])=>({kind,id,label,extensions});
const textId='demo.text',hashId='demo.hash',infoId='demo.info',job1='demo.watch-text',job2='demo.watch-image';
let records=[
 rec(textId,'文字统计工具',[cap('tool','stats','统计文本',['txt']),cap('inspector','info','文字信息',['txt'])]),
 rec(hashId,'哈希计算工具',[cap('tool','sha','校验哈希')]),
 rec(infoId,'文件属性检查器',[cap('inspector','info','文件信息')]),
 rec(job1,'文字后台',[cap('background','watch','文字监控',['txt'])]),
 rec(job2,'图像后台',[cap('background','watch','图像监控',['png'])]),
 rec('demo.legacy','旧插件',[{kind:'tool',extensions:['txt']}],1),
];
const defaultJob=(extensionId,label)=>({extensionId,capabilityId:'watch',label,enabled:false,paths:[],intervalSeconds:60,trigger:'manual',running:false});
let jobs={[job1]:defaultJob(job1,'文字监控'),[job2]:defaultJob(job2,'图像监控')};
const fixtureRows=[
 ['one','alpha.txt','online'],['two','beta.txt','online'],['png','logo.png','online'],['offline','old.txt','offline']
];
const entries=fixtureRows.map(([id,name,status])=>({id,kind:'asset',title:name,sourcePath:'D:/fixtures/'+name,category:'fixture',tags:[],
 storageMode:'indexed',diskIdentity:{status},fileMeta:{ext:name.split('.').at(-1),sizeBytes:5,thumbState:'none'},createdAt:'1',updatedAt:'1'}));
const report=(summary,value)=>({summary,fields:[{label:'报告结果',value}]});
const active=id=>records.some(r=>r.manifest.id===id&&r.active&&r.enabled);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
window.__modes={calls:[],cancelled:[],nextInput:null,holdInspector:false,toolDelay:0,toolFail:false,backgroundFail:false,jobRuns:{},jobs};
BridgeService.prototype.isTauri=()=>true;
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.invoke=async function(cmd,p){
 const m=window.__modes;m.calls.push([cmd,p]);
 switch(cmd){
 case 'extension-host:list':return {extensions:records};
 case 'extension-host:set-enabled':{
   records=records.map(r=>r.manifest.id===p.id?{...r,enabled:p.enabled,active:p.enabled}:r);
   if(jobs[p.id]&&!p.enabled)jobs[p.id]={...jobs[p.id],enabled:false,running:false};
   return records.find(r=>r.manifest.id===p.id);
 }
 case 'extension-host:uninstall':
   records=records.filter(r=>r.manifest.id!==p.id);delete jobs[p.id];return {removed:true};
 case 'extension-host:run-tool':
   await wait(m.toolDelay);
   if(m.cancelled.includes(p.requestId))throw Error('任务已取消');
   if(m.toolFail)throw Error('示例读取失败');
   if(!active(p.id))throw Error('扩展已停用');
   return {extensionId:p.id,capabilityId:p.capabilityId,label:'只读报告',report:report(p.id===textId?'统计完成':'校验完成',p.paths.join(' | '))};
 case 'extension-host:inspect':{
   const path=p.path, ext=path.split('.').at(-1);
   if(m.holdInspector && path.endsWith('alpha.txt'))await wait(900);
   const groups=[];
   if(active(textId)&&ext==='txt')groups.push({extensionId:textId,capabilityId:'info',label:'文字信息',report:report('文字检查',path)});
   if(active(infoId))groups.push({extensionId:infoId,capabilityId:'info',label:'文件信息',report:report('通用信息',path.endsWith('logo.png')?'<img src=x onerror=alert(1)>':path)});
   return {groups};
 }
 case 'extension-host:cancel-task':m.cancelled.push(p.requestId);return {cancelled:true};
 case 'extension-host:list-background':return {jobs:Object.values(jobs)};
 case 'extension-host:configure-background':{
   const j=jobs[p.id];
   jobs[p.id]={...j,paths:p.paths,trigger:p.trigger,intervalSeconds:p.intervalSeconds,enabled:p.enabled,running:false};
   if(p.enabled&&p.trigger==='interval')setTimeout(()=>{
     if(jobs[p.id]?.enabled){
       m.jobRuns[p.id]=(m.jobRuns[p.id]||0)+1;
       jobs[p.id]={...jobs[p.id],lastRunAt:'2026-12-31T12:00:00Z',lastReport:report('自动定时完成',m.jobRuns[p.id])};
     }
   },450);
   return jobs[p.id];
 }
 case 'extension-host:run-background':{
   if(m.backgroundFail)throw Error('后台扩展忙，稍后重试');
   const j=jobs[p.id];if(!j.paths.length)throw Error('未配置');
   jobs[p.id]={...j,running:true};await wait(120);
   jobs[p.id]={...jobs[p.id],running:false,lastRunAt:'2026-12-31T12:01:00Z',lastReport:report('手动执行完成',j.paths[0])};
   return jobs[p.id];
 }
 case 'public-archive:pick-file':return {cancelled:!m.nextInput,path:m.nextInput};
 case 'asset-vault:list':return {activeVaultId:'v',vaults:[{id:'v',name:'测试资源库',dir:'D:/fixture-vault',active:true,exists:true,entryCount:entries.length}]};
 case 'asset-vault:get-facets':return {vaultId:'v',vaultName:'测试资源库',vaultDir:'D:/fixture-vault',totalCount:entries.length,totalBytes:20,sources:[],virtualFolders:[],smartFolders:[],collections:[],categories:[],tags:[],exts:[],kinds:[],statuses:[],storageModes:[]};
 case 'asset-vault:query-layout':return {vaultId:'v',totalCount:entries.length,elapsedMs:1,items:entries.map(e=>({id:e.id,kind:e.kind,thumbState:'none',aspectRatio:1.3,isDir:false,ext:e.fileMeta.ext,storageMode:e.storageMode,status:e.diskIdentity.status,rev:e.updatedAt}))};
 case 'asset-vault:fetch-window':return {vaultId:'v',entries:entries.filter(e=>p.ids.includes(e.id))};
 case 'public-archive:load':return {store:{version:2,storageDir:'D:/fixture-vault',entries,updatedAt:'1'}};
 case 'fs:list-children':return {parentPath:p.parentPath,entries:p.parentPath?.toLowerCase().includes('fixtures')?entries.filter(e=>e.diskIdentity.status==='online').map(e=>({id:e.id,path:e.sourcePath,name:e.title,kind:'file',size:5,mtimeMs:1,mimeType:null})):[],totalCount:3,directFolderCount:0,directFileCount:3,totalRecursiveCount:3};
 case 'host:open-workspace':
   if(p.path.endsWith('.v2'))throw Error('WORKSPACE_NOT_FOUND');
   return {version:1,name:'扩展模式项目',rootPath:'D:/fixtures',viewport:{x:0,y:0,zoom:1,width:900,height:600,bounds:{minX:0,minY:0,maxX:900,maxY:600}},items:[
    {id:'fixture-file',kind:'file',title:'alpha.txt',sourcePath:'D:/fixtures/alpha.txt',archiveSource:null,mimeType:'text/plain',position:{x:100,y:100},size:{width:200,height:140},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{size:5,mtimeMs:1}},
   ],relations:[],savedAt:'2026-12-31T00:00:00Z'};
 }
 return oldMock.call(this,cmd,p);
};
"""
async def verify(page,out):
    checks=[]
    def ok(label): checks.append(label);print('PASS',label,flush=True)
    await page.evaluate("""()=>localStorage.setItem('filelane:projects:v1',JSON.stringify([{id:'ext-mode-project',name:'扩展模式项目',rootPath:'D:/fixtures',workspaceFilePath:'D:/fixtures/.filelane/project.json',createdAt:'1',lastOpenedAt:'1'}]))""")
    await page.reload(wait_until='domcontentloaded')
    nav=page.get_by_role('group',name='工作空间',exact=True)
    async def calls(command): return await page.evaluate('c=>window.__modes.calls.filter(x=>x[0]===c).map(x=>x[1])',command)
    async def show_settings():
        await page.get_by_role('button',name='设置',exact=True).click()
        d=page.get_by_role('dialog',name='设置')
        await d.get_by_role('tab',name='插件管理',exact=True).click()
        await d.get_by_role('button',name='已安装扩展',exact=True).click()
        await expect(d.get_by_role('region',name='独立功能扩展')).to_be_visible()
        await expect(d.locator('[data-background-id]')).to_have_count(0)
        return d
    async def close_settings(d):
        await d.get_by_role('button',name='关闭设置').click()
    async def show_tasks():
        dock=page.locator('[data-testid="task-panel"]:visible')
        await expect(dock).to_have_count(1)
        toggle=dock.locator('.fl-task-panel-toggle')
        if await toggle.get_attribute('aria-expanded')!='true':
            await toggle.click()
        await dock.get_by_role('button',name='扩展任务',exact=True).click()
        await expect(dock.get_by_role('region',name='扩展后台规则')).to_be_visible()
        return dock
    async def expand_rule(dock,label):
        summary=dock.locator('summary').filter(has_text=label)
        if not await summary.evaluate('el=>el.parentElement.open'):
            await summary.click()
    async def close_report():
        await page.get_by_role('button',name='关闭扩展工具报告').click()
        await expect(page.locator('[data-extension-tool-report]')).to_have_count(0)
    tool='extension-host:run-tool'
    inspect='extension-host:inspect'
    menu=page.get_by_test_id('browser-context-menu')
    report_ui=page.locator('[data-extension-tool-report]')
    await nav.get_by_role('button',name='资产库',exact=True).click()
    card=lambda ident:page.locator('.fl-vault-viewport [data-entry-id='+ident+']')
    a,b,img,offline=[card(x) for x in ['one','two','png','offline']]
    await expect(a).to_be_visible(timeout=25000)
    await a.click(button='right')
    await expect(menu.get_by_role('menuitem',name='统计文本（文字统计工具）')).to_be_visible()
    await expect(menu.get_by_role('menuitem',name='校验哈希（哈希计算工具）')).to_be_visible()
    await expect(menu.locator('[data-extension-tool*="legacy"]')).to_have_count(0)
    await menu.get_by_role('menuitem',name='统计文本（文字统计工具）').click()
    await expect(report_ui.get_by_text('统计完成')).to_be_visible()
    assert (await calls(tool))[-1]['paths']==['D:/fixtures/alpha.txt']
    await page.screenshot(path=out/'tool-report.png')
    await close_report()
    ok('两种工具同时通过共享资产右键入口声明，V1预留声明未执行')
    await a.click()
    await b.click(modifiers=['Control'])
    await b.click(button='right')
    await menu.get_by_role('menuitem',name='校验哈希（哈希计算工具）').click()
    await expect(report_ui.get_by_text('校验完成')).to_be_visible()
    assert set((await calls(tool))[-1]['paths'])=={'D:/fixtures/alpha.txt','D:/fixtures/beta.txt'}
    await close_report()
    await a.click();await img.click(modifiers=['Control']);await img.click(button='right')
    await expect(menu.locator('[data-extension-tool="demo.text:stats"]')).to_have_count(0)
    await expect(menu.locator('[data-extension-tool="demo.hash:sha"]')).to_be_visible()
    await page.keyboard.press('Escape')
    await offline.click(button='right')
    await expect(menu.locator('[data-extension-tool]')).to_have_count(0)
    await page.keyboard.press('Escape')
    ok('多选完整交给工具，不符合格式的混选不部分执行；离线资产不提供入口')
    await page.evaluate('window.__modes.toolFail=true')
    await a.click(button='right');await menu.get_by_role('menuitem',name='统计文本（文字统计工具）').click()
    await expect(report_ui.get_by_role('alert')).to_contain_text('示例读取失败')
    await close_report()
    await page.evaluate('window.__modes.toolFail=false;window.__modes.toolDelay=900')
    await a.click(button='right');await menu.get_by_role('menuitem',name='统计文本（文字统计工具）').click()
    before=(await calls(tool))[-1]['requestId']
    await report_ui.get_by_role('button',name='取消任务').click()
    await expect(report_ui.get_by_text('已请求取消，等待结束',exact=False).first).to_be_visible()
    assert any(x['requestId']==before for x in await calls('extension-host:cancel-task'))
    await expect(report_ui.get_by_text('任务已取消',exact=True)).to_be_visible()
    await close_report()
    await page.evaluate('window.__modes.toolDelay=0')
    ok('工具失败有明确错误，区分请求取消与实际终态')
    details=page.get_by_role('complementary',name='资产详情')
    # Select a fresh file before deferred A to guarantee a new request.
    await img.click()
    section=details.get_by_role('region',name='扩展检查器')
    await expect(section).to_be_attached()
    await section.scroll_into_view_if_needed()
    await expect(section.get_by_text('<img src=x onerror=alert(1)>')).to_be_visible()
    await expect(section.locator('img')).to_have_count(0)
    await page.evaluate('window.__modes.holdInspector=true')
    await a.click();await section.scroll_into_view_if_needed()
    await expect(section.get_by_text('读取当前文件信息…')).to_be_visible()
    for _ in range(15):
        if any(q['path'].endswith('alpha.txt') for q in await calls(inspect)):break
        await page.wait_for_timeout(50)
    old=(await calls(inspect))[-1]['requestId']
    await b.click();await section.scroll_into_view_if_needed()
    await expect(section.get_by_text('文字信息',exact=True)).to_be_visible()
    await expect(section.get_by_text('文件信息',exact=True)).to_be_visible()
    await expect(section.get_by_text('D:/fixtures/beta.txt',exact=True)).to_have_count(2)
    await page.wait_for_timeout(1000)
    await expect(section.get_by_text('D:/fixtures/alpha.txt',exact=True)).to_have_count(0)
    assert any(x['requestId']==old for x in await calls('extension-host:cancel-task'))
    await section.screenshot(path=out/'inspector.png')
    ok('多组检查器一处渲染，快速切换丢弃旧请求，报告文本非HTML')
    await a.click()
    dock=await show_tasks()
    await expect(dock.locator('summary').filter(has_text='文字监控')).to_be_visible()
    await expand_rule(dock,'文字监控')
    await expand_rule(dock,'图像监控')
    job=dock.locator('[data-background-id="demo.watch-text:watch"]')
    other=dock.locator('[data-background-id="demo.watch-image:watch"]')
    await expect(job).to_be_visible()
    await expect(other).to_be_visible()
    await expect(job.get_by_role('button',name='执行一次')).to_be_disabled()
    await expect(job.get_by_role('button',name='启动自动任务')).to_be_disabled()
    await page.evaluate("window.__modes.nextInput='D:/fixtures/logo.png'")
    await job.get_by_role('button',name='添加文件').click()
    await expect(job.get_by_role('alert')).to_contain_text('不支持')
    await job.get_by_role('button',name='追加当前选区').click()
    await expect(job.get_by_text('D:/fixtures/alpha.txt',exact=True)).to_be_visible()
    assert not await calls('extension-host:configure-background')
    await page.evaluate("window.__modes.nextInput='D:/fixtures/alpha.txt'")
    await expect(job.get_by_text('输入文件（1/16）')).to_be_visible()
    await job.get_by_role('button',name='添加文件').click()
    await expect(job.get_by_role('alert')).to_contain_text('已经')
    await job.get_by_role('button',name='保存设置').click()
    await expect(job.get_by_role('button',name='执行一次')).to_be_enabled()
    assert (await calls('extension-host:configure-background'))[-1]['enabled'] is False
    await job.get_by_role('button',name='执行一次').click()
    await expect(job.get_by_text('手动执行完成')).to_be_visible()
    await expect(other.get_by_text('尚未执行',exact=False)).to_be_visible()
    ok('资产库实际选区加入工作区后台规则草稿，错格式和重复拒绝；两种规则独立手动执行')
    await job.get_by_label('执行规则').select_option('interval')
    await job.get_by_label('检查间隔（秒）').fill('9')
    await expect(job.get_by_role('button',name='启动自动任务')).to_be_disabled()
    await job.get_by_label('检查间隔（秒）').fill('10')
    await job.get_by_role('button',name='启动自动任务').click()
    await expect(job.get_by_text('自动任务已开启')).to_be_visible()
    await expect(job.get_by_text('自动定时完成')).to_be_visible(timeout=8000)
    await job.get_by_role('button',name='暂停自动任务').click()
    await expect(job.get_by_text('自动任务已暂停')).to_be_visible()
    assert (await calls('extension-host:configure-background'))[-1]['paths']==['D:/fixtures/alpha.txt']
    await page.evaluate("window.__modes.nextInput='D:/fixtures/logo.png'")
    await other.get_by_role('button',name='添加文件').click()
    await other.get_by_label('执行规则').select_option('on_change')
    await other.get_by_role('button',name='启动自动任务').click()
    await expect(other.get_by_text('自动任务已开启')).to_be_visible()
    await page.evaluate("""()=>{const j=window.__modes.jobs['demo.watch-image'];j.lastReport={summary:'文件变化执行完成',fields:[{label:'文件',value:j.paths[0]}]};j.lastRunAt='2026-12-31T12:00:00Z'}""")
    await expect(other.get_by_text('文件变化执行完成')).to_be_visible(timeout=8000)
    await other.screenshot(path=out/'background.png')
    await expect(job.get_by_text('自动任务已暂停')).to_be_visible()
    await page.evaluate('window.__modes.backgroundFail=true')
    await job.get_by_role('button',name='执行一次').click()
    await expect(job.get_by_role('alert')).to_contain_text('后台扩展忙')
    await page.evaluate('window.__modes.backgroundFail=false')
    ok('周期、文件变化状态由宿主轮询同步，暂停保留路径，冲突失败独立显示')
    await dock.locator('.fl-task-panel-toggle').click()
    reads=len(await calls('extension-host:list-background'))
    await page.wait_for_timeout(1650)
    assert len(await calls('extension-host:list-background'))==reads
    d=await show_settings()
    await expect(d.get_by_text('在工作区任务面板管理后台规则、执行和报告。',exact=True).first).to_be_visible()
    await close_settings(d)

    await nav.get_by_role('button',name='浏览',exact=True).click()
    pane=page.get_by_test_id('bw-pane-left');await pane.locator('.fl-fb-scroll').focus();await page.keyboard.press('Control+l')
    addr=pane.get_by_label('地址栏路径')
    if not await addr.is_visible():
        crumb=pane.locator('.fl-fb-crumb-box').first;rr=await crumb.bounding_box();await crumb.click(position={'x':rr['width']-6,'y':rr['height']/2})
    await addr.fill('D:/fixtures');await addr.press('Enter')
    alpha=pane.get_by_text('alpha.txt',exact=True).first
    await alpha.click()
    bsp=page.locator('[aria-label="预览与属性"] [data-extension-inspector]')
    await expect(bsp).to_be_attached();await bsp.scroll_into_view_if_needed();await expect(bsp.get_by_text('文件信息')).to_be_visible()
    await alpha.click(button='right');await menu.get_by_role('menuitem',name='统计文本（文字统计工具）').click()
    await expect(report_ui.get_by_text('统计完成')).to_be_visible()
    await close_report()
    ok('浏览工作区通过同一右键工具与共享多组详情检查器')

    await nav.get_by_role('button',name='项目',exact=True).click()
    await page.locator('.fl-project-home').get_by_text('扩展模式项目',exact=True).first.click()
    canvas=page.get_by_test_id('rf-workspace');await expect(canvas).to_be_visible(timeout=25000)
    node=canvas.locator('.react-flow__node[data-id="fixture-file"]')
    await expect(node).to_be_visible(timeout=15000)
    await node.click(button='right')
    await expect(menu.get_by_role('menuitem',name='校验哈希（哈希计算工具）')).to_be_visible()
    await menu.get_by_role('menuitem',name='校验哈希（哈希计算工具）').click()
    await expect(report_ui.get_by_text('校验完成')).to_be_visible()
    await close_report()
    ok('画布真实文件节点通过原共享文件菜单执行扩展工具')

    d=await show_settings()
    row=d.locator('[data-extension-id="demo.text"]')
    await row.get_by_role('button',name='禁用 文字统计工具').click()
    await expect(row.get_by_text('已禁用',exact=True)).to_be_visible()
    await close_settings(d)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    await a.click(button='right')
    await expect(menu.locator('[data-extension-tool="demo.text:stats"]')).to_have_count(0)
    await expect(menu.locator('[data-extension-tool="demo.hash:sha"]')).to_be_visible()
    await page.keyboard.press('Escape')
    await a.click();await section.scroll_into_view_if_needed()
    await expect(section.get_by_text('文件信息')).to_be_visible()
    await expect(section.get_by_text('文字信息',exact=True)).to_have_count(0)
    d=await show_settings()
    row=d.locator('[data-extension-id="demo.watch-image"]')
    await row.get_by_role('button',name='卸载 图像后台').click()
    await d.get_by_role('button',name='确认卸载').click()
    await expect(row).to_have_count(0)
    await close_settings(d)
    dock=await show_tasks()
    await expect(dock.locator('[data-background-id="demo.watch-image:watch"]')).to_have_count(0)
    await expand_rule(dock,'文字监控')
    await expect(dock.locator('[data-background-id="demo.watch-text:watch"]')).to_be_visible()
    ok('禁用仅撤销该扩展工具/检查器，卸载仅移除对应后台任务，其余继续工作')
    (out/'results.json').write_text(json.dumps({'scope':'Real headless Chrome; simulated native IPC and scheduler responses','checks':checks},ensure_ascii=False,indent=2),encoding='utf8')
if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-extension-modes-'))
