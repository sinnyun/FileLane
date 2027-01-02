"""Test the asset library AI assistant via its real toolbar and shared panel.
Run: python -B scripts/test-asset-ai-assistant-browser.py
Uses headless Chrome, an isolated Vite process and synthetic IPC: no asset files,
model services, credentials or normal profile are touched. Evidence: printed temp directory.
"""
import asyncio, runpy
from pathlib import Path
from playwright.async_api import expect

harness = runpy.run_path(str(Path(__file__).with_name('test-eagle-vault-browser.py')))
run_browser = harness['run_browser']
BRIDGE = harness['BRIDGE'] + r"""
const prevAI = BridgeService.prototype.invoke;
const demo = window.__assistant = {
  cfg: {endpoint:'https://fixture.invalid/v1',apiKey:'fixture-token', autoIndex:false,resourceMode:'balanced',organizeMode:'search'},
  status:{vaultId:'v',running:false,paused:false,processed:0,total:0,succeeded:0,failed:0,skipped:0,recentRuns:[],
    counts:{totalEntries:10,l1Ready:6,l2Ready:4,unindexed:3,embeddingReady:9,imageReady:4,failed:0,pendingSuggestions:2}},
  probe:{lmstudioInstalled:false,serverReachable:false,models:[],visionCandidates:[],embeddingCandidates:[],imageEmbeddingCandidates:[]},
  calls:[]};
BridgeService.prototype.invoke=async function(cmd,p) {
  if(!cmd.startsWith('asset-vault:ai-'))return prevAI.call(this,cmd,p);
  demo.calls.push([cmd,p]);
  switch(cmd) {
  case 'asset-vault:ai-get-config':return {...demo.cfg};
  case 'asset-vault:ai-set-config':demo.cfg={...p};return {...demo.cfg};
  case 'asset-vault:ai-status':return structuredClone(demo.status);
  case 'asset-vault:ai-probe-lmstudio':return structuredClone(demo.probe);
  case 'asset-vault:ai-start-index':Object.assign(demo.status,{running:true,paused:false,runId:'local-demo',currentEntryTitle:'l1 · 演示.png',mode:p.mode,total:8,processed:3,succeeded:2,failed:1});return structuredClone(demo.status);
  case 'asset-vault:ai-control':demo.status.paused=p.action==='pause';if(p.action==='cancel'){demo.status.running=false;demo.status.resumable=true;}return structuredClone(demo.status);
  case 'asset-vault:ai-tools':
    if(p.action==='save') demo.policy=p.policy;
    return {policy:demo.policy||{groups:[],categories:[],excluded:[],useExamples:false},members:[['风格','极简']],captions:7,sparse:1,aligned:4,missing:3};
  case 'asset-vault:ai-review':return {items:[],total:0};
  default:return {};
  }
};
"""

