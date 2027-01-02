"""Real Tauri/WebView2 Studio acceptance, called by test-architecture-real-app.py.

An existing private app, local synthetic sources and actual native IPC only.
No mock Bridge, no TraceDraw/CDR process or user storage. The runner owns CDP
and private desktop lifetime. Passing through the real import IPC only seeds
fixtures (Windows file pickers are deliberately not automated here).
"""
from __future__ import annotations

import asyncio
import base64
import io
import gzip
import hashlib
import zipfile
import json
import random
import re
import shutil
import time
import tempfile
import uuid
from pathlib import Path

from playwright.async_api import expect

HERE = Path(__file__).resolve().parent
WORKER_ID = "io.filelane.extensions.tdraw-template-scan"
SCANNER = WORKER_ID + ":tdraw_scan"
WORKER_NAME = "TraceDraw 模板变量扫描"
ZIP = HERE.parent.parent / "FileLane-Extensions/dist/tdraw-template-scan/io.filelane.extensions.tdraw-template-scan-1.0.0-windows-x86_64.zip"
MOTHER = HERE / "fixtures/studio/triangle-desk-card-A4.tdraw"
PROJECT_TITLE = "架构验收合成项目"
TITLE = "验收三角桌卡"
LOGO_TITLE = "验收专用图案"
SECOND_TITLE = "验收库存标签"
GROUP = "TPL_三角桌卡_A4"
SECOND_GROUP = "TPL_库存标签_A4"
BATCH = "架构真实批量拼版"
PERSONS = [("林知远", "验收部门甲"), ("周清和", "验收部门乙")]
MEETING = "架构阶段验收会议"


def assert_private(path, root):
    path = Path(path).resolve()
    assert path != root and root in path.parents, "Refusing non-private path"
    return path


def descendants(shape):
    yield shape
    for child in shape["kind"].get("children") or []:
        yield from descendants(child)


def tree_shape_names(document):
    return [shape["name"] for page in document["pages"] for layer in page["layers"]
            for top in layer["shapes"] for shape in descendants(top)]


def load_tdraw(path):
    raw = path.read_bytes()
    return json.loads(gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw)


def second_template(destination):
    doc = load_tdraw(MOTHER)
    mapping = {
        GROUP: SECOND_GROUP, "$会议名称": "$仓库编号", "$人物姓名": "$货架位置",
        "$人物公司": "$物料型号", "@image:Logo": "@image:实拍图片",
    }
    for page in doc["pages"]:
        for layer in page["layers"]:
            for top in layer["shapes"]:
                for shape in descendants(top):
                    if shape["name"] in mapping:
                        shape["name"] = mapping[shape["name"]]
    names = tree_shape_names(doc)
    assert SECOND_GROUP in names and "$货架位置" in names and GROUP not in names
    doc["title"] = SECOND_TITLE
    destination.write_bytes(gzip.compress(json.dumps(doc,ensure_ascii=False,separators=(",",":")).encode("utf8"),mtime=0))


def verify_pdf(path, n):
    import fitz  # independent PDF decoder of the actual exported file
    with fitz.open(path) as pdf:
        assert pdf.page_count == n
        dimensions = [tuple(page.rect)[2:] for page in pdf]
        assert all(abs(w-1190.55)<1.0 and abs(h-841.89)<1.0 for w,h in dimensions), dimensions
        # More than a header check: each page must contain a decodable image.
        for page in pdf:
            assert page.get_images(full=True)
            pix = page.get_pixmap(matrix=fitz.Matrix(.1,.1))
            assert pix.width > 50 and len(set(pix.samples)) > 3
    return {"actualPages": n, "actualBytes": path.stat().st_size, "pageSizePt": list(dimensions[0])}


