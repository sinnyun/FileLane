"""Run: python -B scripts/test-asset-sidebar-browser.py
Headless real FileLane archive workspace; synthetic folders, filters and native IPC. Outputs to TEMP.
"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect

fixture = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))
bridge = fixture['BRIDGE'] + r"""
const baseSidebar=BridgeService.prototype.invoke;
BridgeService.prototype.invoke=async function(cmd,p) {
 if(cmd==='asset-vault:batch-mutate' && p.addFolderIds){window.__assetCalls.push([cmd,p]);return {changed:p.ids.length,removed:0}}
 const result=await baseSidebar.call(this,cmd,p);
 if (cmd!=='asset-vault:get-facets') return result;
 const n=Number(sessionStorage.getItem('rows')||80);
 const grid=f=>Array.from({length:n},(_,i)=>f(i));
 return {...result,
   sources:grid(i=>({id:'s'+i,mode:'indexed',kind:'watch_folder',name:'来源 '+i,rootPath:'D:/fixture/'+i,count:1})),
   virtualFolders:grid(i=>({id:'f'+i,parentId:i===1?'f0':null,name:'文件夹 '+i,order:i,count:1})),
   smartFolders:grid(i=>({id:'m'+i,name:'智能 '+i,query:{},count:1})),
   categories:grid(i=>({key:'设计分组 '+i,count:1})),
   tags:grid(i=>({key:'标签 '+i,count:1})),
   tagGroups:grid(i=>({id:'t'+i,name:'标签组 '+i,tags:['标签 '+i]})),
 };
};
"""

async def verify(page, out):
    checks, metrics = [], []
    def ok(s): checks.append(s); print('PASS',s,flush=True)
    names = ['来源 / 索引目录','虚拟文件夹','智能文件夹','分组','标签']
    rail = page.locator('aside.fl-vault-sidebar')
    def group(name): return rail.get_by_role('button',name=name,exact=True)
    async def open_vault():
        await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
        await expect(rail.get_by_text('来源 / 索引目录',exact=True)).to_be_visible(timeout=20000)
    async def choose(name):
        if await group(name).get_attribute('aria-expanded') != 'true': await group(name).click()
        await expect(group(name)).to_have_attribute('aria-expanded','true')
    async def assert_rects(name, width, height):
        data=await rail.evaluate("""el=>{
          const box=e=>e.getBoundingClientRect(), r=box(el);
          const panel=el.querySelector('.fl-vault-nav-section[data-open=true] .fl-vault-nav-list');
          const hits=[el.querySelector('.fl-archive-link'),...el.querySelectorAll('.fl-vault-nav-toggle')].every(b=>{
            const p=box(b), h=document.elementFromPoint(p.left+12,p.top+p.height/2);
            return p.top>=r.top-1&&p.bottom<=r.bottom+1&&h&&b.contains(h);
          });
          const view=box(document.querySelector('.fl-vault-viewport'));
          return {railHeight:el.clientHeight,railScroll:el.scrollHeight-el.clientHeight,hits,
            listHeight:panel.clientHeight,listScroll:panel.scrollHeight-panel.clientHeight,
            view:[view.left,view.top,view.width,view.height],bodyScroll:document.documentElement.scrollHeight-innerHeight};
        }""")
        metrics.append(dict(section=name,width=width,height=height,**data))
        assert data['hits'] and data['railScroll']<=1 and data['bodyScroll']<=1, metrics[-1]
        assert data['listHeight']>=27 and data['listScroll']>0, metrics[-1]
        return data['view']
    await open_vault()
    warn=page.locator('.fl-toast').filter(has_text='未能连接 Windows 文件拖入')
    if await warn.count(): await warn.get_by_label('关闭通知').click()
    await choose('资产状态')
    await rail.get_by_role('button', name='离线资产 0', exact=True).click()
    await page.wait_for_function("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query.status==='offline')")
    await rail.get_by_role('button', name='全部资产 4',exact=True).click()
    ok('资产状态入口包含原有状态筛选；全部资产始终一键返回')
    for w,h in [(1440,900),(1080,720),(840,600)]:
        await page.set_viewport_size({'width':w,'height':h})
        before=None
        for name in names:
            await choose(name)
            await expect(rail.locator('.fl-vault-nav-section[data-open=true] .fl-vault-nav-list')).to_be_visible()
            view=await assert_rects(name,w,h)
            if before is not None: assert view==before,(w,h,before,view)
            before=view
        await choose('分组')
        scroll=rail.locator('.fl-vault-nav-section[data-open=true] .fl-vault-nav-list')
        await scroll.hover();await page.mouse.wheel(0,12000)
        await expect(rail.get_by_role('button',name='设计分组 79 1',exact=True)).to_be_in_viewport()
        assert await rail.evaluate('el=>el.scrollTop')==0
        await page.screenshot(path=out/f'archive-sidebar-{w}.png')
        ok(f'{w}×{h}：各80项的五个分区均独立滚动，五个标题和全部资产可点；中心几何不变')
    await rail.get_by_role('button',name='设计分组 79 1',exact=True).click()
    await page.wait_for_function("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query.category==='设计分组 79')")
    await choose('标签')
    search=rail.get_by_role('searchbox',name='筛选侧栏标签')
    await search.fill('标签 79')
    await expect(rail.get_by_role('button',name='按群组 标签组 79 筛选',exact=True)).to_be_visible()
    await rail.get_by_role('button',name='按群组 标签组 79 筛选',exact=True).click()
    await page.wait_for_function("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query.tags?.includes('标签 79')&&p.query.category==='设计分组 79')")
    await search.fill('')
    await choose('分组')
    await expect(rail.get_by_role('button',name='设计分组 79 1',exact=True)).to_have_attribute('aria-pressed','true')
    await expect(rail.get_by_role('button',name='设计分组 79 1',exact=True)).to_be_in_viewport()
    ok('选中分组后跨区筛选标签，不丢选中项；返回时恢复分组内滚动位置')
    await group('分组').press('Space')
    await expect(group('分组')).to_have_attribute('aria-expanded','false')
    await page.reload(wait_until='domcontentloaded');await open_vault()
    assert await rail.locator('.fl-vault-nav-toggle[aria-expanded=true]').count()==0
    await group('智能文件夹').press('Enter')
    await expect(rail.get_by_label('编辑智能文件夹 智能 0',exact=True)).to_be_visible()
    await page.reload(wait_until='domcontentloaded');await open_vault()
    await expect(group('智能文件夹')).to_have_attribute('aria-expanded','true')
    ok('键盘可展开/全部收起，重开应用恢复所选分区或全部折叠')
    dt=await page.evaluate_handle("""()=>{const dt=new DataTransfer();dt.setData('application/x-filelane-asset-ids',JSON.stringify(['managed']));return dt}""")
    await group('虚拟文件夹').dispatch_event('dragenter',{'dataTransfer':dt})
    await expect(group('虚拟文件夹')).to_have_attribute('aria-expanded','true')
    target=rail.locator('[data-drop-folder="f1"]')
    await target.dispatch_event('dragover',{'dataTransfer':dt})
    await target.dispatch_event('drop',{'dataTransfer':dt})
    await page.wait_for_function("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:batch-mutate'&&p.ids?.includes('managed')&&p.addFolderIds?.includes('f1'))")
    await rail.get_by_label('折叠 文件夹 0',exact=True).click()
    await expect(target).to_have_count(0)
    await rail.get_by_label('展开 文件夹 0',exact=True).click()
    await expect(target).to_be_visible()
    await rail.get_by_label('新建虚拟文件夹').click()
    await expect(rail.get_by_label('新文件夹名称')).to_be_visible()
    ok('拖到已折叠文件夹区自动展开，落到嵌套行仍使用同一归类操作；新建与目录树折叠保留')
    await page.evaluate("sessionStorage.setItem('rows','2')")
    await page.reload(wait_until='domcontentloaded');await open_vault()
    await choose('来源 / 索引目录')
    await rail.get_by_role('button',name='移除索引目录 来源 1',exact=True).click()
    dlg=page.get_by_role('dialog',name='移除索引目录')
    await expect(dlg).to_contain_text('D:/fixture/1');await dlg.press('Escape')
    await expect(rail.get_by_role('button',name='移除索引目录 来源 1',exact=True)).to_be_focused()
    assert await rail.locator('.fl-vault-nav-list').evaluate('e=>e.scrollHeight===e.clientHeight')
    ok('普通小库不强行占满留白；来源行移除确认/取消及焦点归还正常')
    (out/'results.json').write_text(json.dumps({'passed':checks,'metrics':metrics,'scope':'Chrome, real workspace; synthetic native IPC'},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__': asyncio.run(fixture['main'](bridge,verify,'filelane-sidebar-'))
