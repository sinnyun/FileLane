"""Exercise built-in AI regression panel over real FileLane workspace and simulated IPC.
Run: python -B scripts/test-asset-ai-self-test-browser.py
No production library, real models, credentials, or user profile used.
"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect

harness = runpy.run_path(str(Path(__file__).with_name('test-asset-ai-assistant-browser.py')))
run_browser = harness['run_browser']
BRIDGE = harness['BRIDGE'] + r"""
const prevSelfTest=BridgeService.prototype.invoke;
demo.cfg={...demo.cfg,endpoint:'http://127.0.0.1:1234/v1',apiKey:'fixture-secret',embeddingModel:'fixture-model'};
const selfTest=window.__selfTest={calls:[],fail:false,delay:0};
BridgeService.prototype.invoke=async function(cmd,p){
  if(cmd!=='asset-vault:ai-self-test')return prevSelfTest.call(this,cmd,p);
  selfTest.calls.push(p);
  await new Promise(r=>setTimeout(r,selfTest.delay));
  if(selfTest.fail){ selfTest.fail=false;throw Error('测试服务离线'); }
  const model=p.mode==='model';
  return {
    suiteVersion:'fixture-v1', mode:p.mode, startedAt:new Date(Date.UTC(2027,0,selfTest.calls.length)).toISOString(),elapsedMs:1432,
    cases:[
      {id:'zh1',group:'关键词',title:'中文复合词检索',status:'pass',elapsedMs:7,expected:'蓝金素材',actual:'蓝金素材'},
      {id:'rules',group:'词表治理',title:'人工标签保留',status:'pass',elapsedMs:8,expected:'人工标签不受影响',actual:'保留全部'},
      {id:'semantic',group:'真实模型',title:'语义检索排名',status:model?'fail':'skip',elapsedMs:1200,expected:'匹配合成蓝金横幅应排名第一',actual:model?'匹配素材排名第三':'基础模式不调用服务',detail:'合成素材示例，不含真实库信息'},
    ],metrics:{'关键词命中':2,'模型召回率':model?0.5:null}
  };
};
"""

async def verify(page,out):
    done=[]
    def ok(s):done.append(s);print('PASS',s,flush=True)
    async def calls():return await page.evaluate('window.__selfTest.calls')
    await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
    await page.get_by_role('button',name='AI 助手',exact=True).click()
    ui=page.get_by_role('dialog',name='AI 资产助手',exact=True)
    await ui.get_by_role('tab',name='词表与评测').click()
    btn=lambda name:ui.get_by_role('button',name=name,exact=True)
    base=btn('运行基础自测')
    model=btn('运行真实模型测试')
    await expect(base).to_be_enabled()
    await expect(model).to_be_enabled()
    assert not await calls()
    await ui.screenshot(path=out/'01-entry.png')
    await base.click()
    await expect(ui.get_by_text('实测结果 · 基础自测')).to_be_visible()
    assert (await calls())[-1]=={'vaultId':'v','mode':'baseline'}
    await expect(ui.get_by_text('基础回归通过不代表模型语义准确率。')).to_be_visible()
    await expect(ui.get_by_text('基础模式不调用服务')).to_be_visible()
    await expect(ui.get_by_text('跳过 · 1.2 s')).to_be_visible()
    ok('真实资产库工具栏 → AI助手 → 词表与评测，明确点击才发基础自测')

    page.once('dialog',lambda d:d.dismiss())
    await model.click()
    assert len(await calls())==1
    await page.evaluate('window.__selfTest.delay=500')
    page.once('dialog',lambda d:d.accept())
    await model.click()
    await expect(ui.get_by_role('progressbar',name='测试进行中')).to_be_visible()
    await expect(base).to_be_disabled()
    await expect(model).to_be_disabled()
    await expect(ui.get_by_text('实测结果 · 真实模型测试')).to_be_visible()
    assert (await calls())[-1]=={'vaultId':'v','mode':'model'}
    await expect(ui.get_by_text('匹配素材排名第三')).to_be_visible()
    await expect(ui.get_by_text('失败 · 1.2 s')).to_be_visible()
    await ui.locator('.ai-self-report').scroll_into_view_if_needed()
    await ui.screenshot(path=out/'02-model-report.png')
    ok('取消确认不调用，真实模式单次请求，等待及失败实测排名清楚')

    async with page.expect_download() as download_info:
        await btn('导出 JSON').click()
    download=await download_info.value
    path=await download.path()
    report=json.loads(Path(path).read_text(encoding='utf-8'))
    assert report['mode']=='model' and report['cases'][2]['status']=='fail'
    raw=await page.evaluate("localStorage.getItem('filelane.asset-ai-self-test.v1')")
    assert 'fixture-secret' not in raw and 'vaultId' not in raw and len(json.loads(raw))==2
    ok('导出包含可复核结构化结果，历史只保留脱敏报告')

    await btn('关闭 AI 资产助手').click()
    await page.get_by_role('button',name='AI 助手',exact=True).click()
    await ui.get_by_role('tab',name='词表与评测').click()
    await ui.get_by_role('button',name='历史记录（2/8）',exact=True).click()
    await ui.get_by_role('region',name='测试历史').get_by_role('button',name='真实模型测试',exact=False).click()
    await expect(ui.get_by_text('历史报告 · 非本次运行')).to_be_visible()
    await expect(ui.get_by_text('实测结果 · 真实模型测试')).to_be_visible()
    assert len(await calls())==2
    await page.set_viewport_size({'width':380,'height':680})
    await ui.locator('.ai-self-report').scroll_into_view_if_needed()
    assert await ui.locator('.ai-assist-body').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    assert await ui.locator('.ai-self-case-list').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    await ui.screenshot(path=out/'03-narrow-history.png')
    ok('关闭重开后历史仍可查看，明确历史非当前；380px 窄屏不溢出')

    await page.evaluate('window.__selfTest.fail=true;window.__selfTest.delay=0')
    await base.click()
    await expect(ui.get_by_text('测试服务离线')).to_be_visible()
    await expect(ui.get_by_text('实测结果 · 基础自测')).to_have_count(0)
    await expect(base).to_be_enabled()
    await base.click()
    await expect(ui.get_by_text('实测结果 · 基础自测')).to_be_visible()
    assert len(await calls())==4
    ok('桥接失败无虚假结果，解除运行锁，支持再次测试')
    (out/'results.json').write_text(json.dumps({'scope':'real Headless Chrome UI, simulated IPC; no real models or vault','passed':done},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-ai-self-test-'))
