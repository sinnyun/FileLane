"""M3 real FileLane template scanner UI, replaying a captured native Worker slot file.

Run: python -B scripts/test-template-scanner-browser.py
Optional recapture: --worker <worker.exe> --manifest <manifest.json> --capture <json>
The private browser/temporary synthetic templates do not access personal assets,
a TraceDraw window, native user storage, or send actual disk writes through IPC.
"""
import argparse
import asyncio
import gzip
import hashlib
import json
import runpy
import subprocess
import tempfile
import zipfile
from pathlib import Path

from playwright.async_api import expect

HERE=Path(__file__).resolve().parent
EVIDENCE=HERE.parent/'docs/architecture/template-scanner-ui-evidence/worker-slots.json'
run_browser=runpy.run_path(str(HERE/'test-asset-context-menu-browser.py'))['main']
ID='io.filelane.extensions.tdraw-template-scan'
CAP='tdraw_scan'
NAME='TraceDraw 模板变量扫描'
PATH='D:/filelane-template-fixture/母版.tdraw'

def digest(data): return hashlib.sha256(data).hexdigest()

def capture(worker, manifest_path, output, package_sha=None):
    def shape(name,kind): return {'name':name,'kind':kind}
    def text(name,value): return shape(name,{'type':'text','spans':[{'text':value}]})
    def group(name,children): return shape(name,{'type':'group','children':children})
    def doc(pages): return {'pages':[{'layers':[{'shapes':groups}]} for groups in pages]}
    def encode(value): return json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()
    fresh=doc([
        [group('TPL_桌卡',[text('$姓名','张三'),group('nested',[text('@text:姓名','重复'),shape('@image:Logo',{'type':'bitmap'})])])],
        [group('TPL_展签',[text('LF_PROJECT_NAME','项目示例')])]
    ])
    old=doc([[group('TPL_桌卡',[text('$过期字段','旧内容')])]])
    worker=worker.resolve(strict=True)
    manifest=json.loads(manifest_path.read_text(encoding='utf-8-sig'))
    assert manifest['id']==ID and manifest['worker']['protocolVersion']==5
    cases={}
    with tempfile.TemporaryDirectory(prefix='filelane-scanner-capture-') as tmp:
        root=Path(tmp)
        for name,data in [('fresh',gzip.compress(encode(fresh),mtime=0)),('old',encode(old)),('bad',b'{invalid-json')]:
            folder=root/name
            folder.mkdir()
            source=folder/'母版.tdraw'
            source.write_bytes(data)
            result=folder/'slots.json'
            request={'protocolVersion':5,'operation':'template_scan','capabilityId':CAP,'path':str(source),'sizeBytes':len(data),'outputPath':str(result)}
            run=subprocess.run([str(worker)],input=json.dumps(request).encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=20,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            assert run.returncode==0,run.stderr
            envelope=json.loads(run.stdout)
            assert envelope['ok']==(name!='bad')
            assert source.read_bytes()==data
            slots=json.loads(result.read_bytes()) if result.exists() else None
            assert (slots is not None)==envelope['ok']
            cases[name]={'inputSha256':digest(data),'inputBytesHex':data.hex(),'response':envelope,'slots':slots}
    result={'scope':'Direct Windows protocol 5 Worker executable, synthetic fresh gzipped/old plain/malformed files, original bytes unchanged.',
            'workerSha256':digest(worker.read_bytes()),'manifest':manifest,'cases':cases}
    if package_sha: result['packageSha256']=package_sha
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print('CAPTURE',output,flush=True)

def load(path):
    data=json.loads(path.read_text(encoding='utf-8-sig'))
    assert data['manifest']['id']==ID
    assert data['manifest']['worker']['protocolVersion']==5
    assert [(s['kind'],s['key'],s['pageIndex']) for s in data['cases']['fresh']['slots']]==[
      ('frame','TPL_桌卡',1),('text','姓名',1),('text','姓名',1),('image','Logo',1),
      ('frame','TPL_展签',2),('text','项目名称',2)]
    assert data['cases']['bad']['response']['ok'] is False
    for case in data['cases'].values():
        assert digest(bytes.fromhex(case['inputBytesHex']))==case['inputSha256']
    return data

BRIDGE=r"""
const oldMock=BridgeService.prototype.invokeMock;
const capture=__TEST_DATA__;
const mid=capture.manifest.id, capability='tdraw_scan';
const records=[{manifest:capture.manifest,enabled:true,active:true}];
const root='D:/filelane-template-fixture';
const entry={id:'template',kind:'template',title:'母版',sourcePath:root+'/母版.tdraw',storageMode:'managed',
  category:'模板',tags:[],fileMeta:{ext:'tdraw',thumbState:'none',sizeBytes:256,widthMm:210,heightMm:297},
  diskIdentity:{status:'online'},createdAt:'1',updatedAt:'1',templateSlots:capture.cases.old.slots,templateScannedAt:'1'};
const cdr={...entry,id:'cdr',title:'CDR 母版',sourcePath:root+'/母版.cdr',
  fileMeta:{...entry.fileMeta,ext:'cdr'},templateSlots:[]};
let store={version:3,storageDir:root,entries:[entry,cdr],updatedAt:'initial'};
let rev=0;
const state=window.__scanner={calls:[],scanCalls:[],saves:[],unexpected:[],next:'fresh',late:null,getStore:()=>store};
const clone=x=>JSON.parse(JSON.stringify(x));
BridgeService.prototype.isTauri=()=>true; BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.invoke=async function(cmd,p){
  state.calls.push([cmd,p]);
  switch(cmd){
  case 'extension-host:list':return {extensions:clone(records)};
  case 'extension-host:catalog':return {repositoryUrl:'https://github.com/sinnyun/FileLane-Extensions',checkedAt:Date.now(),stale:false,extensions:[]};
  case 'extension-host:set-enabled':{
    const record=records.find(r=>r.manifest.id===p.id);
    if(!record)throw Error('unknown fixture package');
    record.enabled=p.enabled;record.active=p.enabled;return clone(record);
  }
  case 'public-archive:load':return {store:clone(store)};
  case 'public-archive:save':{
    if(p.expectedUpdatedAt!==store.updatedAt){state.unexpected.push([cmd,p]);throw Error('fixture revision mismatch');}
    store=clone({...p.store,updatedAt:'server-'+(++rev)});
    state.saves.push(clone(store));
    // Same invalidation event as native PublicArchiveVaultBridge::save_store_checked.
    this.dispatchPushEvent('asset-vault:entries-changed',{vaultId:'fixture-vault',reason:'mutate'});
    return {saved:true,store:clone(store)};
  }
  case 'public-archive:inspect-file':{
    if(p.path!==entry.sourcePath||!p.scanTemplate){
      state.unexpected.push([cmd,p]);throw Error('unexpected scan target');
    }
    if(p.templateScanner&&(p.templateScanner.id!==mid||p.templateScanner.capabilityId!==capability||!records[0].active)){
      state.unexpected.push([cmd,p]);throw Error('wrong or inactive scanner');
    }
    const mode=state.next;state.next='fresh';state.scanCalls.push({p:clone(p),mode});
    const base={path:p.path,exists:true,fileMeta:entry.fileMeta};
    if(mode==='bad')return {...base,scanWarning:'外置模板扫描失败：'+capture.cases.bad.response.error+'。可选择内置扫描器后重试。'};
    if(mode==='late'){
      return new Promise(resolve=>{state.late=()=>{
        state.late=null;resolve({...base,templateSlots:clone(capture.cases.old.slots)});
      }});
    }
    return {...base,templateSlots:clone(capture.cases.fresh.slots)};
  }
  case 'asset-vault:list':return {activeVaultId:'fixture-vault',vaults:[{id:'fixture-vault',name:'示例库',dir:root,active:true,exists:true,entryCount:store.entries.length}]};
  case 'asset-vault:get-facets':return {vaultId:'fixture-vault',vaultName:'示例库',vaultDir:root,totalCount:store.entries.length,totalBytes:256,sources:[],virtualFolders:[],smartFolders:[],collections:[],categories:[],tags:[],exts:[],kinds:[],statuses:[],storageModes:[]};
  case 'asset-vault:query-layout':return {vaultId:'fixture-vault',totalCount:store.entries.length,elapsedMs:1,items:store.entries.map(e=>({id:e.id,kind:e.kind,thumbState:'none',aspectRatio:1.33,isDir:false,ext:e.fileMeta.ext,storageMode:e.storageMode,status:'online',rev:e.updatedAt}))};
  case 'asset-vault:fetch-window':return {vaultId:'fixture-vault',entries:clone(store.entries.filter(e=>p.ids.includes(e.id)))};
  case 'asset-vault:ai-get-entry': return {detail:null,stages:[]};
  case 'tracedraw:preview-layout':return new Promise(()=>{}); // no drawing or fake proof in this scan-only test
  }
  if(/^(fs:(move|copy|delete|rename)|tracedraw:batch-generate|asset-vault:(batch-mutate|import|delete)|extension-host:(install|uninstall))/.test(cmd)){
    state.unexpected.push([cmd,p]);throw Error('unexpected write');
  }
  return oldMock.call(this,cmd,p);
};
"""

async def verify(page,out,data):
    checks=[]; geometry={}
    def ok(label,**evidence):
        checks.append({'check':label,**evidence}); print('PASS',label,flush=True)
    async def scanner_calls():return await page.evaluate('window.__scanner.scanCalls')
    async def saves():return await page.evaluate('window.__scanner.saves')
    async def mode(name):await page.evaluate('v=>window.__scanner.next=v',name)
    async def scan_count(n):await page.wait_for_function('n=>window.__scanner.scanCalls.length===n',arg=n)
    async def save_count(n):await page.wait_for_function('n=>window.__scanner.saves.length===n',arg=n)
    async def capture(filename):
        # Headless-only drag-in notice is unrelated. Retain the actual scan error
        # only in the corresponding screenshot; scroll the active scanner into view.
        toasts=page.locator('.fl-toast')
        if 'scan-error' in filename:
            toasts=toasts.filter(has_not_text='外置模板扫描失败')
        for _ in range(8):
            if not await toasts.count(): break
            try: await toasts.first.get_by_role('button',name='关闭通知').click(timeout=500)
            except Exception:
                if await toasts.count(): continue
                break
        current=page.locator('select[aria-label="模板槽位扫描器"]:visible')
        if await current.count()==1:
            await current.scroll_into_view_if_needed()
            box=await current.evaluate("""node=>{
              const rect=node.getBoundingClientRect();let visible={left:Math.max(0,rect.left),top:Math.max(0,rect.top),right:Math.min(innerWidth,rect.right),bottom:Math.min(innerHeight,rect.bottom)};
              for(let p=node.parentElement;p;p=p.parentElement){
                const style=getComputedStyle(p),bounds=p.getBoundingClientRect();
                if(/hidden|auto|scroll|clip/.test(style.overflowX)){visible.left=Math.max(visible.left,bounds.left);visible.right=Math.min(visible.right,bounds.right);}
                if(/hidden|auto|scroll|clip/.test(style.overflowY)){visible.top=Math.max(visible.top,bounds.top);visible.bottom=Math.min(visible.bottom,bounds.bottom);}
              }
              return {width:rect.width,height:rect.height,visibleWidth:Math.max(0,visible.right-visible.left),visibleHeight:Math.max(0,visible.bottom-visible.top)};
            }""")
            geometry[filename]=box
            assert box['width']>=140 and box['height']>=22 and box['visibleWidth']>=box['width']*.85 and box['visibleHeight']>=box['height']*.85, (filename,box)
        await page.screenshot(path=out/filename)
    fresh=data['cases']['fresh']['slots']
    exact_keys='、'.join(s['key'] for s in fresh)
    value=ID+':'+CAP
    root=page.get_by_role('group',name='工作空间',exact=True)
    async def open_workspace(name):await root.get_by_role('button',name=name,exact=True).click()
    picker=lambda:page.locator('select[aria-label="模板槽位扫描器"]:visible')
    scan=lambda:page.get_by_role('button',name='扫描槽位',exact=True)
    viewport=page.locator('.fl-vault-viewport')
    asset=lambda id:viewport.locator('[data-entry-id="'+id+'"]')
    async def open_asset(id='template'):
        await open_workspace('资产库'); await expect(asset(id)).to_be_visible(timeout=20000); await asset(id).click()
    async def check_columns():
        await expect(page.get_by_role('button',name='选择模板 母版 / TPL_桌卡',exact=True)).to_be_visible()
        await page.get_by_role('button',name='选择模板 母版 / TPL_桌卡',exact=True).click()
        table=page.locator('.sc-batch-data')
        await expect(table.get_by_role('columnheader').filter(has_text='姓名')).to_be_visible()
        await expect(table.get_by_label('共用 Logo 素材选择',exact=True)).to_be_visible()
        await expect(table.get_by_text('过期字段',exact=True)).to_have_count(0)
        # Distinct duplicate placeholders stay in stored descriptor list but the
        # typed Studio editing projection offers a single logical field.
        await expect(page.get_by_role('button',name='选择模板 母版 / TPL_展签',exact=True)).to_be_visible()
        await page.get_by_role('button',name='选择模板 母版 / TPL_展签',exact=True).click()
        await expect(table.get_by_text('项目名称',exact=True).last).to_be_visible()
        await expect(table.get_by_text('姓名',exact=True)).to_have_count(0)
        await capture('05-studio-second-group.png')
        await page.get_by_role('button',name='选择模板 母版 / TPL_桌卡',exact=True).click()
        await capture('04-studio-first-group.png')
    async def open_quick():
        await open_workspace('工作室'); await page.get_by_role('tab',name='模板建项',exact=True).click()
        await page.get_by_role('button',name='模板批量生产',exact=True).click()
        await page.get_by_role('button',name='资产库模板',exact=True).click()
        panel=page.locator('.fl-pa-root')
        await expect(panel).to_be_visible()
        await panel.get_by_text('母版.tdraw',exact=True).click()
        await expect(picker()).to_be_visible()

    await open_asset()
    await expect(picker()).to_have_value('')
    await expect(picker().locator('option')).to_have_count(2)
    await expect(picker()).to_contain_text(NAME+'（扩展）')
    await expect(page.get_by_text('TPL_桌卡、过期字段',exact=True)).to_be_visible()
    await capture('01-builtin-default.png')
    await scan().click(); await scan_count(1); await save_count(1)
    assert (await scanner_calls())[0]['p']=={'path':PATH,'scanTemplate':True}
    assert (await saves())[-1]['entries'][0]['templateSlots']==fresh
    await expect(page.get_by_text(exact_keys,exact=True)).to_be_visible()
    ok('默认内置，无外置扫描请求；真实槽位完整保存且资产详细视图刷新')
    await open_asset('cdr')
    await expect(picker()).to_have_count(0)
    await expect(scan()).to_be_visible()
    ok('CDR 保留原有扫描操作，不展示 .tdraw 扩展扫描器')
    await asset('template').click()
    await picker().select_option(value)
    await scan().click(); await scan_count(2); await save_count(2)
    assert (await scanner_calls())[-1]['p']=={'path':PATH,'scanTemplate':True,'templateScanner':{'id':ID,'capabilityId':CAP}}
    assert (await saves())[-1]['entries'][0]['templateSlots']==fresh
    await expect(page.get_by_text(exact_keys,exact=True)).to_be_visible()
    await capture('02-extension-selected.png')
    ok('显式选择已启用独立扩展，IPC 带真实能力 ID；重复槽位/图像/页码/默认值顺序完全保留',slots=fresh)
    before=(await saves())[-1]['entries'][0]
    await mode('bad'); await scan().click(); await scan_count(3); await save_count(3)
    after=(await saves())[-1]['entries'][0]
    assert after['templateSlots']==before['templateSlots'] and after['templateScannedAt']==before['templateScannedAt']
    await expect(page.get_by_text('外置模板扫描失败：',exact=False).first).to_be_visible()
    await expect(page.get_by_text(exact_keys,exact=True)).to_be_visible()
    await capture('03-scan-error-retains-old.png')
    ok('实际 malformed Worker warning 可见；保留上次真实槽位及扫描时间')
    await open_workspace('工作室')
    await page.get_by_role('tab',name='模板建项',exact=True).click()
    await page.get_by_role('button',name='模板批量生产',exact=True).click()
    await check_columns()
    ok('既有工作室直接消费同一资产库槽位：两组变量可见可切换，无额外扫描入口/副本')
    await open_quick()
    await expect(picker()).to_have_value(value)
    await expect(page.locator('.fl-pa-slot-chip')).to_have_count(len(fresh))
    await capture('06-quick-template.png')
    ok('工作室快捷资产库共享选择及扫描后的全部描述符')
    # Start stale scan via quick panel, close it, then start a newer scan in
    # the full asset workspace. The two real surfaces share the archive service.
    await mode('late'); await scan().click(); await scan_count(4)
    await page.get_by_role('button',name='关闭快捷资产库',exact=True).click()
    await open_asset(); await expect(picker()).to_have_value(value)
    await scan().click(); await scan_count(5); await save_count(4)
    await page.evaluate('window.__scanner.late()')
    await page.wait_for_timeout(400)
    assert len(await saves())==4
    assert (await saves())[-1]['entries'][0]['templateSlots']==fresh
    await expect(page.get_by_text(exact_keys,exact=True)).to_be_visible()
    ok('快捷旧扫描晚到不覆盖资产库第二次真实扫描；没有旧请求额外写入')
    # Disable via actual unified settings. Persisted choice falls back safely.
    async def enable(flag):
        await page.get_by_role('button',name='设置',exact=True).click()
        settings=page.get_by_role('dialog',name='设置')
        await settings.get_by_role('tab',name='插件管理',exact=True).click()
        await settings.get_by_role('button',name='已安装扩展',exact=True).click()
        row=settings.locator('[data-extension-id="'+ID+'"]')
        await row.get_by_role('button',name=('启用 ' if flag else '禁用 ')+NAME,exact=True).click()
        if flag:await settings.get_by_role('button',name='确认启用').click()
        await expect(row.get_by_text('已启用' if flag else '已禁用',exact=True)).to_be_visible()
        await settings.get_by_role('button',name='关闭设置').click()
    await enable(False)
    await expect(picker()).to_have_value('')
    await expect(picker().locator('option')).to_have_count(1)
    await expect(page.get_by_text('原扩展不可用，当前使用内置扫描器。')).to_be_visible()
    await capture('07-disabled-fallback.png')
    await scan().click(); await scan_count(6); await save_count(5)
    assert (await scanner_calls())[-1]['p']=={'path':PATH,'scanTemplate':True}
    assert (await saves())[-1]['entries'][0]['templateSlots']==fresh
    ok('真实设置禁用包后，扫描器即时退回内置；请求不携带禁用扩展 ID，已有字段保留')
    await enable(True)
    await expect(picker()).to_have_value(value)
    await expect(picker().locator('option')).to_have_count(2)
    await scan().click(); await scan_count(7); await save_count(6)
    assert (await scanner_calls())[-1]['p']['templateScanner']=={'id':ID,'capabilityId':CAP}
    ok('重新启用独立包后恢复同一身份选择')
    assert not await page.evaluate('window.__scanner.unexpected')
    result={'scope':'Headless Chromium actual FileLane UI/Cordis. Desktop IPC simulated; worker slots and error replay direct protocol 5 capture; no native FileLane host, real storage or document rendering.',
      'workerSha256':data['workerSha256'],'checks':checks,'geometry':geometry,'scans':await scanner_calls(),'saves':len(await saves())}
    (out/'results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--evidence',type=Path,default=EVIDENCE)
    p.add_argument('--worker',type=Path)
    p.add_argument('--package-zip',type=Path)
    p.add_argument('--manifest',type=Path)
    p.add_argument('--capture',type=Path)
    a=p.parse_args()
    if a.package_zip:
        if not a.capture or a.worker or a.manifest:
            p.error('--package-zip requires --capture and excludes --worker/--manifest')
        with zipfile.ZipFile(a.package_zip) as z,tempfile.TemporaryDirectory(prefix='filelane-template-package-') as tmp:
            root=Path(tmp)
            # Only these named, known entries; do not extract any package paths.
            manifest=root/'manifest.json';manifest.write_bytes(z.read('manifest.json'))
            assert json.loads(manifest.read_bytes())['worker']['entry']=='bin/worker.exe'
            worker=root/'worker.exe';worker.write_bytes(z.read('bin/worker.exe'))
            capture(worker,manifest,a.capture,digest(a.package_zip.read_bytes()))
        a.evidence=a.capture
    elif a.worker:
        if not a.manifest or not a.capture:p.error('--worker requires --manifest and --capture')
        capture(a.worker,a.manifest,a.capture);a.evidence=a.capture
    data=load(a.evidence)
    bridge=BRIDGE.replace('__TEST_DATA__',json.dumps(data,ensure_ascii=True))
    asyncio.run(run_browser(bridge,lambda page,out:verify(page,out,data),'filelane-template-scanner-ui-'))
