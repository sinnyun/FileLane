"""Run: python -B scripts/test-asset-indexed-source-browser.py
Actual headless Chrome and a synthetic native bridge; verifies the actual asset workspace's
add/unsubscribe confirmation, scope, error, busy and reload behavior without real data.
Native persistence and no-source-file-change checks are covered by Rust tests separately.
"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect

fixture = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))
BRIDGE = fixture['BRIDGE'] + r"""
const oldSourceBridge=BridgeService.prototype.invoke;
const managed={id:'default',mode:'managed',kind:'default',rootPath:'D:/fixture/vault',name:'托管区',count:1};
const lingering={id:'offline',mode:'indexed',kind:'watch_folder',rootPath:'Z:/离线盘/历史素材',name:'离线素材',count:1};
if(!sessionStorage.getItem('index-fixture'))sessionStorage.setItem('index-fixture',JSON.stringify([lingering]));
const registered=()=>JSON.parse(sessionStorage.getItem('index-fixture')||'[]');
const saveSources=s=>sessionStorage.setItem('index-fixture',JSON.stringify(s));
const sourceEntry=s=>({id:s.id+'-entry',sourceId:s.id,sourcePath:s.rootPath+'/fixture.png',
 title:s.name+'文件',kind:'asset',storageMode:'indexed',category:'图片',tags:[],
 diskIdentity:{status:s.id==='offline'?'offline':'online'},fileMeta:{ext:'png',thumbState:'none'},updatedAt:'1',createdAt:'1'});