def verify_batch(path):
    from PIL import Image
    doc = load_tdraw(path)
    [sheet] = doc["pages"]
    [layer] = sheet["layers"]
    cards = layer["shapes"]
    assert len(cards)==2
    assert sheet["size"] == {"width":445.0,"height":317.0}, sheet["size"]
    seen = set()
    logo_refs=set()
    for card, (person, company) in zip(cards, PERSONS):
        assert card["kind"]["type"]=="group"
        shapes = list(descendants(card))
        for item in shapes:
            assert item["id"] not in seen, item["id"]
            seen.add(item["id"])
        for key, text in (("$人物姓名",person),("$人物公司",company),("$会议名称",MEETING)):
            actual = ["".join(s["text"] for s in item["kind"]["spans"])
                      for item in shapes if item["name"]==key]
            assert actual==[text,text], (key,actual)
        logos=[item["kind"] for item in shapes if item["name"]=="@image:Logo"]
        assert len(logos)==2
        for logo in logos:
            ref=logo["png"]
            assert logo["type"]=="bitmap" and ref.startswith("blob:")
            logo_refs.add(ref)
            raw=base64.b64decode(doc["blobs"][int(ref[5:])],validate=True)
            with Image.open(io.BytesIO(raw)) as img:
                assert img.size==(128,96)
                assert img.convert("RGB").getpixel((3,3))==(18,166,121)
                assert img.convert("RGB").getpixel((64,48))==(240,92,51)
        [frame] = [shape for shape in shapes if shape["name"] == "LF_BATCH_FRAME"]
        assert frame["kind"]["rect"] == {"x0":0,"y0":0,"x1":210,"y1":297}
    assert len(logo_refs)==1
    a,b = cards
    assert a["transform"] != b["transform"] and abs(a["transform"][4]-b["transform"][4])==215
    return {"actualSheets":1,"actualCards":2,"editableShapeIds":len(seen),"sizeMm":[445,317],"imageSlotsVerified":4,"distinctEmbeddedLogoBlobs":len(logo_refs)}


