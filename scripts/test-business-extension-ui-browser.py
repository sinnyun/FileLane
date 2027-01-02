"""Migration M1-B/M2 UI acceptance. Headless Chromium, real FileLane UI and Cordis.

The IPC replies replay captured report payloads from actual Windows Worker runs.
No user project, registry, asset library, native disk operation or real package
installation is touched by the browser. Use --evidence for another capture.
"""
import argparse
import asyncio
import hashlib
import json
import runpy
from pathlib import Path

from playwright.async_api import expect

HERE = Path(__file__).resolve().parent
run_browser = runpy.run_path(str(HERE / "test-asset-context-menu-browser.py"))["main"]
DEFAULT_EVIDENCE = HERE.parent / "docs/architecture/business-extension-ui-evidence/worker-reports.json"
EXPECTED = {
    "io.filelane.extensions.print-dimensions": ("print-dimensions", "print-dimensions-batch"),
    "io.filelane.extensions.image-metadata": ("image-metadata", "image-metadata-batch"),
}
ROOT = "D:/filelane-migration-fixtures"

def read_fixture(path):
    raw = path.read_bytes()
    fixture = json.loads(raw.decode("utf-8-sig"))
    packages = fixture["packages"]
    # The independent extension repository captures raw V2 envelopes. Replay
    # their report data byte-for-byte at the field level, without regenerating.
    if fixture.get("source"):
        fixture["provenance"]={"source":fixture["source"],"sha256":hashlib.sha256(raw).hexdigest()}
        for p in packages:
            for kind in ("inspector","tool"):
                envelope=p["sample"][kind]
                assert envelope["ok"] is True
                p["sample"][kind]=envelope["report"]
            if p.get("batch"):
                envelope=p["batch"]["report"]
                assert envelope["ok"] is True
                p["batch"]["report"]=envelope["report"]
            if p.get("error"):
                envelope=p["error"]["response"]
                assert envelope["ok"] is False
                p["error"]["error"]=envelope["error"]
    assert {p["manifest"]["id"] for p in packages} == set(EXPECTED)
    for p in packages:
        m = p["manifest"]
        assert m["worker"]["protocolVersion"] == 2
        inspector, tool = EXPECTED[m["id"]]
        assert any(c["kind"] == "inspector" and c["id"] == inspector for c in m["capabilities"])
        assert any(c["kind"] == "tool" and c["id"] == tool for c in m["capabilities"])
        for report in (p["sample"]["inspector"], p["sample"]["tool"]):
            assert isinstance(report["fields"], list) and report["fields"]
            assert isinstance(report.get("summary"), (str, type(None)))
    return fixture

