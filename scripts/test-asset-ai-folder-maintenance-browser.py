"""Exercise actual asset workspace, shared FloatingPanel and scoped AI maintenance.
Run: python -B scripts/test-asset-ai-folder-maintenance-browser.py
Headless Chrome with synthetic IPC only: no real asset database, files or model services.
"""
import asyncio, runpy
from pathlib import Path
from playwright.async_api import expect

harness = runpy.run_path(str(Path(__file__).with_name('test-asset-ai-assistant-browser.py')))
run_browser = harness['run_browser']
BRIDGE = harness['BRIDGE'] + r"""
const prevFolderMaintenance = BridgeService.prototype.invoke;
const fm = window.__folderMaintenance = {
  calls:[], stale:false,
  counts:{matched:8,affected:5,suggestions:3,automatic:4,folderLinks:2,outsideFolders:2},
  previewToken:null, version:0,
};
demo.cfg={...demo.cfg,fullVisionModel:'fixture-vision'};
BridgeService.prototype.invoke=async function(cmd,p){
  if(cmd==='asset-vault:get-facets'){
    const result=await prevFolderMaintenance.call(this,cmd,p);
    return {...result, sources:[
      {id:'sourceA',name:'设计参考',rootPath:'F:/素材/设计参考',mode:'indexed',kind:'watch_folder',count:8},
      {id:'sourceB',name:'公共素材',rootPath:'D:/共享/公共素材',mode:'indexed',kind:'watch_folder',count:3},
      {id:'managed',name:'内部托管',rootPath:'D:/私有库',mode:'managed',kind:'managed',count:1}],
      virtualFolders:[...folders.map(f=>({...f,count:f.id==='parent'?6:3})),
        {id:'other',name:'会场',parentId:null,order:1,count:1},
      ],
    };
  }
  if(cmd!=='asset-vault:ai-folders') return prevFolderMaintenance.call(this,cmd,p);
  fm.calls.push(p);
  if(!p.folderIds.length&&!p.sourceIds.length) throw Error('测试：不得发送空选择');
  if(p.action==='preview') {
    fm.previewToken='test-preview-'+ ++fm.version;
    return {...fm.counts,token:fm.previewToken};
  }
  if(p.token!==fm.previewToken||fm.stale) {
    fm.stale=false;
    throw Error('预览已失效');
  }
  if(p.action==='rebuild') {
    Object.assign(demo.status,{running:true,paused:false,resumable:false,mode:'both',runId:'selected-folders',total:8,processed:0});
  } else {
    demo.status.counts.unindexed=8;
  }
  return {...fm.counts,token:fm.previewToken};
};
"""