async def exercise(page, root, report, api, *, only_pdf=False):
    module_dir = Path(root).resolve(strict=True)
    root = module_dir.parent
    assert module_dir.name=="studio-cases" and root.name.startswith("filelane-architecture-acceptance-")
    info=await api.native_ipc(page,"host:get-info")
    for field in ("configDir","cacheDir"):
        assert_private(info[field],root)
    scratch=Path(tempfile.mkdtemp(prefix="studio-fixtures-",dir=module_dir)).resolve()
    shots=module_dir/"screenshots"
    shots.mkdir(exist_ok=True)
    def btn(name): return page.get_by_role("button",name=name,exact=True)
    def field(name): return page.get_by_label(name,exact=True)
    async def shot(name):
        await page.screenshot(path=str(shots/("studio-"+name+".png")),timeout=12000)
    async def case(label, fn):
        async def wrapped():
            try: return await fn()
            except Exception:
                try: await shot("failed-"+label)
                except Exception: pass
                raise
        before=len(report["checks"])
        await api.safe_case(report,"studio-"+label,wrapped)
        assert len(report["checks"])==before+1
        return report["checks"][-1]["status"]=="pass"
    async def wait_value(fn, predicate, timeout=25):
        expiry=time.monotonic()+timeout
        value=None
        while time.monotonic()<expiry:
            value=await fn()
            if predicate(value): return value
            await asyncio.sleep(.20)
        raise AssertionError("Actual native state did not settle: "+str(value)[:500])
    async def click_project():
        await api.switch(page,"项目")
        current=page.get_by_role("tab",name=project_title,exact=True)
        if await current.count():
            await current.click()
        else:
            home=page.get_by_test_id("project-home-view")
            if not await home.is_visible():
                await page.get_by_role("tab",name="项目主页",exact=True).click()
            await home.get_by_text(project_title,exact=True).first.click()
        await page.locator(".react-flow").first.wait_for(state="visible",timeout=20000)
    # An independent synthetic project prevents a previous test's canvas state
    # from influencing the Studio results. Seeding only the private project list
    # is identical to the runner's bootstrap; opening is still through the UI.
    project_title=PROJECT_TITLE+"-工作室-"+uuid.uuid4().hex[:6]
    project=assert_private(scratch/"project",root)
    (project/".filelane").mkdir(parents=True)
    document=project/".filelane/project.json"
    stamp="2027-01-02T00:00:00Z"
    api.dump(document,dict(version=1,name=project_title,rootPath=str(project),viewport=dict(x=0,y=0,zoom=1,
        width=1280,height=840,bounds=dict(minX=0,minY=0,maxX=1280,maxY=840)),items=[],relations=[],savedAt=stamp))
    record=dict(id="studio-"+uuid.uuid4().hex,name=project_title,rootPath=str(project),workspaceFilePath=str(document),
        createdAt=stamp,lastOpenedAt=stamp)
    old_projects=await page.evaluate("JSON.parse(localStorage.getItem('filelane:projects:v1') || '[]')")
    for row in old_projects: assert_private(row["rootPath"],root)
    await page.evaluate("rows=>localStorage.setItem('filelane:projects:v1',JSON.stringify(rows))",[*old_projects,record])
    await page.reload(wait_until="domcontentloaded")
    await page.locator(".fl-main-window").wait_for(state="visible",timeout=40000)
    proposal=project/"导图"
    proposal.mkdir(exist_ok=False)
    output=project/"验收-PDF-输出"
    pdf_name="架构审阅验收"
    sources={}
    noise=random.Random(53920)
    from PIL import Image
    for letter in "ABCDEF":
        source=proposal/("审阅画面"+letter+".png")
        Image.frombytes("RGB",(768,768),noise.randbytes(768*768*3)).save(source)
        sources[source]=api.sha(source)
    relocated=scratch/"deliberately-moved.png"
    absent=proposal/"审阅画面F.png"

    async def pdf_case():
        await click_project()
        # The real analyzer consumes disk/index; no snapshot injection.
        expected={p.name for p in sources}
        def proposal_names(snapshot):
            return {Path(e["relPath"]).name for e in snapshot["files"]
                    if e["stage"]=="proposal" and not e.get("isNoise") and not e.get("isBackup")}
        snapshot=await wait_value(lambda:api.native_ipc(page,"intel:analyze-project",{"rootPath":str(project)}),
            lambda s: expected <= proposal_names(s),timeout=25)
        await api.switch(page,"工作室")
        await expect(page.locator(".fl-studio-project-chip")).to_have_attribute("title",str(project))
        await page.get_by_role("tab",name="审阅合 PDF",exact=True).click()
        await btn("从导图目录载入").click()
        review=page.locator(".fl-rv-root:visible")
        cards=review.locator(".fl-rv-card")
        await expect(cards).to_have_count(len(sources),timeout=15000)
        # A source goes missing *after* it is loaded legitimately in the review view.
        absent.rename(relocated)
        assert not absent.exists() and api.sha(relocated)==sources[absent]
        await review.get_by_label("PDF体积上限MB",exact=True).fill("0.5")
        await review.get_by_label("输出文件名",exact=True).fill(pdf_name)
        await review.get_by_label("输出目录",exact=True).fill(output.name)
        await review.get_by_label("PDF 纸张方向",exact=True).select_option("landscape")
        first=output/(pdf_name+"_v1.pdf")
        second=output/(pdf_name+"_v2.pdf")
        hashes={}
        geometry=[]
        generate=review.get_by_role("button",name="一键合成 A3 PDF",exact=True)
        shelf=page.locator(".fl-shelf-trigger > button")
        await expect(shelf).to_be_visible()
        for version,path in ((1,first),(2,second)):
            assert not path.exists()
            measurement=await generate.evaluate("""button=>{
                const shelf=document.querySelector('.fl-shelf-trigger > button');
                const a=button.getBoundingClientRect(),b=shelf.getBoundingClientRect();
                const rect=({x,y,width,height})=>({x,y,width,height});
                return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,
                  export:rect(a),shelf:rect(b),
                  intersects:a.right>b.left&&a.left<b.right&&a.top<b.bottom&&a.bottom>b.top,
                  hitCenter:button.contains(document.elementFromPoint(a.x+a.width/2,a.y+a.height/2))};
            }""")
            geometry.append(measurement)
            assert not measurement["intersects"] and measurement["hitCenter"], measurement
            if version==1: await shot("00-pdf-shelf-clearance")
            await generate.click(timeout=7000)
            status=review.locator(".fl-rv-ok")
            await expect(status).to_contain_text(f"已生成 v{version}（5 页",timeout=120000)
            warn=review.get_by_label("PDF 输出提醒")
            await expect(warn).to_contain_text("跳过不存在的文件")
            await expect(warn).to_contain_text("超过目标")
            assert path.is_file()
            assert path.stat().st_size>512*1024
            parsed=verify_pdf(path,5)
            hashes[path.name]=api.sha(path)
            if version==1: await shot("01-pdf-warnings")
        assert api.sha(first)==hashes[first.name]
        assert {p.name for p in output.glob("*.pdf")}==set(hashes)
        for p,sha in sources.items(): assert api.sha(relocated if p==absent else p)==sha
        await shot("02-pdf-v2")
        return {"entry":"工作室 → 审阅合 PDF → 从导图目录载入 → 一键合成 A3 PDF",
                "nativeSnapshot":True,"requestedPages":6,**parsed,"sourceSha256sPreserved":True,
                "sourceMovedForMissingCase":True,"originalVersionSha256Preserved":True,
                "outputVersions":hashes,"shelfRemainsVisible":True,"actionHitTest":geometry,"warnings":["跳过不存在的文件","超过目标"]}

    await case("review-pdf",pdf_case)
    if only_pdf:
        await api.switch(page,"项目")
        close_tab=btn("关闭 "+project_title)
        if await close_tab.is_visible(): await close_tab.click()
        return

    # Do not proceed to an automatically rendered master until the real
    # application's external-tool discovery says there is nothing it can run.
    async def external_guard():
        tools=await api.native_ipc(page,"tracedraw:tools",{"action":"status"})
        assert tools["tracedraw"]["installed"] is False, "Guard: real external TraceDraw resolved"
        return {"nativeTraceDrawAvailable":False,"externalMcpNotAllowed":True}
    await case("external-tool-isolation",external_guard)
    if report["checks"][-1]["status"]!="pass":
        report["checks"].append({"case":"studio-template-scan-and-batch","status":"fail",
            "reason":"Safety guard prevented triggering auto proof using a real external program."})
        return
    # Install the actual locally built extension ZIP with the runner's safe
    # private picker/real IPC policy. Activation is always through settings UI.
    async def package():
        assert ZIP.is_file()
        prior=(await api.native_ipc(page,"extension-host:list",{}))["extensions"]
        existing=next((r for r in prior if r["manifest"]["id"]==WORKER_ID),None)
        if existing:
            # A prior isolated package-matrix stage may already have installed
            # this exact binary. Verify every unpacked member against its ZIP.
            index=assert_private(Path(info["configDir"])/"extensions-v1/installed.json",root)
            record=next(r for r in api.read(index) if r["manifest"]["id"]==WORKER_ID)
            payload=assert_private(index.parent/"packages"/WORKER_ID/(record["manifest"]["version"]+"-"+record["digest"]),root)
            with zipfile.ZipFile(ZIP) as archive:
                for member in archive.infolist():
                    if member.is_dir(): continue
                    candidate=assert_private(payload/member.filename,payload)
                    assert api.sha(candidate)==hashlib.sha256(archive.read(member)).hexdigest()
            installed={"_installationEntry":"reused-exact-private-package"}
        else:
            installed=await api.install_package(page,ZIP)
        dialog=await api.settings_installed(page)
        row=dialog.locator('[data-extension-id="'+WORKER_ID+'"]')
        await expect(row).to_be_visible(timeout=20000)
        enable=row.get_by_role("button",name="启用 "+WORKER_NAME,exact=True)
        if await enable.count():
            await enable.click()
            await dialog.get_by_role("button",name="确认启用").click()
        await expect(row.get_by_text("已启用",exact=True)).to_be_visible(timeout=25000)
        records=await api.native_ipc(page,"extension-host:list",{})
        found=next(r for r in records["extensions"] if r["manifest"]["id"]==WORKER_ID)
        assert found["active"] and found["enabled"] and found["manifest"]["worker"]["protocolVersion"]==5
        await shot("03-scanner-installed")
        await dialog.get_by_role("button",name="关闭设置",exact=True).click()
        return {"realPackage":WORKER_ID,"packageSha256":api.sha(ZIP),
                "version":found["manifest"]["version"],"nativeProtocol":5,"active":True,
                "installationEntry":installed.get("_installationEntry","native")}
    package_pass=await case("scanner-package",package)
    remaining=page.get_by_role("dialog",name="设置")
    if await remaining.count() and await remaining.get_by_role("button",name="关闭设置",exact=True).is_visible():
        await remaining.get_by_role("button",name="关闭设置",exact=True).click()
    if not package_pass:
        return

    sources_dir=scratch/"sources"
    sources_dir.mkdir()
    mother=sources_dir/(TITLE+".tdraw")
    other=sources_dir/(SECOND_TITLE+".tdraw")
    shutil.copyfile(MOTHER,mother)
    second_template(other)
    logo=sources_dir/(LOGO_TITLE+".png")
    logo_img=Image.new("RGB",(128,96),(18,166,121))
    logo_img.paste((240,92,51),(38,22,93,74))
    logo_img.save(logo)
    master_sha={path:api.sha(path) for path in (mother,other,logo)}
    assets_dir=scratch/"vault"
    assets_dir.mkdir()
    imported={}
    scan_results={}
    async def load_store():
        response=await api.native_ipc(page,"public-archive:load",{})
        assert_private(response["store"]["storageDir"],root)
        assert Path(response["store"]["storageDir"]).resolve()==assets_dir.resolve()
        return response["store"]
    async def entry(id):
        return next(e for e in (await load_store())["entries"] if e["id"]==id)
    async def seed():
        active=await api.native_ipc(page,"asset-vault:create-or-open",{"directory":str(assets_dir),"name":"工作室架构验收临时库"})
        assert_private(active["vault"]["dir"],root)
        result=await api.native_ipc(page,"asset-vault:import-managed",{"vaultId":active["vault"]["id"],
            "paths":[str(mother),str(other),str(logo)],"group":"验收模板","tags":[]})
        assert result["count"]==3
        for e in result["entries"]:
            imported[e["title"]]=e
            assert_private(e["sourcePath"],root)
        assert set(imported)=={TITLE,SECOND_TITLE,LOGO_TITLE}
        for title,source in ((TITLE,mother),(SECOND_TITLE,other),(LOGO_TITLE,logo)):
            assert api.sha(Path(imported[title]["sourcePath"]))==master_sha[source]
        # This is a real import to the explicitly isolated vault. Reload only
        # refreshes the existing app's stores; mocks/routes are not installed.
        await page.reload(wait_until="domcontentloaded")
        await page.locator(".fl-main-window").wait_for(state="visible",timeout=40000)
        await api.switch(page,"资产库")
        await expect(page.locator('[data-entry-id="'+imported[TITLE]["id"]+'"]')).to_be_visible(timeout=25000)
        return {"fixtureImportNativeIpc":True,"actualManagedCopies":3,"vaultIsPrivate":True}
    seed_pass=await case("template-fixture-import",seed)
    if len(imported)!=3 or not seed_pass:
        return

    async def select_asset(title):
        await api.switch(page,"资产库")
        tile=page.locator('.fl-vault-viewport [data-entry-id="'+imported[title]["id"]+'"]')
        await expect(tile).to_be_visible(timeout=20000)
        await tile.click()
        picker=page.locator('select[aria-label="模板槽位扫描器"]:visible')
        if not await picker.count():
            toggle=btn("展开资产详情")
            if await toggle.count() and await toggle.is_visible(): await toggle.click()
        await expect(picker).to_be_visible(timeout=15000)
        return picker

    async def scan_one(title, selector):
        picker=await select_asset(title)
        await expect(picker.locator('option[value="'+SCANNER+'"]')).to_have_count(1,timeout=15000)
        await picker.select_option(selector)
        promote=btn("设为 TraceDraw 模板")
        scan=btn("扫描槽位")
        eid=imported[title]["id"]
        previous=await entry(eid)
        if await promote.is_visible(): await promote.click()
        else: await scan.click()
        current=await wait_value(lambda:entry(eid),lambda e: e["kind"]=="template" and
            bool(e.get("templateSlots")) and e.get("templateScannedAt")!=previous.get("templateScannedAt"),timeout=40)
        keys=[slot["key"] for slot in current["templateSlots"]]
        detail=page.locator(".fl-vault-template-scan")
        await expect(detail).to_be_visible()
        await expect(page.get_by_text("、".join(keys),exact=True)).to_be_visible(timeout=10000)
        return current

    async def scans():
        initial=await scan_one(TITLE,"")
        expected_fields={GROUP,"人物姓名","人物公司","会议名称","Logo"}
        assert {s["key"] for s in initial["templateSlots"]}==expected_fields
        actual=await scan_one(TITLE,SCANNER)
        assert actual["templateSlots"]==initial["templateSlots"], "Real protocol-5 results differ from built-in scanner"
        prove=await api.native_ipc(page,"public-archive:inspect-file",{"path":actual["sourcePath"],"scanTemplate":True,
            "templateScanner":{"id":WORKER_ID,"capabilityId":"tdraw_scan"}})
        assert not prove.get("scanWarning"),"Selected package fell back to builtin: "+str(prove.get("scanWarning"))
        assert prove["templateSlots"]==actual["templateSlots"]
        scan_results[TITLE]=actual
        await shot("04-scanner-real-fields")
        changed=await scan_one(SECOND_TITLE,SCANNER)
        assert {s["key"] for s in changed["templateSlots"]}=={SECOND_GROUP,"货架位置","物料型号","仓库编号","实拍图片"}
        scan_results[SECOND_TITLE]=changed
        for title,source in ((TITLE,mother),(SECOND_TITLE,other),(LOGO_TITLE,logo)):
            assert api.sha(Path(imported[title]["sourcePath"]))==master_sha[source]==api.sha(source)
        await shot("05-scanner-second-template")
        return {"entry":"Asset library → asset details → set as template / scan slots",
                "builtinThenRealIndependentSameSlots":True,"nativeSelectedWorkerNoFallback":True,"slotCounts":{k:len(v["templateSlots"]) for k,v in scan_results.items()},
                "sourceSha256sPreserved":True,"actualSlotKeys":{k:[s["key"] for s in v["templateSlots"]] for k,v in scan_results.items()}}
    await case("actual-template-scanners",scans)
    if len(scan_results)!=2:
        return

    async def failed_scan():
        eid=imported[TITLE]["id"]
        picker=await select_asset(TITLE)
        await picker.select_option(SCANNER)
        before=await entry(eid)
        private_copy=assert_private(before["sourcePath"],root)
        original=private_copy.read_bytes()
        try:
            private_copy.write_bytes(b"{malformed fixture")
            await btn("扫描槽位").click()
            warning=page.get_by_text("外置模板扫描失败：",exact=False).first
            await expect(warning).to_be_visible(timeout=35000)
            after=await entry(eid)
            assert after["templateSlots"]==before["templateSlots"]
            assert after["templateScannedAt"]==before["templateScannedAt"]
            await shot("06-malformed-scan-retains")
        finally:
            private_copy.write_bytes(original)
        assert api.sha(private_copy)==master_sha[mother]
        return {"realMalformedScanWarning":True,"lastGoodSlotsAndTimePreserved":True,
                "originalSourceUntouched":api.sha(mother)==master_sha[mother],"temporaryManagedFixtureRestored":True}
    await case("scanner-invalid-preserves",failed_scan)

    # We just replaced a managed fixture with an intentionally malformed version;
    # scan once more after restoring exact bytes, using the same actual UI.
    async def rescan():
        restored=await scan_one(TITLE,SCANNER)
        assert restored["templateSlots"]==scan_results[TITLE]["templateSlots"]
        return {"restoredExactFixtureRescanned":True}
    await case("scanner-recovery",rescan)

    async def dynamic_batch():
        await click_project()
        # Neither preview nor external programs can be resolved. Native .tdraw
        # template generation below does not start any process and is pure local.
        assert (await api.native_ipc(page,"tracedraw:tools",{"action":"status"}))["tracedraw"]["installed"] is False
        await api.switch(page,"工作室")
        await page.get_by_role("tab",name="模板建项",exact=True).click()
        batch=page.get_by_role("region",name="自定义模板批量生产",exact=True)
        if not await batch.is_visible(): await btn("模板批量生产").click()
        await expect(batch).to_be_visible()
        choose_a=btn("选择模板 "+TITLE+" / "+GROUP)
        choose_b=btn("选择模板 "+SECOND_TITLE+" / "+SECOND_GROUP)
        await expect(choose_a).to_be_visible(timeout=20000)
        await expect(choose_b).to_be_visible(timeout=20000)
        await choose_b.click()
        table=batch.locator("table")
        await expect(table.get_by_label("第 1 行 货架位置",exact=True)).to_be_visible()
        await expect(table.get_by_label("第 1 行 物料型号",exact=True)).to_be_visible()
        await expect(batch.get_by_label("共用 实拍图片 素材选择",exact=True)).to_be_visible()
        await expect(table.get_by_label("第 1 行 人物姓名",exact=True)).to_have_count(0)
        await shot("07-dynamic-inventory-fields")
        await choose_a.click()
        await expect(table.get_by_label("第 1 行 人物姓名",exact=True)).to_be_visible()
        await expect(batch.get_by_label("共用 会议名称",exact=True)).to_be_visible()
        await expect(batch.get_by_label("共用 Logo 素材选择",exact=True)).to_be_visible()
        await expect(table.get_by_label("第 1 行 货架位置",exact=True)).to_have_count(0)
        await batch.get_by_label("共用 会议名称",exact=True).fill(MEETING)
        await batch.get_by_label("共用 Logo 素材选择",exact=True).select_option(imported[LOGO_TITLE]["sourcePath"])
        await batch.get_by_role("button",name="添加一行",exact=True).click()
        await expect(table.locator("tbody tr")).to_have_count(2)
        for i,(person,company) in enumerate(PERSONS,1):
            await table.get_by_label(f"第 {i} 行 人物姓名",exact=True).fill(person)
            await table.get_by_label(f"第 {i} 行 人物公司",exact=True).fill(company)
        # Verify rejected invalid name before real path writes.
        await batch.get_by_label("当前项目",exact=True).check()
        output_dir=project/"02_平面设计文件"
        assert not output_dir.exists()
        batch_name=batch.get_by_label("批次文件名",exact=True)
        generate=batch.get_by_role("button",name="一键批量生成",exact=True)
        await batch_name.fill("../越界")
        await expect(generate).to_be_disabled()
        assert not output_dir.exists()
        await batch_name.fill(BATCH)
        await expect(generate).to_be_enabled()
        await shot("08-dynamic-desk-card")
        outputs=[]
        for suffix in ("","_1"):
            expected=output_dir/(BATCH+suffix+".tdraw")
            assert not expected.exists()
            await generate.click()
            await expect(batch.get_by_text("生成完成：2 件已排入同一页。",exact=True)).to_be_visible(timeout=45000)
            assert expected.is_file()
            actual=verify_batch(expected)
            outputs.append({"name":expected.name,"sha256":api.sha(expected),**actual})
        assert api.sha(output_dir/outputs[0]["name"])==outputs[0]["sha256"]
        assert {p.name for p in output_dir.glob("*.tdraw")}=={x["name"] for x in outputs}
        for title,source in ((TITLE,mother),(SECOND_TITLE,other),(LOGO_TITLE,logo)):
            assert api.sha(Path(imported[title]["sourcePath"]))==master_sha[source]==api.sha(source)
        await shot("09-batch-actual-output")
        return {"entry":"工作室 → 模板建项 → 模板批量生产 → 当前项目 → 一键批量生成",
                "switchesDynamicFields":True,"invalidFilenamePreventedOutput":True,"newVersionsPreservePriorOutput":True,
                "actualOutputs":outputs,"sourceSha256sPreserved":True,
                "noMcpProofOrExternalViewer":"TraceDraw unavailable by verified private policy; native batch still succeeds"}
    await case("dynamic-template-and-batch",dynamic_batch)

    async def close():
        await api.switch(page,"项目")
        close_tab=btn("关闭 "+project_title)
        if await close_tab.is_visible(): await close_tab.click()
        await page.get_by_test_id("project-home-view").wait_for(state="visible",timeout=20000)
        return {"returnedToHome":True}
    await case("close-private-project",close)


async def rerun_pdf(page,root,report,api):
    await exercise(page,root,report,api,only_pdf=True)
