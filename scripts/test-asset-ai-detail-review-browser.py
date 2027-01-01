"""Actual asset workspace → registered inspector → shared assistant → scoped review cards.
Run: python -B scripts/test-asset-ai-detail-review-browser.py (Windows, local Chrome + Playwright).
The desktop IPC bridge, OCR clipboard and thumb:// response use synthetic data only. No remote model,
user clipboard, desktop automation or live assets. Screenshots and results are in the printed TEMP path.
"""
import asyncio, json, runpy, struct, zlib
from pathlib import Path
from playwright.async_api import expect

harness = runpy.run_path(str(Path(__file__).with_name('test-asset-context-menu-browser.py')))
BRIDGE = harness['BRIDGE'] + r"""
const assetBase=BridgeService.prototype.invoke;
const reviewFixture={suggestions:[
  {id:1,entryId:'managed',title:'托管海报',kind:'tag',value:'留白',label:'留白',confidence:.95,modelConfidence:.95,thumbState:'ready',thumbRevision:'rev-1',currentTags:['山林']},
  {id:2,entryId:'managed',title:'托管海报',kind:'category',value:'海报',label:'海报',confidence:.71,modelConfidence:null,thumbState:'ready',thumbRevision:'rev-1',currentTags:['山林'],currentCategory:'图片'},
  {id:3,entryId:'indexed',title:'索引图',kind:'tag',value:'夜色',label:'夜色',confidence:.95,modelConfidence:.95,currentTags:['夜晚']},
],actual:['山林'],actions:[]};window.__reviewFixture=reviewFixture;
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{reviewFixture.copied=text;}}});
BridgeService.prototype.invoke=async function(cmd,p){
 if(!cmd.startsWith('asset-vault:ai-'))return assetBase.call(this,cmd,p);
 window.__assetCalls.push([cmd,p]);
 if(cmd==='asset-vault:ai-get-config')return {lightVisionModel:'sample-local',endpoint:'http://127.0.0.1:1234/v1'};
 if(cmd==='asset-vault:ai-status')return {vaultId:'v',runId:null,running:false,paused:false,processed:0,total:1,succeeded:0,failed:0,skipped:0,recentRuns:[],counts:{totalEntries:4,unindexed:2,pendingSuggestions:reviewFixture.suggestions.length,embeddingReady:1,imageReady:1}};
 if(cmd==='asset-vault:ai-get-entry')return p.entryId==='managed'?{detail:{entryId:'managed',l2Status:'ready',caption:'窗边的山林海报。',ocrText:'春日山林',structured:{subject:'海报',materials:['纸张'],style:['极简','木刻'],composition:'左右分割',useCase:['邀请函','桌卡']},hasEmbedding:true,provenance:[]},stages:[{stage:'image',status:'ready'},{stage:'l2',status:'ready'}]}:{detail:null,stages:[]};
 if(cmd==='asset-vault:ai-review'){
   const s=reviewFixture; s.actions.push({...p});
   if(p.action!=='list'){
     const affected=s.suggestions.filter(i=>p.ids.includes(i.id)&&(!p.entryId||i.entryId===p.entryId));
     if (p.action==='edit')for(const i of affected){i.value=p.editedValue;i.label=p.editedValue;i.modelConfidence=null;}
     else{if(p.action==='accept')for(const i of affected)if(i.kind==='tag')s.actual.push(i.value);
       s.suggestions=s.suggestions.filter(i=>!affected.includes(i));}
   }
   const result=s.suggestions.filter(i=>(!p.entryId||i.entryId===p.entryId)&&(!p.kind||p.kind===i.kind)&&(!p.minConfidence||i.modelConfidence!=null&&i.modelConfidence>=p.minConfidence));
   return {items:result.slice(p.offset||0,(p.offset||0)+(p.limit||12)).map(i=>({...i})),total:result.length,folderChoices:[]};
 }
 return assetBase.call(this,cmd,p);
};
"""


def synthetic_thumb():
    # An actual small decoded image, not merely a URL assertion.
    w,h=48,32
    pixels=b''.join(b'\x00'+b''.join(bytes((25+int(x*2.5),105+y*3,132+x)) for x in range(w)) for y in range(h))
    def chunk(tag,data):
        return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(pixels))+chunk(b'IEND',b'')