BRIDGE_TEMPLATE = r"""
const oldMock=BridgeService.prototype.invokeMock;
const packages=__MIGRATION_FIXTURE__.packages;
const records=packages.map(pkg=>({manifest:pkg.manifest,enabled:true,active:true}));
const root='D:/filelane-migration-fixtures';
const fixtureNames=packages.map(pkg=>pkg.sample.name);
const normalized=p=>String(p||'').replaceAll(String.fromCharCode(92),'/').toLowerCase();
const nameOf=p=>String(p).replaceAll(String.fromCharCode(92),'/').split('/').at(-1);
const cap=(pkg,kind)=>pkg.manifest.capabilities.find(c=>c.kind===kind);
const matches=(pkg,path)=>cap(pkg,'inspector').extensions.includes(String(path).split('.').at(-1).toLowerCase());
const mainEntries=packages.map((pkg,i)=>({id:'fixture'+i,kind:'asset',title:pkg.sample.name,sourcePath:root+'/'+pkg.sample.name,
 category:'fixture',tags:[],storageMode:'indexed',diskIdentity:{status:'online'},fileMeta:{ext:pkg.sample.name.split('.').at(-1),sizeBytes:pkg.sample.size||256,thumbState:'none'},createdAt:'1',updatedAt:'1'}));
const entries=[...mainEntries,{...mainEntries[0],id:'offline',title:'归档离线-'+mainEntries[0].title,sourcePath:root+'/归档离线-'+mainEntries[0].title,diskIdentity:{status:'offline'}}];
const browserEntries=[...mainEntries];
packages.forEach((pkg,i)=>{
 const extra=[...(pkg.batch?.names||[]),...(pkg.error?[pkg.error.name]:[])].filter(name=>!fixtureNames.includes(name));
 [...new Set(extra)].forEach((name,j)=>browserEntries.push({...mainEntries[i],
   id:'extra-'+i+'-'+j,title:name,sourcePath:root+'/'+name,
   fileMeta:{...mainEntries[i].fileMeta,ext:name.split('.').at(-1),sizeBytes:pkg.error?.name===name?pkg.error.size||16:256}}));
});
const snapshots=window.__migration={calls:[],unexpected:[],records};
const active=id=>records.find(r=>r.manifest.id===id&&r.enabled&&r.active);
BridgeService.prototype.isTauri=()=>true;
BridgeService.prototype.startEventBridge=async()=>()=>{};
BridgeService.prototype.invoke=async function(cmd,p){
 const m=window.__migration;
 m.calls.push([cmd,p]);
 switch(cmd){
 case 'extension-host:list':return {extensions:records};
 case 'extension-host:catalog':return {repositoryUrl:'https://github.com/sinnyun/FileLane-Extensions',checkedAt:Date.now(),stale:false,extensions:[]};
 case 'extension-host:set-enabled': {
   const record=records.find(r=>r.manifest.id===p.id);
   if(!record)throw Error('unknown fixture package');
   record.enabled=p.enabled;record.active=p.enabled;return {...record};
 }
 case 'extension-host:inspect':{
   const pkg=packages.find(value=>matches(value,p.path)&&active(value.manifest.id));
   if(!pkg)return {groups:[]};
   const name=nameOf(p.path);
   if(pkg.error?.name===name)return {groups:[{extensionId:pkg.manifest.id,capabilityId:cap(pkg,'inspector').id,label:cap(pkg,'inspector').label,error:pkg.error.error}]};
   if(name!==pkg.sample.name){
      m.unexpected.push([cmd,p]);throw Error('unsupported fixture inspector target');
   }
   return {groups:[{extensionId:pkg.manifest.id,capabilityId:cap(pkg,'inspector').id,label:cap(pkg,'inspector').label,
     report:pkg.sample.inspector,cached:false}]};
 }
 case 'extension-host:run-tool': {
   const pkg=packages.find(value=>value.manifest.id===p.id&&active(value.manifest.id)&&cap(value,'tool').id===p.capabilityId);
   if(!pkg){m.unexpected.push([cmd,p]);throw Error('unexpected fixture tool owner');}
   const names=p.paths.map(nameOf);
   let report;
   if(names.length===1&&names[0]===pkg.sample.name)report=pkg.sample.tool;
   else if(names.length===1&&names[0]===pkg.error?.name)throw Error(pkg.error.error);
   else if(pkg.batch&&JSON.stringify(names)===JSON.stringify(pkg.batch.names))report=pkg.batch.report;
   else {m.unexpected.push([cmd,p]);throw Error('no matching captured report for ordered selection');}
   return {extensionId:p.id,capabilityId:p.capabilityId,label:cap(pkg,'tool').label,report};
 }
 case 'extension-host:cancel-task':return {cancelled:true};
 case 'extension-host:list-background':return {jobs:[]};
 case 'asset-vault:list':return {activeVaultId:'v',vaults:[{id:'v',name:'只读验证资产库',dir:root+'/vault',active:true,exists:true,entryCount:entries.length}]};
 case 'asset-vault:get-facets':return {vaultId:'v',vaultName:'只读验证资产库',vaultDir:root+'/vault',totalCount:entries.length,totalBytes:1200,sources:[],virtualFolders:[],smartFolders:[],collections:[],categories:[],tags:[],exts:[],kinds:[],statuses:[],storageModes:[]};
 case 'asset-vault:query-layout':return {vaultId:'v',totalCount:entries.length,elapsedMs:1,items:entries.map(e=>({id:e.id,kind:e.kind,thumbState:'none',aspectRatio:1.8,isDir:false,ext:e.fileMeta.ext,storageMode:e.storageMode,status:e.diskIdentity.status,rev:e.updatedAt}))};
 case 'asset-vault:fetch-window':return {vaultId:'v',entries:entries.filter(e=>p.ids.includes(e.id))};
 case 'asset-vault:ai-get-entry':return {detail:null,stages:[]};
 case 'public-archive:load':return {store:{version:2,storageDir:root+'/vault',entries,updatedAt:'1'}};
 case 'fs:list-children': {
   const files=normalized(p.parentPath)===normalized(root)?browserEntries:[];
   return {parentPath:p.parentPath,entries:files.map(e=>({id:e.id,path:e.sourcePath,name:e.title,kind:'file',size:e.fileMeta.sizeBytes,mtimeMs:1,mimeType:null})),totalCount:files.length,directFolderCount:0,directFileCount:files.length,totalRecursiveCount:files.length};
 }
 case 'host:open-workspace':
   if(p.path.endsWith('.v2'))throw Error('WORKSPACE_NOT_FOUND');
   return {version:1,name:'专业格式能力项目',rootPath:root,viewport:{x:0,y:0,zoom:1,width:900,height:600,bounds:{minX:0,minY:0,maxX:900,maxY:600}},
     items:mainEntries.map((e,i)=>({id:'format-node-'+i,kind:'file',title:e.title,sourcePath:e.sourcePath,archiveSource:null,mimeType:'image/'+(e.title.endsWith('png')?'png':'jpeg'),
       position:{x:90+i*310,y:130},size:{width:220,height:160},rotation:0,zIndex:i+1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{size:e.fileMeta.sizeBytes,mtimeMs:1}})),
     relations:[],savedAt:'2026-12-31T00:00:00Z'};
 case 'shell:build-menu':return {supported:false,sessionId:null,items:[]};
 }
 return oldMock.call(this,cmd,p);
};
"""