const managedEntry={id:'managed',sourceId:'default',title:'托管文件',kind:'asset',storageMode:'managed',category:'图片',tags:[],sourcePath:'D:/fixture/vault/sample.jpg',diskIdentity:{status:'online'},fileMeta:{ext:'jpg'},updatedAt:'1',createdAt:'1'};
const entriesFor=q=>[managedEntry,...registered().map(sourceEntry)].filter(e=>!q?.sourceId||q.sourceId===e.sourceId);
const layout=e=>({id:e.id,kind:e.kind,thumbState:'none',aspectRatio:1.2,isDir:false,ext:e.fileMeta.ext,storageMode:e.storageMode,status:e.diskIdentity.status,rev:e.updatedAt});
window.__source={calls:[],mode:'ok',gate:null};
BridgeService.prototype.invoke=async function(cmd,p) {
 const s=window.__source;
 s.calls.push([cmd,p]);
 switch(cmd) {
 case 'asset-vault:ai-get-config':return {endpoint:'http://127.0.0.1:1234/v1'};
 case 'asset-vault:ai-status':return {vaultId:'v',running:false,processed:0,total:0};
 case 'host:pick-directory':return {path:'D:/fixture/新增目录'};
 case 'asset-vault:get-facets':
   return {vaultId:'v',vaultName:'测试资产库',vaultDir:'D:/fixture/vault',totalCount:entriesFor().length,totalBytes:12,sources:[managed,...registered()],virtualFolders:[],smartFolders:[],collections:[],categories:[],tags:[],exts:[{key:'png',count:1}],kinds:[],statuses:[{key:'offline',count:1}],storageModes:[]};
 case 'asset-vault:add-source': {
   const added={id:'added',mode:p.mode,kind:p.kind,rootPath:p.path,name:'新增目录',count:1};
   saveSources([...registered(),added]);return {source:added,taskId:'add'};
 }
 case 'asset-vault:query-layout': {
   const arr=entriesFor(p.query);return {vaultId:'v',elapsedMs:1,totalCount:arr.length,items:arr.map(layout)};
 }
 case 'asset-vault:fetch-window':return {vaultId:'v',entries:entriesFor().filter(e=>p.ids.includes(e.id))};
 case 'asset-vault:remove-source':
   if(p.vaultId!=='v'||p.removeEntries!==true)throw Error('请求未限定正确资产库及移除索引模式');
   if(s.mode==='error')throw Error('模拟索引数据库忙，请重试');
   if(s.mode==='no-result')return {removed:false,removedEntries:0};
   if(s.mode==='wait')await new Promise(r=>{s.gate=r;});
   if(!registered().some(x=>x.id===p.sourceId))return {removed:false,removedEntries:0};
   saveSources(registered().filter(x=>x.id!==p.sourceId));return {removed:true,removedEntries:1};
 }
 return oldSourceBridge.call(this,cmd,p);
};
"""
async def verify(page, out):
    passed=[]
    def ok(name): passed.append(name);print('PASS',name,flush=True)
    async def calls(cmd):return await page.evaluate("x=>window.__source.calls.filter(([c])=>c===x).map(x=>x[1])",cmd)
    async def open_vault():
        await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
        await expect(page.get_by_role('button',name='移除索引目录 离线素材',exact=True)).to_be_visible(timeout=20000)
    await open_vault()
    await expect(page.get_by_role('button',name='移除索引目录 托管区',exact=True)).to_have_count(0)
    await page.get_by_role('button',name='分组',exact=True).click()
    await page.get_by_role('button',name='添加索引目录',exact=True).click()
    await expect(page.get_by_role('button',name='来源 / 索引目录',exact=True)).to_have_attribute('aria-expanded','true')
    remove=page.get_by_role('button',name='移除索引目录 新增目录',exact=True)
    await expect(remove).to_be_visible()
    assert (await calls('asset-vault:add-source'))[-1]['path']=='D:/fixture/新增目录'
    await expect(page.get_by_text('来源 / 索引目录',exact=True)).to_be_visible()
    ok('通过真实添加索引入口注册后，可见独立移除动作；托管来源不显示')
    for w in (1440,1080):
        await page.set_viewport_size({'width':w,'height':900})
        await expect(remove).to_be_visible()
        assert await remove.evaluate("""el=>{const r=el.getBoundingClientRect();const n=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return n===el||el.contains(n)}""")
    await page.screenshot(path=out/'source-remove-entry.png')
    await page.get_by_role('button',name='新增目录 1',exact=True).click()
    await page.get_by_role('group',name='快捷媒体类型').get_by_role('button',name='图片',exact=True).click()
    await page.wait_for_function("""()=>window.__source.calls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query.sourceId==='added'&&p.query.mediaCategory==='image')""")
    await remove.click()
    dialog=page.get_by_role('dialog',name='移除索引目录',exact=True)
    await expect(dialog).to_contain_text('D:/fixture/新增目录')
    await expect(dialog).to_contain_text('原始文件及文件夹不会被移动或删除')
    await expect(dialog).to_contain_text('本库附加的整理信息不会自动恢复')
    await expect(dialog.get_by_role('button',name='取消',exact=True)).to_be_focused()
    await page.screenshot(path=out/'source-remove-confirm.png')
    await dialog.press('Escape')
    await expect(dialog).to_have_count(0)
    assert not await calls('asset-vault:remove-source')
    await expect(remove).to_be_focused()
    ok('移除前展示完整目标、数据损失和本地原文件保护；Esc 取消、焦点还原且无IPC')
    await page.evaluate("window.__source.mode='error'")
    await remove.click()
    confirm=dialog.get_by_role('button',name='仅移除索引',exact=True)
    await confirm.click()
    await expect(dialog.get_by_role('alert')).to_contain_text('模拟索引数据库忙')
    await expect(confirm).to_be_enabled()
    await page.evaluate("window.__source.mode='no-result'")
    await confirm.click()
    await expect(dialog.get_by_role('alert')).to_contain_text('索引目录未移除')
    await expect(confirm).to_be_enabled()
    await page.evaluate("window.__source.mode='wait'")
    await confirm.click()
    await expect(confirm).to_be_disabled()
    await expect(dialog.get_by_role('button',name='取消')).to_be_disabled()
    await dialog.press('Escape')
    await expect(dialog).to_be_visible()
    await page.evaluate("window.__source.gate()")
    await expect(dialog).to_have_count(0)
    await expect(remove).to_have_count(0)
    writes=await calls('asset-vault:remove-source')
    assert writes==[{'vaultId':'v','sourceId':'added','removeEntries':True}]*3,writes
    ok('错误或 removed=false 不误报；处理中防双重提交；成功时传递精确当前库和仅移除索引')
    await page.wait_for_function("""()=>window.__source.calls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query.sourceId===null&&p.query.mediaCategory==='image')""")
    await expect(page.get_by_role('group',name='快捷媒体类型').get_by_role('button',name='图片',exact=True)).to_have_attribute('aria-pressed','true')
    await expect(page.get_by_text('托管文件',exact=True)).to_be_visible()
    ok('删除正在查看的来源后返回其余结果，同时保留图片筛选，原托管文件仍显示')
    await page.reload(wait_until='domcontentloaded');await open_vault()
    await expect(remove).to_have_count(0)
    await expect(page.get_by_text('托管文件',exact=True)).to_be_visible()
    offline=page.get_by_role('button',name='移除索引目录 离线素材',exact=True)
    await offline.click();await expect(dialog).to_contain_text('Z:/离线盘/历史素材')
    await confirm.click();await expect(dialog).to_have_count(0)
    await expect(offline).to_have_count(0)
    assert (await calls('asset-vault:remove-source'))[-1]=={'vaultId':'v','sourceId':'offline','removeEntries':True}
    ok('重新打开资产库已删除来源不出现；离线目录可直接解除索引')
    for cmd in ['fs:delete-entries','fs:move-entry','fs:rename-entry','asset-vault:delete-files','asset-vault:batch-mutate']:
        assert not await calls(cmd),cmd
    ok('测试桥所有路径均未请求磁盘删除、移动、重命名或文件级危险操作')
    (out/'results.json').write_text(json.dumps({'passed':passed,'scope':'real Chromium + synthetic persistent bridge; native checks separate'},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__':asyncio.run(fixture['main'](BRIDGE,verify,'filelane-indexed-source-'))