async def verify(page,out):
    async def calls(cmd):
        return await page.evaluate("cmd=>window.__assistant.calls.filter(([name])=>name==='asset-vault:ai-'+cmd).map(a=>a[1])",cmd)
    async def ok(msg): print('PASS',msg,flush=True)
    await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
    open_btn=page.get_by_role('button',name='AI 助手',exact=True)
    await open_btn.click()
    ui=page.get_by_role('dialog',name='AI 资产助手',exact=True)
    btn=lambda x:ui.get_by_role('button',name=x,exact=True)
    await expect(ui.get_by_text('开启 AI 智能资产库')).to_be_visible()
    assert not await calls('probe-lmstudio') and not await calls('set-config') and not await calls('start-index')
    await ui.screenshot(path=out/'01-intro.png')
    await btn('暂时跳过').click()
    await expect(ui).to_have_count(0)
    await open_btn.click()
    await ok('从资产库工具栏进入；首次不调用模型、不写配置；可跳过')
    await btn('手动配置模型').click()
    address=ui.get_by_label('OpenAI 兼容服务地址',exact=True)
    key=ui.get_by_label('服务密钥（可选）',exact=True)
    await expect(key).to_have_value('fixture-token')
    await address.fill('https://new-service.invalid/v1')
    await expect(key).to_have_value('')
    await address.fill('')
    await expect(btn('探测模型')).to_be_disabled()
    assert not await calls('probe-lmstudio') and not await calls('set-config')
    await ui.get_by_role('tab',name='概览').click()
    await ok('手动更换地址先清除原服务密钥，空地址不可探测')
    await btn('自动检测本地 AI').click()
    await expect(ui.get_by_text('本地服务尚未连接')).to_be_visible()
    assert (await calls('probe-lmstudio'))[-1]=={'endpoint':'http://127.0.0.1:1234/v1','apiKey':'','autoStart':False}
    await expect(btn('应用与工具管理')).to_be_visible()
    await ok('原来配置远端时也只探测本机，不带远端密钥；离线提示可操作')
    await page.evaluate("Object.assign(window.__assistant.probe,{serverReachable:true,models:[]})")
    await btn('重新检测').click()
    await expect(ui.get_by_text('服务已连接，尚无可用模型')).to_be_visible()
    await page.evaluate("window.__assistant.probe.models=['untested-vision']")
    await btn('重新检测').click()
    await expect(ui.get_by_text('发现模型，但未确认所需能力')).to_be_visible()
    await expect(btn('采用推荐配置')).to_have_count(0)
    await ok('空模型与未知能力两种状态均不冒充可用')
    await page.evaluate("Object.assign(window.__assistant.probe,{models:['V','T','I'],visionCandidates:['V'],embeddingCandidates:['T'],imageEmbeddingCandidates:['I']})")
    await btn('重新检测').click()
    await expect(ui.get_by_text('已检测到可用的本地模型')).to_be_visible()
    await expect(btn('采用推荐配置')).to_be_visible()
    assert not await calls('set-config') and not await calls('start-index')
    await ui.screenshot(path=out/'02-capabilities.png')
    await btn('采用推荐配置').click()
    await expect(btn('补齐未处理素材')).to_be_visible()
    saved=(await calls('set-config'))[-1]
    assert [saved[k] for k in ['lightVisionModel','embeddingModel','imageModel','apiKey','autoIndex','autoIndexVaultId']]==['V','T','I','',False,None]
    assert not await calls('start-index')
    await expect(ui.get_by_text('以图搜图覆盖 4 / 10 项（40%）')).to_be_visible()
    await expect(ui.get_by_text('9 项可用')).to_be_visible()
    await expect(btn('重建文本向量')).not_to_be_visible()
    await ui.screenshot(path=out/'03-overview.png')
    await ok('采用推荐不会启动索引；不同能力独立显示覆盖数')
    await btn('补齐未处理素材').click()
    assert (await calls('start-index'))[-1]['mode']=='incremental'
    await expect(ui.get_by_text('成功 2 · 跳过 0 · 失败 1 · 快速识别 · 演示.png')).to_be_visible()
    await btn('暂停任务').click()
    await expect(ui.get_by_text('索引已暂停')).to_be_visible()
    await btn('继续处理').click()
    await expect(btn('暂停任务')).to_be_visible()
    await btn('取消任务').click()
    await expect(btn('恢复未完成任务')).to_be_visible()
    await ok('任务计阶段数；暂停、继续、取消与恢复入口同步')
    await ui.locator('summary').filter(has_text='维护与历史记录').click()
    await expect(btn('重建文本向量')).to_be_visible()
    await ui.get_by_role('tab',name='模型设置').click()
    await expect(btn('保存配置')).to_be_visible()
    await ui.get_by_role('tab',name='模型设置').press('Home')
    await expect(ui.get_by_role('tab',name='概览')).to_have_attribute('aria-selected','true')
    await ui.get_by_role('combobox',name='运行模式').select_option('eco')
    await expect(ui.get_by_role('combobox',name='运行模式')).to_have_value('eco')
    assert (await calls('set-config'))[-1]['autoIndex'] is False
    page.once('dialog',lambda d:d.dismiss())
    await ui.get_by_role('checkbox',name='自动索引新增素材').click()
    await expect(ui.get_by_role('checkbox',name='自动索引新增素材')).not_to_be_checked()
    page.once('dialog',lambda d:d.accept())
    await ui.get_by_role('checkbox',name='自动索引新增素材').click()
    await expect(ui.get_by_role('checkbox',name='自动索引新增素材')).to_be_checked()
    assert (await calls('set-config'))[-1]['autoIndexVaultId']=='v'
    await ok('维护和设置可达；键盘标签导航、资源档与当前库明确授权')
    await page.set_viewport_size({'width':380,'height':680})
    await expect(ui).to_be_visible()
    await ui.screenshot(path=out/'04-narrow.png')
    assert await ui.locator('.ai-assist-body').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    await ui.get_by_role('tab',name='规则与维护').click()
    await btn('载入设计素材示例').click()
    await ui.get_by_label('允许的分组').fill('海报\n包装')
    await btn('保存规则').click()
    await expect(ui.get_by_text('已保存到当前资产库。仅后续识别使用新规则。')).to_be_visible()
    assert (await calls('tools'))[-1]['policy']['categories']==['海报','包装']
    assert len((await calls('tools'))[-1]['policy']['groups'])==6
    assert await ui.locator('.ai-assist-body').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    assert await ui.locator('.archive-ai-tabs').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    await ui.screenshot(path=out/'05-rules.png')
    await ok('窄屏可配置并保存当前资产库的分组和六个维度')
    await btn('关闭 AI 资产助手').click()
    await expect(ui).to_have_count(0)
    await ok('窄窗口无横溢，关闭不触发额外索引')

if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-ai-assistant-'))
