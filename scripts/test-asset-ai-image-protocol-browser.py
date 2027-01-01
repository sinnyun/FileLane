"""Exercise the image embedding protocol settings through the actual AI assistant.
Run: python -B scripts/test-asset-ai-image-protocol-browser.py
Headless Chromium and synthetic desktop IPC only; no real settings or model service.
"""
import asyncio, json, runpy
from pathlib import Path
from playwright.async_api import expect
harness=runpy.run_path(str(Path(__file__).with_name('test-asset-ai-assistant-browser.py')))
run_browser=harness['run_browser']
BRIDGE=harness['BRIDGE']+r"""
demo.cfg={...demo.cfg,endpoint:'http://127.0.0.1:1234/v1',apiKey:'',imageEndpoint:'http://127.0.0.1:9999/v1',imageModel:'fixture-model',embeddingModel:'fixture-text',imageTextSearch:false};
"""
async def verify(page,out):
    done=[]
    async def calls(name):return await page.evaluate("name=>window.__assistant.calls.filter(([cmd])=>cmd==='asset-vault:ai-'+name).map(a=>a[1])",name)
    def ok(s):done.append(s);print('PASS',s,flush=True)
    await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
    open_btn=page.get_by_role('button',name='AI 助手',exact=True)
    await open_btn.click()
    ui=page.get_by_role('dialog',name='AI 资产助手',exact=True)
    await ui.get_by_role('tab',name='高级设置').click()
    fmt=ui.get_by_role('combobox',name='图片向量接口格式',exact=True)
    prefix=ui.get_by_role('textbox',name='图文检索提示前缀',exact=True)
    model=ui.get_by_label('以图搜图（图像向量模型，需支持图片输入）',exact=True)
    await expect(fmt).to_have_value('data-url')
    await expect(prefix).to_have_value('')
    assert not await calls('set-config')
    ok('原有未定义配置仍为 data-url，前缀为空，进入设置不写数据')
    await fmt.select_option('openai-content')
    await prefix.fill('task: search result | query: ')
    assert not await calls('set-config')
    await expect(model).to_have_value('fixture-model')
    row=fmt.locator('..').locator('..')
    await row.scroll_into_view_if_needed()
    await ui.screenshot(path=out/'01-format-prefix.png')
    await ui.get_by_role('button',name='保存配置',exact=True).click()
    req=(await calls('set-config'))[-1]
    assert req['imageEmbeddingProtocol']=='openai-content'
    assert req['imageQueryPrefix']=='task: search result | query: '
    assert req['imageModel']=='fixture-model' and req['embeddingModel']=='fixture-text' and req['imageTextSearch'] is False
    assert not await calls('start-index') and not await calls('probe-lmstudio')
    ok('显式保存完整协议及尾部空格，原模型不变、不自动启用图文检索或启动索引')
    await ui.get_by_role('button',name='关闭 AI 资产助手',exact=True).click()
    await expect(ui).to_have_count(0)
    await open_btn.click()
    await ui.get_by_role('tab',name='高级设置').click()
    await expect(fmt).to_have_value('openai-content')
    await expect(prefix).to_have_value('task: search result | query: ')
    await page.set_viewport_size({'width':380,'height':680})
    await fmt.scroll_into_view_if_needed()
    assert await ui.locator('.ai-assist-body').evaluate('x=>x.scrollWidth<=x.clientWidth+1')
    await ui.screenshot(path=out/'02-narrow-format.png')
    ok('关闭重开仍保留配置，380px 窗口无横向溢出')
    (out/'results.json').write_text(json.dumps({'scope':'real headless Chromium UI, simulated IPC','passed':done},ensure_ascii=False,indent=2),encoding='utf8')
if __name__=='__main__':asyncio.run(run_browser(BRIDGE,verify,'filelane-ai-image-protocol-'))