async def verify(page,out):
    passed=[]
    def ok(s): passed.append(s);print('PASS',s,flush=True)
    async def serve(route):await route.fulfill(content_type='image/png',body=synthetic_thumb())
    await page.route('http://thumb.localhost/**',serve)
    nav=page.get_by_role('group',name='工作空间',exact=True)
    await nav.get_by_role('button',name='资产库',exact=True).click()
    card=page.locator('.fl-vault-viewport [data-entry-id="managed"]')
    await card.click()
    detail=page.get_by_role('region',name='素材 AI 详情')
    await expect(detail).to_contain_text('已深度分析')
    for label in ('窗边的山林海报。','极简、木刻','左右分割','邀请函、桌卡','春日山林'):
        await expect(detail).to_contain_text(label)
    await detail.get_by_role('button',name='复制图中文字').click()
    await expect(detail.get_by_text('已复制')).to_be_visible()
    assert await page.evaluate('window.__reviewFixture.copied')=='春日山林'
    await detail.screenshot(path=out/'01-asset-ai-detail.png')
    ok('实际资产卡选中后显示真实注册的 AI 详情、结构化信息和 OCR 复制结果')
    for title,key in [('找相似图片','imageSimilarToEntryId'),('找相似风格','styleSimilarToEntryId')]:
        await detail.get_by_role('button',name=title).click()
        await page.wait_for_function("key=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query[key]==='managed')",arg=key)
        await card.click()
    for label,facet in [('主体','subject'),('材质','materials'),('构图','composition'),('配色','palette')]:
        await detail.get_by_role('button',name='找相似'+label).click()
        await page.wait_for_function("facet=>window.__assetCalls.some(([c,p])=>c==='asset-vault:query-layout'&&p.query.styleSimilarToEntryId==='managed'&&p.query.similarityFacet===facet)",arg=facet)
        await card.click()
    ok('图片、风格、主体、材质、构图和配色分别发起对应查询且引用选中素材')
    await detail.get_by_role('button',name='审核此素材建议').click()
    panel=page.get_by_role('region',name='整理建议审核')
    await expect(panel).to_contain_text('托管海报 · 整理建议')
    await expect(panel.get_by_role('listitem')).to_have_count(2)
    await expect(panel).not_to_contain_text('夜色')
    thumb=panel.get_by_role('img').first
    await expect(thumb).to_have_attribute('alt','托管海报 缩略图')
    await page.wait_for_function("()=>document.querySelector('.ai-review-thumbnail img')?.naturalWidth===48")
    await panel.screenshot(path=out/'02-scoped-visual-review.png')
    ok('审核直接进入所选素材范围，实际缩略图协议路径成功解码固定测试 PNG')
    await panel.get_by_label('建议类型').select_option('tag')
    await panel.get_by_label('置信度').select_option('0.9')
    await expect(panel.get_by_role('listitem')).to_have_count(1)
    await expect(panel).to_contain_text('山林');await expect(panel).to_contain_text('留白')
    await panel.get_by_role('button',name='编辑',exact=True).click()
    await panel.get_by_label('修改建议标签').fill('版式留白')
    await panel.get_by_role('button',name='保存建议').click()
    await expect(panel).to_contain_text('已保存建议，尚未应用到素材。')
    await expect(panel).to_contain_text('当前筛选下没有待审核建议')
    await panel.get_by_role('button',name='查看不限置信度的建议').click()
    await expect(panel).to_contain_text('未提供置信度')
    await expect(panel).to_contain_text('版式留白')
    assert await page.evaluate('window.__reviewFixture.actual')==['山林']
    await panel.get_by_role('button',name='接受',exact=True).click()
    await expect(panel).to_contain_text('当前筛选下没有待审核建议')
    assert await page.evaluate('window.__reviewFixture.actual')==['山林','版式留白']
    ok('类型和置信度组合筛选，仅编辑草稿不改实际标签，单独接受才应用')
    await panel.get_by_label('建议类型').select_option('category')
    await panel.get_by_label('置信度').select_option('0')
    await expect(panel.get_by_role('listitem')).to_have_count(1)
    await panel.get_by_role('checkbox',name='全选当前页').check()
    await panel.get_by_role('button',name='拒绝所选').click()
    await expect(panel).to_contain_text('当前筛选下没有待审核建议')
    assert await page.evaluate('window.__reviewFixture.suggestions.map(s=>s.id)')==[3]
    assert await page.evaluate("window.__reviewFixture.actions.every(a=>a.vaultId==='v'&&a.entryId==='managed')")
    ok('批量拒绝仅作用于当前素材的筛选结果，另一素材的建议未动')
    (out/'results.json').write_text(json.dumps({'scope':'FileLane app / Chromium / synthetic native IPC and thumbnail bytes','passed':passed},ensure_ascii=False,indent=2),encoding='utf8')


if __name__=='__main__':asyncio.run(harness['main'](BRIDGE,verify,'filelane-ai-detail-review-'))