async def verify(page,out):
    done=[]
    def ok(s): done.append(s); print('PASS',s,flush=True)
    async def calls(): return await page.evaluate('window.__folderMaintenance.calls')
    await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
    await page.get_by_role('button',name='AI 助手',exact=True).click()
    ui=page.get_by_role('dialog',name='AI 资产助手',exact=True)
    tab=ui.get_by_role('tab',name='索引维护')
    await tab.click()
    btn=lambda name: ui.get_by_role('button',name=name,exact=True)
    check=lambda name: ui.get_by_role('checkbox',name=name,exact=True)
    parent=check('虚拟文件夹：活动项目')
    child=check('虚拟文件夹：活动项目 / 会场')
    other=check('虚拟文件夹：会场')
    source=check('索引目录：设计参考（F:/素材/设计参考）')
    source_b=check('索引目录：公共素材（D:/共享/公共素材）')
    preview=btn('预览影响范围')
    rollback=check('同时撤销 AI 自动整理的标签、分组及文件夹关联')
    subfolders=check('包含虚拟子文件夹（索引目录包含全部已索引素材）')
    await expect(preview).to_be_disabled()
    await expect(ui.get_by_text('内部托管')).to_have_count(0)
    assert not await calls()
    await expect(subfolders).to_be_checked()
    await expect(rollback).not_to_be_checked()
    await parent.check()
    await expect(ui.get_by_text('包含于已选上级')).to_be_visible()
    await child.check()
    await source.check()
    await expect(other).not_to_be_checked()
    await expect(source_b).not_to_be_checked()
    await ui.screenshot(path=out/'01-selection.png')
    await preview.click()
    await expect(ui.get_by_role('heading',name='预览影响范围')).to_be_visible()
    assert (await calls())[-1]=={'vaultId':'v','action':'preview','folderIds':['child','parent'],'sourceIds':['sourceA'],'includeSubfolders':True,'removeAutomatic':False}
    await expect(ui.get_by_text('匹配素材（去重）')).to_be_visible()
    await expect(ui.get_by_text('2 项素材同时属于其他虚拟文件夹。',exact=False)).to_be_visible()
    await expect(ui.get_by_text('将撤销 AI 自动整理关系')).to_have_count(0)
    await ui.screenshot(path=out/'02-preview.png')
    ok('实际工具栏进入；虚拟目录层级、索引目录、默认选项及去重范围确认')
    page.once('dialog',lambda d:d.dismiss())
    await btn('仅清除').click()
    assert len(await calls())==1
    await expect(btn('清除并重新生成')).to_be_enabled()
    await rollback.check()
    await expect(btn('仅清除')).to_have_count(0)
    await subfolders.uncheck()
    await preview.click()
    await expect(ui.get_by_text('将撤销 AI 自动整理关系')).to_be_visible()
    assert (await calls())[-1]['removeAutomatic'] and not (await calls())[-1]['includeSubfolders']
    ok('取消不会清除，选项改变必须重新预览；自动整理撤销明示关系数量')
    await page.evaluate('window.__folderMaintenance.stale=true')
    page.once('dialog',lambda d:d.accept())
    await btn('仅清除').click()
    await expect(ui.get_by_role('alert')).to_contain_text('请重新预览')
    await expect(btn('清除并重新生成')).to_have_count(0)
    await preview.click()
    await expect(btn('仅清除')).to_be_enabled()
    page.once('dialog',lambda d:d.accept())
    await btn('仅清除').click()
    await expect(ui.get_by_text('已清除所选范围的 AI 数据（5 项受影响）。')).to_be_visible()
    assert (await calls())[-1]=={'vaultId':'v','action':'clear','folderIds':['child','parent'],'sourceIds':['sourceA'],'includeSubfolders':False,'removeAutomatic':True,'token':'test-preview-3'}
    ok('服务端过期提示要求重预览；经二次确认仅清除原选择')
    await ui.get_by_label('搜索维护文件夹').fill('公共素材')
    await expect(parent).to_have_count(0)
    await source_b.check()
    await expect(ui.get_by_text('已选 4 个位置')).to_be_visible()
    await ui.get_by_label('搜索维护文件夹').fill('')
    await expect(parent).to_be_checked()
    await rollback.uncheck()
    await preview.click()
    await expect(btn('清除并重新生成')).to_be_enabled()
    await page.set_viewport_size({'width':380,'height':680})
    await expect(ui).to_be_visible()
    assert await ui.locator('.archive-ai-tabs').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    assert await ui.locator('.ai-assist-body').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    assert await ui.locator('.ai-folder-picker').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    await btn('清除并重新生成').scroll_into_view_if_needed()
    await ui.screenshot(path=out/'03-narrow-preview.png')
    ok('筛选不丢已选项；380px 窄窗口标签、表单及滚动区无横向溢出')
    page.once('dialog',lambda d:d.accept())
    await btn('清除并重新生成').click()
    await expect(ui.get_by_text('已按所选范围提交重新生成任务。',exact=False)).to_be_visible()
    last=(await calls())[-1]
    assert last=={'vaultId':'v','action':'rebuild','folderIds':['child','parent'],'sourceIds':['sourceA','sourceB'],'includeSubfolders':False,'removeAutomatic':False,'token':'test-preview-4'}
    await ui.get_by_role('tab',name='概览').click()
    await expect(ui.get_by_text('正在处理素材')).to_be_visible()
    await tab.click()
    await expect(preview).to_be_disabled()
    await parent.check()
    await preview.click()
    await expect(ui.get_by_text('请先在「概览」结束正在运行或暂停的 AI 索引任务。')).to_be_visible()
    await expect(btn('仅清除')).to_be_disabled()
    await expect(btn('清除并重新生成')).to_be_disabled()
    ok('重新生成只提交明确的文件夹及来源；概览显示真实任务状态；运行中预览可用而执行禁用')
    await btn('关闭 AI 资产助手').click()
    await expect(ui).to_have_count(0)
    await page.get_by_role('button',name='AI 助手',exact=True).click()
    await tab.click()
    await expect(preview).to_be_disabled()
    ok('关闭重开清空旧范围及确认令牌，不误操作')

if __name__=='__main__': asyncio.run(run_browser(BRIDGE,verify,'filelane-ai-folder-maintenance-'))
