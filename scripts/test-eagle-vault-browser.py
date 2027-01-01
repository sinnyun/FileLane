"""Eagle vault UI regression. Run: python -B scripts/test-eagle-vault-browser.py
Actual Chrome on the built-in archive workspace, isolated Vite and simulated native IPC.
Does not open Eagle, invoke a native picker, or access the user's files.
"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect

run_browser = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))['main']

BRIDGE = r"""
const oldMock = BridgeService.prototype.invokeMock;
const folders = [
 {id:'child',name:'会场',parentId:'parent',order:0,count:0},
 {id:'parent',name:'活动项目',parentId:null,order:0,count:0},
];
let source = null;
const asset = {id:'a',kind:'asset',title:'活动海报',category:'图片',tags:['素材'],sourcePath:'D:/素材/海报.png',sourceUrl:'https://example.invalid/source',
 extensions:{eagle:{metadata:{comments:[{annotation:'舞台左侧留白'}]}}},note:'原始备注',rating:4,storageMode:'managed',diskIdentity:{status:'online'},fileMeta:{ext:'png',sizeBytes:6},createdAt:'2026-01-01',updatedAt:'1'};
window.__eagle={nextFile:null,nextDir:null,fail:false,calls:[],folders};
BridgeService.prototype.isTauri=()=>true;
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.invoke=async function(cmd,p){
 const m=window.__eagle;
 m.calls.push([cmd,p]);
 switch(cmd){
 case 'asset-vault:list':return {activeVaultId:'v',vaults:[{id:'v',name:'临时资产库',dir:'D:/demo',active:true,exists:true,entryCount:1}]};
 case 'asset-vault:get-facets':return {vaultId:'v',vaultName:'临时资产库',vaultDir:'D:/demo',totalCount:1,totalBytes:6,sources:source?[source]:[],virtualFolders:folders,smartFolders:[],collections:[],categories:[],tags:[{key:'素材',count:1}],exts:[],kinds:[],statuses:[],storageModes:[]};
 case 'asset-vault:query-layout':return {vaultId:'v',totalCount:1,elapsedMs:1,items:[{id:'a',kind:'asset',thumbState:'none',aspectRatio:1.33,isDir:false,ext:'png',storageMode:asset.storageMode,status:asset.diskIdentity.status,rev:asset.updatedAt}]};
 case 'asset-vault:fetch-window':return {vaultId:'v',entries:[asset]};
 case 'public-archive:load':return {store:{version:2,storageDir:'D:/demo',entries:[asset],updatedAt:'1'}};
 case 'public-archive:pick-file':return {path:m.nextFile,cancelled:!m.nextFile};
 case 'host:pick-directory':return {path:m.nextDir};
 case 'asset-vault:import-eagle-pack':return {sourceId:null,imported:1,existing:0,missing:0,folders:1};
 case 'asset-vault:index-eagle-library':
   source={id:'src-1',kind:'eagle_library',mode:'indexed',name:'活动资源',rootPath:p.path,count:1};
   return {sourceId:source.id,imported:1,existing:0,missing:0,folders:1};
 case 'asset-vault:relink-eagle-library':
   if(m.fail)throw Error('不是同一个 Eagle 资源库');
   source={...source,rootPath:p.path};asset.sourcePath=p.path+'/images/x.info/海报.png';asset.updatedAt='2';
   return {sourceId:source.id,imported:0,existing:1,missing:0,folders:1};
 }
 return oldMock.call(this,cmd,p);
};
"""

async def verify(page,out):
    done=[]
    def ok(name): done.append(name); print('PASS',name,flush=True)
    async def choose(label):
        await page.locator('summary[aria-label="Eagle 导入"]').click()
        await page.get_by_role('button',name=label+'…',exact=True).click()
    async def calls(name):
        return await page.evaluate("c=>window.__eagle.calls.filter(x=>x[0]===c).map(x=>x[1])",name)
    async def drop(paths):
        await page.evaluate("""async paths=>{
          const {dispatchFileDrop}=await import('/src/core/file-tools/externalDrop.ts');
          const el=document.querySelector('[data-drop-folder=child]');
          if(!dispatchFileDrop(paths,{kind:'archive',element:el},{x:0,y:0}))throw Error('drop not routed');
        }""",paths)
    pack='asset-vault:import-eagle-pack'
    index='asset-vault:index-eagle-library'
    relink='asset-vault:relink-eagle-library'
    nav=page.get_by_role('group',name='工作空间',exact=True)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    await page.get_by_role('button', name='虚拟文件夹', exact=True).click()
    folder=page.locator('[data-drop-folder="child"] button.fl-archive-link')
    await expect(folder).to_have_attribute('title','活动项目 / 会场')
    await folder.click()
    await choose('导入 Eagle 包')
    await expect(page.get_by_role('dialog')).to_have_count(0)
    assert not await calls(pack)
    ok('取消原生文件选择不会导入')
    await page.evaluate("window.__eagle.nextFile='D:/分享/会场.eaglepack'")
    await choose('导入 Eagle 包')
    modal=page.get_by_role('dialog',name='导入 Eagle 包')
    await expect(modal).to_contain_text('临时资产库 / 活动项目 / 会场')
    assert (await calls('public-archive:pick-file'))[-1]=={'kind':'eaglepack'}
    await modal.press('Escape')
    await expect(modal).to_have_count(0)
    assert not await calls(pack)
    ok('包确认框显示完整目标路径，Esc 取消不写入')
    await choose('导入 Eagle 包')
    await modal.screenshot(path=out/'pack.png')
    await modal.get_by_role('button',name='确认导入').click()
    await expect(modal).to_have_count(0)
    assert (await calls(pack))[-1]=={'path':'D:/分享/会场.eaglepack','folderId':'child','vaultId':'v'}
    ok('素材包路由到选定文件夹而非普通导入')
    await page.evaluate("window.__eagle.nextDir='F:/素材/活动.library'")
    await choose('索引 Eagle 资源库')
    modal=page.get_by_role('dialog',name='索引 Eagle 资源库')
    await expect(modal).to_contain_text('不复制或改写')
    await modal.get_by_role('button',name='建立索引').click()
    await page.get_by_role('button', name='来源 / 索引目录', exact=True).click()
    pick=page.get_by_role('button',name='重新定位 活动资源')
    await expect(pick).to_be_visible()
    assert (await calls(index))[-1]=={'path':'F:/素材/活动.library','folderId':'child','vaultId':'v'}
    ok('资源库只走索引入口，保留稳定的来源入口')
    await page.evaluate("window.__eagle.nextDir='G:/错误.library';window.__eagle.fail=true")
    await pick.click()
    modal=page.get_by_role('dialog',name='重新定位 Eagle 资源库')
    await expect(modal).to_contain_text('F:/素材/活动.library')
    await modal.get_by_role('button',name='确认新位置').click()
    await expect(modal.get_by_role('alert')).to_have_text('不是同一个 Eagle 资源库')
    await modal.get_by_role('button',name='取消').click()
    await expect(pick).to_have_attribute('title','重新定位 Eagle 资源库：F:/素材/活动.library')
    ok('选错库保留原位置并显示失败，不当成功')
    await page.evaluate("window.__eagle.nextDir='G:/归档/活动.library';window.__eagle.fail=false")
    await pick.click()
    await expect(modal).to_contain_text('G:/归档/活动.library')
    await modal.screenshot(path=out/'relink.png')
    await modal.get_by_role('button',name='确认新位置').click()
    await expect(pick).to_have_attribute('title','重新定位 Eagle 资源库：G:/归档/活动.library')
    assert (await calls(relink))[-1]=={'path':'G:/归档/活动.library','sourceId':'src-1','vaultId':'v'}
    ok('重新定位使用旧来源 ID 并更新来源位置')
    await page.locator('.fl-vault-viewport [data-entry-id=a]').click()
    await page.get_by_text('Eagle 批注（1）').click()
    await expect(page.get_by_text('舞台左侧留白')).to_be_visible()
    await expect(page.get_by_text('原始备注',exact=True)).to_be_visible()
    ok('选中 Eagle 资产展示已有备注与可展开的原始批注')
    await page.get_by_role('button', name='虚拟文件夹', exact=True).click()
    await drop(['D:/拖放.EAGLEPACK'])
    modal=page.get_by_role('dialog',name='导入 Eagle 包')
    await expect(modal).to_contain_text('会场')
    await modal.get_by_role('button',name='确认导入').click()
    await expect(modal).to_have_count(0)
    assert (await calls(pack))[-1]['folderId']=='child'
    await drop(['G:/拖放.LIBRARY'])
    modal=page.get_by_role('dialog',name='索引 Eagle 资源库')
    await expect(modal).to_be_visible()
    await modal.get_by_role('button',name='取消').click()
    ok('拖放包/库与工具栏共用相同目标确认')
    await drop(['D:/混合.eaglepack','D:/other.png'])
    await expect(page.get_by_role('dialog')).to_have_count(0)
    assert not await calls('asset-vault:import-managed') and not await calls('asset-vault:add-source')
    ok('混合拖入不会静默把 Eagle 库当普通目录收录')
    (out/'results.json').write_text(json.dumps({'scope':'Headless Chrome, simulated desktop IPC','passed':done},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__': asyncio.run(run_browser(BRIDGE,verify,'filelane-eagle-vault-'))
