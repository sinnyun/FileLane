"""Real FileLane settings in isolated headless Chrome, simulated IPC (no network or installs).
Run: python -B scripts/test-extension-catalog-browser.py
Reports results.json and a screenshot in a fresh temporary evidence directory.
"""
import asyncio
import json
import runpy
from pathlib import Path
from playwright.async_api import expect

run_browser = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))['main']
BRIDGE = r"""
const fallback = BridgeService.prototype.invokeMock;
const state = window.__repo = { calls: [], current: null, latest: '1.9.0', mode: 'online', extra: false, reject: false };
BridgeService.prototype.isTauri = () => true;
BridgeService.prototype.startEventBridge = async () => () => {};
const row=(id,name,version) => ({id,name,version,platform:'windows-x86_64',sha256:(version==='1.9.0'?'a':'b').repeat(64),
  tag:'fixture-v'+version,asset:'fixture.zip',sizeBytes:199435});
const record=(id,version,enabled)=>({manifest:{schemaVersion:1,id,name:'测试渲染器',version,worker:{entry:'worker.exe'},
  capabilities:[{kind:'preview',extensions:['demo']}]},enabled,active:enabled});
BridgeService.prototype.invoke = async function(cmd,p) {
 state.calls.push([cmd,p]);
 switch(cmd) {
 case 'extension-host:list': return { extensions: state.current ? [state.current] : [] };
 case 'extension-host:catalog':
   if(state.mode==='fail') throw Error('连接超时');
   return {repositoryUrl:'https://github.com/sinnyun/FileLane-Extensions',checkedAt:Date.now(), stale:state.mode==='stale',
     warning:state.mode==='stale'?'离线':null, extensions:[row('test.render','测试渲染器',state.latest),
       ...(state.extra?[row('test.new','新增功能','2.0.0')]:[])]};
 case 'extension-host:install-remote':
   await new Promise(r=>setTimeout(r,180));
   if(state.reject) throw Error('SHA-256 校验失败');
   state.current=record(p.id,p.version,false);return state.current;
 case 'extension-host:set-enabled':state.current=record(p.id,state.current.manifest.version,p.enabled);return state.current;
 case 'public-archive:pick-file':return {path:null,cancelled:true};
 }
 return fallback.call(this,cmd,p);
};
"""

async def verify(page, out):
    checks=[]
    def ok(title):
        checks.append(title)
        print('PASS',title,flush=True)
    async def calls(name):
        return await page.evaluate('name=>window.__repo.calls.filter(x=>x[0]===name).map(x=>x[1])',name)
    async def set_state(values):
        await page.evaluate('v=>Object.assign(window.__repo,v)',values)
    await page.get_by_role('button',name='设置',exact=True).click()
    d=page.get_by_role('dialog',name='设置')
    assert not await calls('extension-host:catalog')
    await d.get_by_role('tab',name='插件管理',exact=True).click()
    await d.get_by_role('button',name='扩展仓库',exact=True).click()
    repo=d.get_by_role('region',name='GitHub 扩展目录')
    await expect(repo.get_by_text('sinnyun/FileLane-Extensions')).to_be_visible()
    install=repo.get_by_role('button',name='安装 测试渲染器')
    await expect(install).to_be_enabled()
    assert await calls('extension-host:catalog')==[{'force':False}]
    assert not await calls('extension-host:install-remote')
    ok('统一插件管理页的扩展仓库入口；仅在进入管理时检查，不自动安装或运行')
    await install.click()
    await d.get_by_role('button',name='取消',exact=True).click()
    assert not await calls('extension-host:install-remote')
    await install.click()
    await d.get_by_role('button',name='确认安装',exact=True).click()
    await expect(d.get_by_text('已禁用',exact=True)).to_be_visible()
    assert (await calls('extension-host:install-remote'))[-1]=={'id':'test.render','version':'1.9.0','sha256':'a'*64}
    assert not await calls('extension-host:set-enabled')
    ok('取消不写入；真实设置安装按钮仅传固定元组，成功进入已安装，默认不启用')
    await d.get_by_role('button',name='启用 测试渲染器').click()
    await d.get_by_role('button',name='确认启用').click()
    await expect(d.get_by_text('已启用',exact=True)).to_be_visible()
    await d.get_by_role('button',name='扩展仓库',exact=True).click()
    await expect(repo.locator('[data-catalog-id="test.render"]').get_by_text('已安装',exact=True)).to_be_visible()
    await set_state({'latest':'1.10.0','extra':True})
    await repo.get_by_role('button',name='检查更新').click()
    await expect(repo.get_by_role('button',name='安装 新增功能')).to_be_visible()
    await expect(repo.get_by_role('button',name='更新 测试渲染器')).to_be_enabled()
    await expect(d.get_by_text('1 可更新')).to_be_visible()
    assert (await calls('extension-host:catalog'))[-1]=={'force':True}
    await d.screenshot(path=out/'repository.png')
    ok('一次检查发现新插件及 1.9 → 1.10 更新；已安装与可更新可区分')
    await d.get_by_role('button',name='已安装扩展',exact=True).click()
    await d.get_by_role('button',name='更新 测试渲染器').click()
    await set_state({'reject':True})
    await d.get_by_role('button',name='确认更新').click()
    await expect(d.get_by_role('alert')).to_contain_text('SHA-256 校验失败')
    await expect(d.get_by_text('已启用',exact=True)).to_be_visible()
    await expect(d.get_by_text('v1.9.0',exact=True)).to_be_visible()
    await set_state({'reject':False})
    await d.get_by_role('button',name='确认更新').click()
    await expect(d.get_by_text('v1.10.0',exact=True)).to_be_visible()
    await expect(d.get_by_text('已禁用',exact=True)).to_be_visible()
    assert len(await calls('extension-host:set-enabled'))==1
    ok('已安装管理页直接更新：失败保留原状态，重试成功后新版禁用')
    await d.get_by_role('button',name='扩展仓库',exact=True).click()
    await set_state({'mode':'stale','latest':'1.9.0'})
    await repo.get_by_role('button',name='检查更新').click()
    await expect(repo.get_by_text('本地版本较新',exact=True)).to_be_visible()
    await expect(repo.get_by_role('button',name='安装 新增功能')).to_be_disabled()
    await expect(repo.get_by_text('当前显示缓存目录',exact=False)).to_be_visible()
    await expect(d.get_by_role('button',name='安装 / 更新 ZIP')).to_be_enabled()
    await set_state({'mode':'fail'})
    await repo.get_by_role('button',name='检查更新').click()
    await expect(repo.get_by_text('连接超时')).to_be_visible()
    await d.get_by_role('button',name='安装 / 更新 ZIP').click()
    assert len(await calls('public-archive:pick-file'))==1
    await expect(d.get_by_role('group',name='确认扩展操作')).to_have_count(0)
    ok('缓存过期或离线仍保留目录；不提供降级，禁用远程写入，本地 ZIP 仍可用')
    await set_state({'mode':'online'})
    await repo.get_by_role('button',name='检查更新').click()
    await expect(repo.get_by_role('button',name='安装 新增功能')).to_be_enabled()
    await expect(repo.get_by_text('连接超时')).to_have_count(0)
    ok('网络恢复后可重试，无需重启程序')
    (out/'results.json').write_text(json.dumps({'scope':'real settings UI, simulated native IPC/remote', 'passed':checks},ensure_ascii=False,indent=2),encoding='utf-8')

if __name__=='__main__': asyncio.run(run_browser(BRIDGE,verify,'filelane-extension-catalog-'))
