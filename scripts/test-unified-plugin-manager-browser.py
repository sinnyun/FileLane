"""Unified settings page in real headless FileLane; all writes are mock IPC.
Run: python -B scripts/test-unified-plugin-manager-browser.py
"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect

run_browser = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))['main']

BRIDGE = r"""
const fallback = BridgeService.prototype.invokeMock;
const record = (id,name,enabled,caps,error=null) => ({
 manifest:{schemaVersion:1,id,name,version:'1.0.0',worker:{entry:'fixture.exe',protocolVersion:2},capabilities:caps}, enabled, active:enabled&&!error, error,
});
const backendIds=['fs_indexer','thumb_generator','extension_host','review_pdf'];
const fixture=window.__pluginFixture={
 calls:[], backend:Object.fromEntries(backendIds.map(id=>[id,{enabled:true,active:true}])),
 records:[
 record('feature-extension-host','功能扩展宿主',true,[{kind:'tool',label:'校验工具',extensions:['txt']}]),
 record('pkg.thumb','图像缩略图扩展',true,[{kind:'thumbnail',extensions:['demo']},{kind:'preview',extensions:['demo']}]),
 record('pkg.text','Text Lens',false,[{kind:'inspector',extensions:['txt']},{kind:'background',id:'watch',label:'持续检查'}]),
 record('pkg.fail','故障检查器',true,[{kind:'inspector',extensions:['txt']}],'模拟启动异常'),
 ],
 readOnly:false,
};
const catalogEntry=(id,name,version='1.0.0')=>({id,name,version,platform:'windows-x86_64',sha256:'a'.repeat(64),tag:'fixture-'+version,asset:'fixture.zip',sizeBytes:1024});
BridgeService.prototype.isTauri=()=>true;
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.invoke=async function(cmd,p){
 fixture.calls.push([cmd,p]);
 switch(cmd){
 case 'host:read-plugins-config': {
   const local=await fallback.call(this,cmd,p);
   return {...local,backend:Object.fromEntries(Object.entries(fixture.backend).map(([id,v])=>[id,{enabled:v.enabled}]))};
 }
 case 'host:get-info': {
   const local=await fallback.call(this,cmd,p);
   return {...local,registeredBackendPlugins:backendIds,enabledBackendPlugins:backendIds.filter(id=>fixture.backend[id].active)};
 }
 case 'host:set-backend-plugin':
   fixture.backend[p.pluginId]={enabled:p.enabled,active:p.enabled};
   return {pluginId:p.pluginId,enabled:p.enabled,active:p.enabled};
 case 'extension-host:list':
   if(!fixture.backend.extension_host.active) throw Error('原生扩展宿主未启用');
   return {extensions:fixture.records,indexReadOnly:fixture.readOnly,indexNotice:fixture.readOnly?'安装清单损坏，原始证据已保留':null};
 case 'extension-host:catalog':
   if(!fixture.backend.extension_host.active) throw Error('原生扩展宿主未启用');
   return {repositoryUrl:'https://github.com/sinnyun/FileLane-Extensions',checkedAt:Date.now(),stale:false,
      extensions:[catalogEntry('pkg.thumb','图像缩略图扩展'),catalogEntry('pkg.text','Text Lens','1.1.0'),catalogEntry('pkg.new','待安装扩展')]};
 case 'extension-host:install-remote': {
   if(fixture.readOnly) throw Error('只读');
   const value=record(p.id,'待安装扩展',false,[{kind:'preview',extensions:['abc']}]); fixture.records.push(value); return value;
 }
 case 'extension-host:set-enabled': {
   if(fixture.readOnly) throw Error('只读');
   const i=fixture.records.findIndex(r=>r.manifest.id===p.id);
   return fixture.records[i]={...fixture.records[i],enabled:p.enabled,active:p.enabled,error:null};
 }
 case 'extension-host:uninstall':
   if(fixture.readOnly) throw Error('只读');
   fixture.records=fixture.records.filter(r=>r.manifest.id!==p.id);
   return {removed:true};
 case 'public-archive:pick-file':return {path:null,cancelled:true};
 case 'extension-host:background-list':return {jobs:[]};
 }
 return fallback.call(this,cmd,p);
};
"""

async def verify(page,out):
    checks=[]
    def ok(s): checks.append(s); print('PASS',s,flush=True)
    async def calls(name):
        return await page.evaluate('name=>window.__pluginFixture.calls.filter(call=>call[0]===name).map(call=>call[1])',name)
    async def no_writes():
        for command in ('host:write-plugins-config','host:set-backend-plugin','extension-host:install-remote','extension-host:set-enabled','extension-host:uninstall'):
            assert not await calls(command),command
    await page.get_by_role('button',name='设置',exact=True).click()
    dialog=page.get_by_role('dialog',name='设置')
    tabs=dialog.get_by_role('tablist',name='设置分页')
    await expect(tabs.get_by_role('tab',name='插件管理',exact=True)).to_have_count(1)
    await expect(tabs.get_by_role('tab',name='功能扩展',exact=True)).to_have_count(0)
    await tabs.get_by_role('tab',name='插件管理',exact=True).click()
    manager=dialog.locator('[data-section-id=plugins]')
    await expect(manager).to_be_visible()
    await expect(dialog.locator('[data-section-id=feature-extension-host]')).to_have_count(0)
    source=manager.get_by_role('group',name='插件来源')
    search=manager.get_by_role('searchbox',name='搜索名称、ID、功能或格式')
    category=manager.get_by_role('combobox',name='功能分类')
    status=manager.get_by_role('combobox',name='状态筛选')
    row=lambda key: manager.locator('[data-plugin-key="'+key+'"]')
    clear=lambda: manager.get_by_role('button',name='清除筛选')
    await expect(row('frontend:feature-extension-host')).to_be_visible()
    await expect(row('backend:extension_host')).to_be_visible()
    await expect(row('package:feature-extension-host')).to_be_visible()
    await no_writes()
    await manager.locator('.fl-plugin-manager').evaluate('(e)=>e.closest(".fl-settings-content").scrollTop=0')
    await dialog.screenshot(path=out/'01-unified-all.png')
    ok('唯一的设置插件管理入口，三种实现并存且读取不写入')

    await search.fill('功能扩展宿主')
    await expect(row('frontend:feature-extension-host')).to_be_visible()
    await expect(row('package:feature-extension-host')).to_be_visible()
    await expect(row('frontend:feature-auto-layout')).to_have_count(0)
    await expect(manager.get_by_role('searchbox')).to_have_count(1)
    await dialog.screenshot(path=out/'02-same-name-search.png')
    await clear().click()
    await category.select_option('thumbnail')
    await expect(row('backend:thumb_generator')).to_be_visible()
    await expect(row('package:pkg.thumb')).to_be_visible()
    await expect(row('package:pkg.text')).to_have_count(0)
    await status.select_option('disabled')
    await expect(row('package:pkg.thumb')).to_have_count(0)
    await clear().click()
    ok('共用搜索与交叉分类/状态筛选，跨来源同名同ID不合并')

    await source.get_by_role('button',name='已安装扩展',exact=True).click()
    await expect(row('frontend:feature-extension-host')).to_have_count(0)
    await expect(row('package:pkg.text')).to_be_visible()
    await expect(row('package:pkg.text').get_by_text('在工作区任务面板管理后台规则、执行和报告。')).to_be_visible()
    await expect(row('package:pkg.text').locator('.fl-extension-background')).to_have_count(0)
    await status.select_option('error')
    await expect(row('package:pkg.fail')).to_be_visible()
    await expect(row('package:pkg.text')).to_have_count(0)
    await clear().click()
    await dialog.screenshot(path=out/'03-installed.png')
    await row('package:pkg.text').get_by_role('button',name='启用 Text Lens').click()
    await expect(manager.get_by_role('group',name='确认扩展操作')).to_contain_text('当前用户权限')
    await manager.get_by_role('button',name='取消',exact=True).click()
    assert not await calls('extension-host:set-enabled')
    await row('package:pkg.text').get_by_role('button',name='启用 Text Lens').click()
    await manager.get_by_role('button',name='确认启用').click()
    await expect(row('package:pkg.text').get_by_text('已启用',exact=True)).to_be_visible()
    assert (await calls('extension-host:set-enabled'))[-1]=={'id':'pkg.text','enabled':True}
    ok('已安装列表保留安全确认、启用、异常状态与后台工作入口')

    await source.get_by_role('button',name='扩展仓库',exact=True).click()
    await expect(manager.get_by_role('region',name='GitHub 扩展目录')).to_be_visible()
    await category.select_option('unknown')
    await expect(row('package:pkg.new')).to_be_visible()
    await expect(row('package:pkg.text')).to_be_visible()
    await expect(row('package:pkg.thumb')).to_have_count(0)
    await clear().click()
    await status.select_option('available')
    await expect(row('package:pkg.new')).to_be_visible()
    await expect(row('package:pkg.thumb')).to_have_count(0)
    await clear().click()
    await dialog.screenshot(path=out/'04-repository.png')
    await row('package:pkg.new').get_by_role('button',name='安装 待安装扩展').click()
    await manager.get_by_role('button',name='确认安装').click()
    await expect(source.get_by_role('button',name='已安装扩展',exact=True)).to_have_attribute('aria-pressed','true')
    await expect(row('package:pkg.new').get_by_text('已禁用',exact=True)).to_be_visible()
    assert (await calls('extension-host:install-remote'))[-1]=={'id':'pkg.new','version':'1.0.0','sha256':'a'*64}
    ok('可用与可更新仓库状态可筛选；未知能力不伪装分类；安装后切回独立包且默认禁用')

    await source.get_by_role('button',name='内置',exact=True).click()
    backend=row('backend:extension_host').get_by_role('checkbox')
    await backend.uncheck()
    await expect(backend).not_to_be_checked()
    await source.get_by_role('button',name='已安装扩展',exact=True).click()
    await expect(manager.get_by_role('button',name='启用原生扩展宿主')).to_be_visible()
    await expect(manager.get_by_role('button',name='安装 / 更新 ZIP')).to_be_disabled()
    await manager.locator('.fl-plugin-manager').evaluate('(e)=>e.closest(".fl-settings-content").scrollTop=0')
    await dialog.screenshot(path=out/'05-backend-recovery.png')
    await manager.get_by_role('button',name='启用原生扩展宿主').click()
    await expect(row('package:pkg.new')).to_be_visible()
    await expect(manager.get_by_role('button',name='安装 / 更新 ZIP')).to_be_enabled()
    await source.get_by_role('button',name='内置',exact=True).click()
    await row('frontend:feature-extension-host').get_by_role('checkbox').uncheck()
    await source.get_by_role('button',name='已安装扩展',exact=True).click()
    await expect(manager.get_by_role('button',name='启用扩展界面')).to_be_visible()
    await manager.locator('.fl-plugin-manager').evaluate('(e)=>e.closest(".fl-settings-content").scrollTop=0')
    await dialog.screenshot(path=out/'06-frontend-recovery.png')
    await manager.get_by_role('button',name='启用扩展界面').click()
    await expect(row('package:pkg.new')).to_be_visible()
    ok('关闭前端或后端宿主后管理入口常驻，同一恢复按钮实际恢复扩展列表')

    await page.evaluate('window.__pluginFixture.readOnly=true')
    await manager.get_by_role('button',name='刷新列表').click()
    await expect(manager.get_by_text('安装清单损坏，原始证据已保留')).to_be_visible()
    await expect(manager.get_by_role('button',name='安装 / 更新 ZIP')).to_be_disabled()
    await expect(row('package:pkg.new').get_by_role('button',name='卸载 待安装扩展')).to_be_disabled()
    await page.evaluate('window.__pluginFixture.readOnly=false')
    await manager.get_by_role('button',name='刷新列表').click()
    await expect(manager.get_by_role('button',name='安装 / 更新 ZIP')).to_be_enabled()
    await row('package:pkg.new').get_by_role('button',name='卸载 待安装扩展').click()
    await manager.get_by_role('button',name='确认卸载').click()
    await expect(row('package:pkg.new')).to_have_count(0)
    assert (await calls('extension-host:uninstall'))[-1]=={'id':'pkg.new'}
    ok('损坏清单锁定写入、刷新恢复后才允许卸载')

    await dialog.get_by_role('searchbox',name='搜索设置').fill('功能扩展')
    await expect(dialog.locator('[data-section-id=plugins]')).to_be_visible()
    await expect(dialog.locator('[data-section-id=feature-extension-host]')).to_have_count(0)
    ok('旧功能扩展关键词可直达统一入口')
    (out/'results.json').write_text(json.dumps({'scope':'real headless Chromium / simulated native IPC, no real installs','passed':checks},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__': asyncio.run(run_browser(BRIDGE,verify,'filelane-unified-plugin-manager-'))
