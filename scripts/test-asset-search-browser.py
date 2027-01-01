"""Run: python -B scripts/test-asset-search-browser.py
Actual headless Chrome; synthetic desktop IPC and temporary screenshots, no live libraries/models.
The Rust parser is tested separately: these fixture responses verify the rendered wire contract.
"""
import asyncio, base64, json, runpy
from pathlib import Path
from playwright.async_api import expect
fix=runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))
bridge=fix['BRIDGE']+r"""
const baseSearch=BridgeService.prototype.invoke;
BridgeService.prototype.invoke=async function(cmd,p){
 if(cmd==='asset-vault:ai-get-config'){if(sessionStorage.getItem('remote'))await new Promise(r=>setTimeout(r,750)); return {endpoint:sessionStorage.getItem('remote')?'https://fixture.invalid/v1':'http://127.0.0.1:1234/v1'};}
 if(cmd==='asset-vault:ai-status')return {vaultId:'v',running:false,processed:0,total:0};
 const result=await baseSearch.call(this,cmd,p);
 if(cmd==='asset-vault:query-layout' && p.query?.query){
   const q=p.query, defs=q.searchMode==='hybrid' ? [['aspect','横版','横版'],['color','蓝色','蓝色'],['format','psd','.PSD']] : [];
   const parsedFilters=defs.filter(([,label,w])=>q.query.includes(w)).map(([kind,label,w])=>({kind,label,ranges:[[q.query.indexOf(w),q.query.indexOf(w)+w.length]]}));
   return {...result,parsedFilters,diagnostics:{scope:10,candidates:2,weak:3,filtered:0,vector:0,aligned:0,lexical:2,reranked:false},searchNotice:'未配置搜索模型，已使用本地全文搜索',matchReasons:{managed:['关键词 / OCR']}};
 }
 return result;
};
"""
async def verify(page,out):
    checks=[]
    def ok(name): checks.append(name); print('PASS',name,flush=True)
    async def goto():
        await page.get_by_role('group',name='工作空间',exact=True).get_by_role('button',name='资产库',exact=True).click()
        await expect(page.get_by_role('button',name='以图搜索',exact=True)).to_be_visible(timeout=20000)
    async def sent(txt):
        await page.wait_for_function("t=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query?.query===t)",arg=txt)
    await goto()
    search=page.get_by_role('searchbox',name='搜索资产',exact=True)
    filt=page.get_by_role('button',name='筛选资产',exact=True)
    cat=page.get_by_role('group',name='快捷媒体类型',exact=True)
    await expect(search).to_have_attribute('placeholder','搜索文件、画面内容、图片文字…')
    await expect(filt).to_have_attribute('aria-expanded','false')
    await expect(page.get_by_label('AI 索引筛选')).to_have_count(0)
    await expect(page.get_by_role('button',name='AI 助手',exact=True)).to_be_visible()
    # The synthetic bridge has no native OLE host; its unrelated startup toast is not part of this UI.
    warn=page.locator('.fl-toast').filter(has_text='未能连接 Windows 文件拖入')
    if await warn.count(): await warn.get_by_label('关闭通知').click()
    for width in (1440,1080):
        await page.set_viewport_size({'width':width,'height':900})
        rects=await page.locator('.fl-asset-search-primary').evaluate("""r=>[r,...r.children].map(x=>{const s=x.getBoundingClientRect();return [s.left,s.right,s.top,s.bottom]})""")
        for x in rects[1:]:
            assert x[0]>=rects[0][0]-1 and x[1]<=rects[0][1]+1 and x[2]>=rects[0][2]-1 and x[3]<=rects[0][3]+1, (width,rects)
        assert rects[1][1]-rects[1][0]>=110,(width,rects)
        for a,b in zip(rects[1:],rects[2:]): assert b[0]>=a[1]-1,(width,rects)
        await page.screenshot(path=out/f'search-{width}.png')
        ok(f'{width}px 真工作区：主操作不重叠，保留素材可视区')
    for key,label in [('image','图片'),('video','视频'),('document','文档'),('model','3D'),('palette','配色')]:
        await cat.get_by_role('button',name=label,exact=True).click()
        await page.wait_for_function("v=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query?.mediaCategory===v)",arg=key)
    await cat.get_by_label('更多媒体类型').select_option('audio')
    await page.wait_for_function("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query?.mediaCategory==='audio')")
    await cat.get_by_role('button',name='全部',exact=True).click();ok('五个快捷类型、更多、全部均绑定查询')
    await filt.click()
    for name in ['搜索模式','AI 索引筛选','AI 属性筛选','宽高比筛选','排序方式','分辨率预设','文件大小筛选']:
        await expect(page.get_by_label(name,exact=True)).to_be_visible()
    await page.screenshot(path=out/'advanced-search.png')
    await page.get_by_label('AI 索引筛选',exact=True).select_option('failed')
    await filt.click()
    await page.get_by_role('button',name='移除有失败阶段',exact=True).click()
    await expect(page.get_by_role('button',name='移除有失败阶段')).to_have_count(0);ok('专业筛选折叠后条件仍可见并可单独撤销')
    text='📁PSD指南 蓝色横版 .PSD';await search.fill(text);await sent(text)
    await expect(page.get_by_role('button',name='移除比例：横版')).to_be_visible()
    await expect(page.get_by_text('未配置搜索模型，已使用本地全文搜索',exact=True)).to_be_visible()
    await expect(page.locator('[data-entry-id="managed"]').get_by_text('关键词 / OCR',exact=True)).to_be_visible()
    await page.screenshot(path=out/'parsed-filters.png')
    await page.get_by_role('button',name='移除格式：PSD').click()
    await expect(search).to_have_value('📁PSD指南 蓝色横版')
    await expect(page.get_by_role('button',name='移除格式：PSD')).to_have_count(0)
    await expect(page.get_by_role('button',name='移除颜色偏好：蓝色')).to_be_visible()
    trace=page.locator('.fl-asset-diagnostics')
    await trace.locator('summary').click()
    await expect(trace).to_contain_text('低相关向量已移除 3 次')
    await trace.locator('summary').click()
    ok('诊断区可展开查看弱匹配过滤统计')
    await page.get_by_role('button',name='清空搜索条件').click();await expect(search).to_have_value('')
    ok('真实查询栏：只撤销后端给出的 UTF-16 区间，保留同名文件词和其他条件，显示本地降级并可清空')
    await page.get_by_role('button',name='以图搜索',exact=True).click()
    png=base64.b64decode(await page.evaluate("""()=>{const c=document.createElement('canvas');c.width=4;c.height=4;const g=c.getContext('2d');g.fillStyle='blue';g.fillRect(0,0,4,4);return c.toDataURL().split(',')[1]}"""))
    await page.get_by_label('选择或拖入参考图片').set_input_files({'name':'fixture.png','mimeType':'image/png','buffer':png})
    submit=page.get_by_role('button',name='搜索参考图片');await expect(submit).to_be_enabled()
    assert not await page.evaluate("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query?.referenceImageBase64)")
    await submit.click();await expect(page.get_by_role('button',name='退出相似搜索')).to_be_visible()
    await page.wait_for_function("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query?.referenceImageBase64)")
    await page.get_by_role('button',name='退出相似搜索').click()
    await expect(page.get_by_role('button',name='退出相似搜索')).to_have_count(0);ok('参考图片先本地预览准备，主动确认才搜索，可退出')
    await page.evaluate("sessionStorage.setItem('remote','yes')")
    await page.reload(wait_until='domcontentloaded');await goto()
    await search.fill('不应随输入外发');await search.dispatch_event('keydown',{'key':'Enter','isComposing':True});await page.wait_for_timeout(1050)
    assert not await page.evaluate("()=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query?.query==='不应随输入外发')")
    await search.press('Enter');await sent('不应随输入外发');ok('远程配置加载期间/输入法确认不提交，主动回车后才发出')
    (out/'results.json').write_text(json.dumps({'passed':checks,'scope':'real Chromium, mocked native IPC'},ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__': asyncio.run(fix['main'](bridge,verify,'filelane-asset-search-'))