def verify_page(fixture):
    packages = fixture["packages"]
    pkgs = [dict(manifest=p["manifest"], sample=p["sample"], id=p["manifest"]["id"],
       inspector=EXPECTED[p["manifest"]["id"]][0], tool=EXPECTED[p["manifest"]["id"]][1],
       batch=p.get("batch"), error=p.get("error")) for p in packages]
    ids = {pkg["id"] + ":" + pkg["tool"] for pkg in pkgs}
    async def verify(page, out):
        checks=[]
        def ok(label, **details):
            checks.append(dict(check=label, **details))
            (out/"results.json").write_text(json.dumps({
                "scope":"headless scaffold only" if str(fixture.get("provenance")).startswith("SYNTHETIC") else "actual headless Chromium UI, simulated bridge replays captured Worker reports",
                "fixtureProvenance":fixture.get("provenance"),"checks":checks,
            },ensure_ascii=False,indent=2),encoding="utf-8")
            print("PASS",label,flush=True)
        async def calls(cmd):
            return await page.evaluate("cmd=>window.__migration.calls.filter(x=>x[0]===cmd).map(x=>x[1])",cmd)
        async def capture(name):
            # Real Tauri external-drop listener is intentionally unavailable in
            # the headless browser; dismiss only its known, unrelated warning.
            toast=page.locator(".fl-toast").filter(has_text="未能连接 Windows 文件拖入")
            if await toast.count() and await toast.first.is_visible():
                await toast.first.get_by_role("button",name="关闭通知").click()
            await page.screenshot(path=out/name)
        async def seed():
            project={'id':'migration-project','name':'专业格式能力项目','rootPath':ROOT,
                'workspaceFilePath':ROOT+'/.filelane/project.json','createdAt':'1','lastOpenedAt':'1'}
            lib_project_path=ROOT+'/library-demo'
            lib={'name':'专业格式验证库','path':ROOT,'projects':[{
                'name':'专业格式验证项目','path':lib_project_path,
                'files':[dict(relPath=p["sample"]["name"],size=p["sample"].get("size",256),mtimeMs=1,offline=False) for p in pkgs]+[
                    dict(relPath='归档离线-'+pkgs[0]["sample"]["name"],size=256,mtimeMs=1,offline=True)],
                'cover':'','originalCover':'','coverFile':'','fileTags':{},'searches':[],
                'projectType':'只读测试','summary':'合成 UI 验收，不访问真正目录','tags':[],'checked':'','scanned':1,'hasFolioMeta':True,
            }]}
            await page.evaluate("""async data=>{
                if(window.__TAURI_INTERNALS__)throw Error('not isolated');
                const lib=data.lib;
                const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('keyval-store',1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('keyval'))r.result.createObjectStore('keyval')};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
                await new Promise((resolve,reject)=>{const tx=db.transaction('keyval','readwrite');tx.objectStore('keyval').put({libs:[lib]},'filelane.library.v1');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});db.close();
                localStorage.setItem('filelane.library.location',JSON.stringify({library:lib.path,selected:lib.projects[0].path,detail:true}));
                localStorage.setItem('filelane:projects:v1',JSON.stringify([data.project]));
            }""", {"lib":lib,"project":project})
            await page.reload(wait_until="domcontentloaded")
        await seed()
        nav=page.get_by_role("group",name="工作空间",exact=True)
        browser=page.get_by_test_id("bw-pane-left")
        canvas=page.get_by_test_id("rf-workspace")
        vault=page.locator(".fl-vault-viewport:visible")
        library=page.locator(".fl-library:visible")
        menu=page.get_by_test_id("browser-context-menu")
        dialog=page.get_by_role("dialog",name="文件工具")
        reports=page.locator("[data-extension-tool-report]")
        all_inspectors=page.locator("[data-extension-inspector]:visible")

        async def open_workspace(name):
            await nav.get_by_role("button",name=name,exact=True).click()
            if name=="浏览":
                await expect(browser).to_be_visible()
                if not await browser.get_by_text(pkgs[0]["sample"]["name"],exact=True).first.is_visible():
                    await browser.locator(".fl-fb-scroll").focus()
                    await page.keyboard.press("Control+l")
                    address=browser.get_by_label("地址栏路径")
                    if not await address.is_visible():
                        crumb=browser.locator(".fl-fb-crumb-box").first
                        box=await crumb.bounding_box()
                        await crumb.click(position={"x":box["width"]-6,"y":box["height"]/2})
                    await address.fill(ROOT); await address.press("Enter")
                await expect(browser.get_by_text(pkgs[0]["sample"]["name"],exact=True).first).to_be_visible()
            elif name=="项目":
                if not await canvas.is_visible():
                    await page.locator(".fl-project-home").get_by_text("专业格式能力项目",exact=True).first.click()
                await expect(canvas).to_be_visible(timeout=25000)
            elif name=="资产库":
                await expect(vault).to_be_visible(timeout=20000)
            elif name=="项目库":
                await expect(library).to_be_visible(timeout=20000)

        def target(workspace,i):
            pkg=pkgs[i]; name=pkg["sample"]["name"]
            if workspace=="浏览":return browser.get_by_text(name,exact=True).first
            if workspace=="项目":return canvas.locator('.react-flow__node[data-id="format-node-'+str(i)+'"]')
            if workspace=="资产库":return vault.locator('[data-entry-id="fixture'+str(i)+'"]')
            return library.get_by_text(name,exact=True).first
        def expected_path(workspace,pkg):
            return ROOT+("/library-demo/" if workspace=="项目库" else "/")+pkg["sample"]["name"]
        async def displayed_report(outlet,report):
            box=outlet.locator(".fl-extension-report")
            await expect(box).to_be_visible()
            if report.get("summary"): await expect(box.locator("p")).to_have_text(report["summary"])
            expected=await page.evaluate("""fields=>fields.map(f=>[f.label,(f.value===null?'—':String(f.value))+(f.unit?' '+f.unit:'')])""",report["fields"])
            actual=await box.locator("dl > div").evaluate_all("""nodes=>nodes.map(e=>[e.querySelector('dt').textContent.trim(),e.querySelector('dd').textContent.trim()])""")
            assert actual==expected,(actual,expected)
        async def inspector(workspace,i,shot=None):
            pkg=pkgs[i]
            item=target(workspace,i)
            await item.click()
            slot=page.locator('[data-extension-inspector-provider="'+pkg["id"]+":"+pkg["inspector"]+'"]:visible')
            await expect(all_inspectors).to_have_count(1)
            await all_inspectors.scroll_into_view_if_needed()
            await expect(slot).to_be_visible()
            await displayed_report(slot,pkg["sample"]["inspector"])
            assert expected_path(workspace,pkg).lower()==(await calls("extension-host:inspect"))[-1]["path"].replace(chr(92),"/").lower()
            if shot: await capture(shot)
        async def contributed_ids(scope):
            return set(await scope.locator("[data-extension-tool]").evaluate_all("(nodes)=>nodes.map(e=>e.dataset.extensionTool)")) & ids
        async def show_report(workspace,pkg,before,shot=None,report=None,paths=None):
            expected=pkg["id"]+":"+pkg["tool"]
            await expect(reports).to_have_count(1)
            await expect(reports).to_have_attribute("data-extension-tool-report",expected)
            await expect(reports.get_by_text("执行完成",exact=True)).to_be_visible()
            await displayed_report(reports,report if report is not None else pkg["sample"]["tool"])
            run=(await calls("extension-host:run-tool"))
            assert len(run)==before+1,run
            assert run[-1]["id"]==pkg["id"] and run[-1]["capabilityId"]==pkg["tool"]
            expected_paths=paths if paths is not None else [expected_path(workspace,pkg)]
            assert [p.replace(chr(92),"/").lower() for p in run[-1]["paths"]]==[p.lower() for p in expected_paths]
            if shot: await capture(shot)
            await page.get_by_role("button",name="关闭扩展工具报告").click()
            await expect(reports).to_have_count(0)
        async def open_tools(workspace,i,use_panel):
            pkg=pkgs[i]; item=target(workspace,i)
            if workspace=="项目库":
                await item.click()
                await library.locator(".lib-file-primary-actions summary").filter(has_text="更多操作").click()
                return page.locator('[data-extension-tool="'+pkg["id"]+":"+pkg["tool"]+'"]:visible')
            if use_panel:
                await item.click()
                await page.get_by_role("button",name="文件工具",exact=True).click()
                await expect(dialog).to_be_visible()
                assert await contributed_ids(dialog)=={pkg["id"]+":"+pkg["tool"]}
                return dialog.locator('[data-extension-tool="'+pkg["id"]+":"+pkg["tool"]+'"]')
            await item.click(button="right")
            await expect(menu).to_be_visible()
            assert await contributed_ids(menu)=={pkg["id"]+":"+pkg["tool"]}
            return menu.locator('[data-extension-tool="'+pkg["id"]+":"+pkg["tool"]+'"]')
        async def run_tool(workspace,i,use_panel,shot):
            pkg=pkgs[i]
            before=len(await calls("extension-host:run-tool"))
            action=await open_tools(workspace,i,use_panel)
            await expect(action).to_be_visible()
            await expect(action).to_have_count(1)
            await action.click()
            await show_report(workspace,pkg,before,shot)
        for w,tag in [("浏览","browser"),("项目","canvas"),("资产库","asset"),("项目库","library")]:
            await open_workspace(w)
            for i,pkg in enumerate(pkgs):
                await inspector(w,i,tag+"-"+str(i)+"-inspector.png")
                await run_tool(w,i,use_panel=(w in ("浏览","项目") and i==0),shot=tag+"-"+str(i)+"-report.png")
            ok(w+"：两包各使用现有属性检查器和工具报告，字段/单位与实际报告数据一致",tools=2)

        # Project-library offline entries must not start an implicit extraction.
        offline=library.get_by_text("归档离线-"+pkgs[0]["sample"]["name"],exact=True).first
        await offline.click()
        await expect(all_inspectors).to_have_count(0)
        await library.locator(".lib-file-primary-actions summary").filter(has_text="更多操作").click()
        assert not (set(await page.locator("[data-extension-tool]:visible").evaluate_all("(nodes)=>nodes.map(e=>e.dataset.extensionTool)")) & ids)
        await page.keyboard.press("Escape")
        ok("项目库离线归档不呈现扩展工具或检查器")

        await open_workspace("浏览")
        batch_count=0
        failure_count=0
        for index,pkg in enumerate(pkgs):
            if pkg["batch"]:
                batch=pkg["batch"]
                assert batch["names"][0]==pkg["sample"]["name"], "fixture must place common sample first"
                main=browser.get_by_text(batch["names"][0],exact=True).first
                await main.click()
                for name in batch["names"][1:]:
                    await browser.get_by_text(name,exact=True).first.click(modifiers=["Control"])
                await browser.get_by_text(batch["names"][-1],exact=True).first.click(button="right")
                assert await contributed_ids(menu)=={pkg["id"]+":"+pkg["tool"]}
                before=len(await calls("extension-host:run-tool"))
                await menu.locator('[data-extension-tool="'+pkg["id"]+":"+pkg["tool"]+'"]').click()
                await show_report("浏览",pkg,before,"browser-"+str(index)+"-batch.png",report=batch["report"],paths=[ROOT+"/"+name for name in batch["names"]])
                batch_count+=1
                ok("浏览 "+pkg["manifest"]["name"]+" 完整同类多选回放实测批量报告",names=batch["names"])
            if pkg["error"]:
                error=pkg["error"]; name=error["name"]
                bad=browser.get_by_text(name,exact=True).first
                await bad.click()
                await expect(all_inspectors).to_have_count(1)
                await all_inspectors.scroll_into_view_if_needed()
                await expect(all_inspectors.get_by_role("alert")).to_contain_text(error["error"])
                assert not await all_inspectors.locator(".fl-extension-report").count()
                await bad.click(button="right")
                await expect(menu).to_be_visible()
                before=len(await calls("extension-host:run-tool"))
                await menu.locator('[data-extension-tool="'+pkg["id"]+":"+pkg["tool"]+'"]').click()
                await expect(reports.get_by_role("alert")).to_contain_text(error["error"])
                assert not await reports.locator(".fl-extension-report").count()
                assert len(await calls("extension-host:run-tool"))==before+1
                await capture("browser-"+str(index)+"-corrupt.png")
                await page.get_by_role("button",name="关闭扩展工具报告").click()
                await expect(reports).to_have_count(0)
                failure_count+=1
                ok("损坏 "+pkg["manifest"]["name"]+" 输入保留真实错误，检查器与工具均不绘制虚假报告",name=name)
        await target("浏览",0).click(); await target("浏览",1).click(modifiers=["Control"])
        await target("浏览",1).click(button="right")
        assert not await contributed_ids(menu)
        await page.keyboard.press("Escape")
        await page.get_by_role("button",name="文件工具",exact=True).click()
        assert not await contributed_ids(dialog)
        await dialog.get_by_role("button",name="关闭文件工具").click()
        await expect(all_inspectors).to_have_count(0)
        ok("浏览混选 PNG 与 JPEG，两个只允本格式的批量工具都不会执行子集")

        await open_workspace("资产库")
        await target("资产库",0).click()
        asset_offline=vault.locator('[data-entry-id="offline"]')
        await asset_offline.click(modifiers=["Control"])
        await asset_offline.click(button="right")
        assert not await contributed_ids(menu)
        await page.keyboard.press("Escape")
        ok("资产库混选在线与离线资源，不调用独立包")

        async def setting_toggle(pkg,enabled):
            await page.get_by_role("button",name="设置",exact=True).click()
            settings=page.get_by_role("dialog",name="设置")
            await settings.get_by_role("tab",name="插件管理",exact=True).click()
            await settings.get_by_role("button",name="已安装扩展",exact=True).click()
            row=settings.locator('[data-extension-id="'+pkg["id"]+'"]')
            await row.get_by_role("button",name=("启用 " if enabled else "禁用 ")+pkg["manifest"]["name"],exact=True).click()
            if enabled: await settings.get_by_role("button",name="确认启用").click()
            await expect(row.get_by_text("已启用" if enabled else "已禁用",exact=True)).to_be_visible()
            await settings.get_by_role("button",name="关闭设置").click()
            assert (await calls("extension-host:set-enabled"))[-1]=={"id":pkg["id"],"enabled":enabled}

        await setting_toggle(pkgs[0],False)
        await expect(page.locator('[data-extension-inspector-provider^="'+pkgs[0]["id"]+':"]:visible')).to_have_count(0)
        # Verify the unrelated package remains callable, then disable it too.
        await inspector("资产库",1)
        await setting_toggle(pkgs[1],False)
        baseline_runs=len(await calls("extension-host:run-tool"))
        baseline_inspects=len(await calls("extension-host:inspect"))
        for w in ("浏览","项目","资产库","项目库"):
            await open_workspace(w)
            for i,pkg in enumerate(pkgs):
                await target(w,i).click()
                await expect(all_inspectors).to_have_count(0)
                if w=="项目库":
                    await library.locator(".lib-file-primary-actions summary").filter(has_text="更多操作").click()
                    assert not (set(await page.locator("[data-extension-tool]:visible").evaluate_all("(nodes)=>nodes.map(e=>e.dataset.extensionTool)")) & ids)
                else:
                    await target(w,i).click(button="right")
                    assert not await contributed_ids(menu)
                    if w=="浏览" and i==0: await capture("disabled-browser-menu.png")
                await page.keyboard.press("Escape")
        assert len(await calls("extension-host:run-tool"))==baseline_runs
        assert len(await calls("extension-host:inspect"))==baseline_inspects
        ok("双包停用后四工作区无报告/检查器残留或调用；单包停用不影响另一个")

        for pkg in pkgs: await setting_toggle(pkg,True)
        await open_workspace("项目")
        await inspector("项目",0)
        await run_tool("项目",0,False,"canvas-restored-report.png")
        task=page.locator('[data-testid="task-panel"]:visible')
        await expect(task).to_have_count(1)
        toggle=task.locator(".fl-task-panel-toggle")
        if await toggle.get_attribute("aria-expanded")=="false": await toggle.click()
        rows=task.locator('[data-task-id^="extension-tool-"]')
        await expect(rows).to_have_count(9+batch_count+failure_count)
        statuses=await rows.evaluate_all("(nodes)=>nodes.map(e=>e.dataset.taskStatus)")
        assert statuses.count("completed")==9+batch_count
        # Failed fixture operations are separate terminal records, not false completions.
        assert statuses.count("failed")==failure_count
        await capture("task-history.png")
        ok("启用恢复现有入口；所有显式工具请求只产生一条对应任务记录",completed=9+batch_count,failed=failure_count)
        assert not await page.evaluate("window.__migration.unexpected")
        for cmd in ("fs:move-entry","fs:delete-entries","fs:rename-entry","fs:copy-entry","extension-host:configure-background","extension-host:run-background"):
            assert not await calls(cmd),cmd
        assert all(a.get("action") in ("status","lockStatus","mounts","inspect","stats","mountStatus","mountInfos") for a in await calls("library:archive"))
        ok("只读 UI 无磁盘写入/自动后台任务/归档检出")
    return verify

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--evidence",type=Path,default=DEFAULT_EVIDENCE)
    args=parser.parse_args()
    fixture=read_fixture(args.evidence)
    bridge=BRIDGE_TEMPLATE.replace("__MIGRATION_FIXTURE__",json.dumps(fixture,ensure_ascii=False))
    asyncio.run(run_browser(bridge,verify_page(fixture),"filelane-migration-formats-"))
