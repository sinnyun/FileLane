"""All declared capabilities in nine independently packaged extensions through one real Tauri instance.

Import and await exercise(page, root, report, api) from the private real-app runner.
Never launches another app, mocks IPC, or uses the user's regular FileLane directories.
"""
from pathlib import Path
import asyncio
import hashlib
import importlib.util
import json
import re
import shutil
import struct
import time
import uuid
import zipfile
from PIL import Image

_spec=importlib.util.spec_from_file_location("full_extension_fixtures",Path(__file__).with_name("full_extension_fixtures.py"))
_fixtures=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(_fixtures)
PREFIX="io.filelane.extensions."
def request_id(): return "full-extension-"+uuid.uuid4().hex
def fields(value):
    assert value.get("error") is None,value
    body=value.get("report")
    assert isinstance(body,dict) and isinstance(body.get("fields"),list) and body["fields"],value
    result={item["label"]:item["value"] for item in body["fields"]}
    assert len(result)==len(body["fields"]),value
    return result
def expect_values(value,expected):
    vals=fields(value)
    for label,want in expected.items():
        got=vals.get(label)
        if isinstance(want,float):assert isinstance(got,(int,float)) and abs(got-want)<.002,(label,got,want)
        else:assert got==want,(label,got,want)
    return vals
def contained(path,root):
    p=Path(path).resolve(strict=True)
    assert p==root or root in p.parents,(p,root)
    return p
def sha(path):
    with Path(path).open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()
def package_content_digest(archive):
    # Same normalized relative names, lengths and bytes as native package::digest_dir.
    # This checks the particular independently built artifact, not just a reusable version label.
    from pathlib import PurePosixPath
    h=hashlib.sha256()
    with zipfile.ZipFile(archive) as z:
        items=sorted((i for i in z.infolist() if not i.is_dir()),key=lambda i:PurePosixPath(i.filename).parts)
        for i in items:
            name=i.filename.encode("utf8")
            h.update(struct.pack("<Q",len(name)));h.update(name)
            h.update(struct.pack("<Q",i.file_size))
            with z.open(i) as f:
                while block:=f.read(1024*1024):h.update(block)
    return h.hexdigest()
def png_info(path,root):
    p=contained(path,root)
    with p.open("rb") as f:
        head=f.read(24)
    assert head[:8]==b"\x89PNG\r\n\x1a\n" and head[12:16]==b"IHDR",p
    w,h=struct.unpack(">II",head[16:24]);assert w>0 and h>0
    with Image.open(p) as im:
        im.verify()
    return p,w,h

async def exercise(page,root,report,api):
    case_root=Path(root).resolve(strict=True)
    # The runner passes a per-stage subdirectory; app config/cache live at
    # the unique private TEMP owner, not beside this case module.
    root=next((p for p in (case_root,*case_root.parents)
               if p.name.startswith("filelane-architecture-acceptance-")),None)
    if root is None:
        raise ValueError("Missing private Tauri acceptance owner")
    contained(case_root,root)
    native_ipc=api["native_ipc"] if isinstance(api,dict) else api.native_ipc
    safe_case=api["safe_case"] if isinstance(api,dict) else api.safe_case
    async def ipc(name,payload=None):
        # Native API is the ordinary Tauri invoke used by the user-facing frontend.
        return await native_ipc(page,name,payload)
    info=await ipc("host:get-info")
    app_root=contained(info["configDir"],root)
    cache_root=contained(info["cacheDir"],root)
    assert root in app_root.parents and root in cache_root.parents
    data=_fixtures.make(root);fixture=data["fixtures"];fixture_root=Path(data["root"])
    packages={p["slug"]:p for p in data["packages"]}
    id_for=lambda slug:packages[slug]["id"]
    full={"manifest":str(fixture_root/"manifest.json"),"expectedCounts":data["capabilityCounts"],"packages":[{"slug":p["slug"],"id":p["id"],"version":p["version"],"sha256":p["zipSha256"],"bytes":p["zipSize"]} for p in packages.values()],"capabilityReports":{}}
    report["fullExtensions"]=full
    async def check(title,func):
        await safe_case(report,title,func)
    async def call_error(name,payload):
        try:await ipc(name,payload)
        except Exception as exc:return str(exc)[:600]
        raise AssertionError("unexpectedly accepted "+name)
    async def list_rows():
        value=await ipc("extension-host:list")
        assert value.get("indexReadOnly") is not True,value
        assert not value.get("indexNotice"),value
        return {r["manifest"]["id"]:r for r in value["extensions"]}
    async def row(slug):
        return (await list_rows()).get(id_for(slug))
    def persisted_digest(slug):
        rows=json.loads((app_root/"extensions-v1"/"installed.json").read_text(encoding="utf8"))
        return next((r["digest"] for r in rows if r["manifest"]["id"]==id_for(slug)),None)
    async def install(slug):
        p=packages[slug];old=await row(slug)
        exact=package_content_digest(p["zip"])
        if old is not None and old["manifest"]["version"]==p["version"] and persisted_digest(slug)!=exact:
            # This profile is synthetic. Never silently claim a same-version different ZIP as tested.
            raise AssertionError(f"{slug}: same version, different installed content digest")
        fresh=old is None or old["manifest"]["version"]!=p["version"]
        if fresh:
            r=await ipc("extension-host:install",{"path":p["zip"]})
            assert r["manifest"]["id"]==p["id"] and r["manifest"]["version"]==p["version"],r
            assert r["enabled"] is False and r["active"] is False,r
            old=r
        if not old["active"] or not old["enabled"]:
            old=await ipc("extension-host:set-enabled",{"id":p["id"],"enabled":True})
        assert old["active"] is True and old["enabled"] is True and not old.get("error"),old
        expected={(c["kind"],c.get("id") or c["kind"]) for c in p["manifest"]["capabilities"]}
        actual={(c["kind"],c.get("id") or c["kind"]) for c in old["manifest"]["capabilities"]}
        assert expected==actual,(slug,expected,actual)
        assert persisted_digest(slug)==exact,(slug,persisted_digest(slug),exact)
        return {"version":p["version"],"realInstall":fresh,"enabled":True,"declaredCapabilities":len(actual),"exactPackageContentDigest":exact}
    async def preview(slug,key,size=128):
        r=await ipc("extension-host:render-preview",{"path":fixture[key],"maxSize":size})
        p,w,h=png_info(r["path"],cache_root)
        assert w<=size and h<=size,(w,h,size)
        with Image.open(p) as im:
            im=im.convert("RGB")
            if slug=="pnm-renderer":
                assert (w,h)==(2,1),(w,h)
                a,b=im.getpixel((0,0)),im.getpixel((1,0))
                assert a[0]>a[1] and a[0]>a[2] and b[1]>b[0] and b[1]>b[2],(a,b)
            elif slug=="svg-renderer":
                a=im.getpixel((w//2,h//2))
                assert a[0]>240 and a[1]<20 and a[2]<20 and abs(w/h-1.5)<.1,(w,h,a)
            else:
                assert im.getcolors(maxcolors=1024) is None or len(im.getcolors(maxcolors=1024))>1,"blank preview"
        return {"width":w,"height":h,"sha256":sha(p),"cachePath":str(p)}
    async def pnm_update():
        # Always private; if UI previously installed the latest package, reset just this synthetic install.
        prev=await row("pnm-renderer")
        if prev is not None:
            r=await ipc("extension-host:uninstall",{"id":id_for("pnm-renderer")});assert r["removed"]
        path=_fixtures.EXT/"dist/pnm-renderer/io.filelane.extensions.pnm-1.0.0-windows-x86_64.zip"
        old=await ipc("extension-host:install",{"path":str(path)})
        assert old["manifest"]["version"]=="1.0.0" and old["enabled"] is False
        assert (await ipc("extension-host:set-enabled",{"id":id_for("pnm-renderer"),"enabled":True}))["active"]
        first=await preview("pnm-renderer","pnm")
        wrong=fixture_root/"same-version-changed.zip"
        with zipfile.ZipFile(path) as src,zipfile.ZipFile(wrong,"w",zipfile.ZIP_DEFLATED) as dst:
            for name in src.namelist():
                payload=src.read(name)
                if name=="manifest.json":
                    m=json.loads(payload);m["name"]="Different native test content";payload=json.dumps(m).encode()
                dst.writestr(name,payload)
        rejection=await call_error("extension-host:install",{"path":str(wrong)})
        retained=await row("pnm-renderer")
        assert retained["manifest"]["version"]=="1.0.0" and retained["active"],retained
        uncached=await preview("pnm-renderer","pnmCold")
        latest=await ipc("extension-host:install",{"path":packages["pnm-renderer"]["zip"]})
        assert latest["manifest"]["version"]==packages["pnm-renderer"]["version"] and not latest["enabled"] and not latest["active"],latest
        assert (await ipc("extension-host:set-enabled",{"id":id_for("pnm-renderer"),"enabled":True}))["active"]
        now=await preview("pnm-renderer","pnm")
        assert first["cachePath"]!=now["cachePath"],(first,now)
        return {"old":"1.0.0","updated":latest["manifest"]["version"],"sameVersionFailure":rejection,"oldUncachedPreview":uncached,"newCacheIdentity":now["cachePath"]}
    await check("full-extension-pnm-real-update-and-failed-old-retention",pnm_update)
    for slug in packages:
        await check("full-extension-install-enable-"+slug,lambda slug=slug:install(slug))

    # Tool routes with independently known scalar results. More than one selected file remains one tool operation.
    tools=[
        ("text-lens","text-statistics",["text"],{"词数":4,"行数":2}),
        ("file-integrity","sha256-report",["text"],{"SHA256":data["expected"]["textSha256"]}),
        ("file-integrity","verify-sha256",["text","sha"],{"校验一致":True,"匹配数":1}),
        ("waveform","audio-levels",["wav"],{"峰值":-8.725,"RMS":-8.725}),
        ("print-dimensions","print-dimensions-batch",["png","pngCopy"],{"[1] print-sample.png · 宽度":101.6,"[2] print-sample-copy.png · 高度":50.8}),
        ("image-metadata","image-metadata-batch",["jpeg","jpegCopy"],{"[1] metadata-sample.jpg · 方向":6,"[2] metadata-sample-copy.jpg · 水平分辨率":300}),
    ]
    async def tool(slug,cap,keys,expected):
        r=await ipc("extension-host:run-tool",{"id":id_for(slug),"capabilityId":cap,"paths":[fixture[x] for x in keys],"requestId":request_id()})
        assert r["extensionId"]==id_for(slug) and r["capabilityId"]==cap,r
        vals=expect_values(r,expected);full["capabilityReports"][f"{slug}/tool/{cap}"]=r
        return {"verifiedFields":len(vals),"inputs":len(keys)}
    for slug,cap,keys,expected in tools:
        await check(f"ext:{slug}:tool:{cap}",lambda slug=slug,cap=cap,keys=keys,expected=expected:tool(slug,cap,keys,expected))

    async def inspect(slug,cap,key,expected):
        start=time.perf_counter()
        r=await ipc("extension-host:inspect",{"path":fixture[key],"requestId":request_id()})
        elapsed=1000*(time.perf_counter()-start)
        groups=[g for g in r["groups"] if g["extensionId"]==id_for(slug) and g["capabilityId"]==cap]
        assert len(groups)==1,(slug,cap,r)
        vals=expect_values(groups[0],expected)
        start=time.perf_counter()
        repeat=await ipc("extension-host:inspect",{"path":fixture[key],"requestId":request_id()})
        hit_ms=1000*(time.perf_counter()-start)
        again=next(g for g in repeat["groups"] if g["extensionId"]==id_for(slug) and g["capabilityId"]==cap)
        assert again["cached"] is True and fields(again)==vals,again
        full["capabilityReports"][f"{slug}/inspector/{cap}"]=groups[0]
        return {"verifiedFields":len(vals),"initialCacheHit":groups[0]["cached"],"firstRequestMs":round(elapsed,2),"repeatCacheHitMs":round(hit_ms,2)}
    inspectors=[
        ("text-lens","text-metadata","text",{"编码":"UTF-8","行数":2,"换行符":"LF"}),
        ("text-lens","json-structure","json",{"JSON 有效":True,"根项目数":2,"结构节点数":5}),
        ("text-lens","text-quality","quality",{"空白行数":1,"尾部空白行数":2,"制表符数":2,"混合换行":True}),
        ("file-integrity","file-fingerprint","text",{"SHA256":data["expected"]["textSha256"]}),
        ("waveform","audio-metadata","wav",{"采样率":8000,"位深":16,"总采样帧":1600}),
        ("model-preview","model-metadata","model",{"三角形数":4}),
        ("print-dimensions","print-dimensions","psd",{"宽度像素":600,"水平分辨率":150,"宽度":101.6}),
        ("image-metadata","image-metadata","tiff",{"宽度像素":120,"方向":1,"页面数":2}),
    ]
    for slug,cap,key,expected in inspectors:
        await check(f"ext:{slug}:inspector:{cap}",lambda slug=slug,cap=cap,key=key,expected=expected:inspect(slug,cap,key,expected))

    async def valid_additional_formats():
        values=[]
        for slug,cap,key,exp in [
            ("print-dimensions","print-dimensions","png",{"宽度像素":600,"水平分辨率":150.0124,"宽度":101.6}),
            ("print-dimensions","print-dimensions","psb",{"宽度像素":35000,"格式":"PSB"}),
            ("image-metadata","image-metadata","jpeg",{"水平分辨率":300,"垂直分辨率":150,"方向":6,"宽度像素":120})]:
            values.append(await inspect(slug,cap,key,exp))
        return {"validFormats":["PNG","PSB","JPEG"],"results":values}
    await check("full-extension-professional-additional-formats",valid_additional_formats)
    async def negative_reports():
        bad=[]
        for slug,k,cap in [("print-dimensions","badPng","print-dimensions"),("image-metadata","badJpeg","image-metadata")]:
            r=await ipc("extension-host:inspect",{"path":fixture[k],"requestId":request_id()})
            g=next(g for g in r["groups"] if g["extensionId"]==id_for(slug) and g["capabilityId"]==cap)
            assert g.get("error") and g.get("report") is None and not g["cached"],g
            bad.append({"slug":slug,"error":g["error"]})
        r=await ipc("extension-host:run-tool",{"id":id_for("file-integrity"),"capabilityId":"verify-sha256","paths":[fixture["text"],fixture["shaMismatch"]],"requestId":request_id()})
        expect_values(r,{"校验一致":False,"不匹配数":1})
        return {"badFiles":bad,"wrongChecksumRejected":True}
    await check("full-extension-invalid-files-and-hash-mismatch",negative_reports)

    # Explicit native media rendering validates actual PNG and opaque native mesh output.
    media=[("svg-renderer","svg"),("pnm-renderer","pnm"),("waveform","wav"),("model-preview","model")]
    for slug,key in media:
        await check(f"ext:{slug}:preview:preview",lambda slug=slug,key=key:preview(slug,key))
    async def model_mesh():
        r=await ipc("extension-host:load-model",{"path":fixture["model"],"requestId":request_id()})
        token=r["path"];assert re.fullmatch(r"[0-9a-f]{64}\.flmesh",token),r
        p=contained(cache_root/"extension-model-v1"/token,cache_root)
        raw=p.read_bytes();assert raw[:8]==b"FLMESH02" and struct.unpack_from("<I",raw,8)[0]==4
        return {"protocol":"FLMESH02","triangles":4,"cacheBytes":len(raw),"sha256":sha(p)}
    await check("full-extension-3d-interactive-native-mesh",model_mesh)

    event_state=await page.evaluate("""async()=>{const a=window.__TAURI_INTERNALS__;
      window.__fullExtensionThumb=[];
      const callback=a.transformCallback(e=>{if(e.payload?.event==='thumb:batch-ready'){
       for(const item of e.payload.payload.items){if(item.id.startsWith('full-extension-thumb-'))window.__fullExtensionThumb.push(item)}
      }});
      const listener=await a.invoke('plugin:event|listen',{event:'ipc:push',target:{kind:'Any'},handler:callback});
      return {callback,listener};
    }""")
    async def thumbnail(slug,key):
        path=Path(fixture[key]);uid="full-extension-thumb-"+uuid.uuid4().hex
        start=time.perf_counter()
        q=await ipc("thumb:request-batch",{"items":[{"id":uid,"sourcePath":str(path),"archiveSource":None,"mtimeMs":path.stat().st_mtime_ns//1_000_000,"targetLod":"lod1"}]})
        assert q["queued"]>=1,q
        await page.wait_for_function("id=>window.__fullExtensionThumb.some(i=>i.id===id)",arg=uid,timeout=45000)
        item=await page.evaluate("id=>window.__fullExtensionThumb.find(i=>i.id===id)",uid)
        p,w,h=png_info(item["cachePath"],root)
        assert w>0 and h>0,item
        return {"realNativeEvent":True,"width":w,"height":h,"sha256":sha(p),"operationMs":round((time.perf_counter()-start)*1000,2)}
    try:
        for slug,key in media:
            await check(f"ext:{slug}:thumbnail:thumbnail",lambda slug=slug,key=key:thumbnail(slug,key))
    finally:
        try:
            await page.evaluate("""async({callback,listener})=>{const a=window.__TAURI_INTERNALS__;await a.invoke('plugin:event|unlisten',{event:'ipc:push',eventId:listener});a.unregisterCallback?.(callback);delete window.__fullExtensionThumb;}""",event_state)
        except Exception:pass

    # Own paused state in the actual app, no recurring workload survives the suite.
    bg=[("text-lens","text-snapshot",{"词数":4}),("file-integrity","integrity-snapshot",{"SHA256":data["expected"]["textSha256"]})]
    async def configure(slug,cap,key,enabled,trigger="manual"):
        return await ipc("extension-host:configure-background",{"id":id_for(slug),"capabilityId":cap,"enabled":enabled,"paths":[fixture[key]],"intervalSeconds":10,"trigger":trigger})
    async def get_job(slug,cap):
        rows=(await ipc("extension-host:list-background"))["jobs"]
        return next(j for j in rows if j["extensionId"]==id_for(slug) and j["capabilityId"]==cap)
    async def bg_case(slug,cap,expected):
        saved=await configure(slug,cap,"text",True)
        assert saved["enabled"]
        try:
            r=await ipc("extension-host:run-background",{"id":id_for(slug),"capabilityId":cap,"requestId":request_id()})
            assert not r.get("running") and not r.get("error") and r.get("lastReport"),r
            vals=expect_values({"report":r["lastReport"],"error":r.get("error")},expected)
            full["capabilityReports"][f"{slug}/background/{cap}"]=r
            return {"verifiedFields":len(vals),"lastRunAt":r["lastRunAt"],"mode":"manual"}
        finally:
            paused=await configure(slug,cap,"text",False);assert not paused["enabled"] and not paused["running"]
    for slug,cap,expected in bg:
        await check(f"ext:{slug}:background:{cap}",lambda slug=slug,cap=cap,expected=expected:bg_case(slug,cap,expected))

    async def scheduled():
        a,b=bg[0],bg[1]
        key="bgChange"
        source=Path(fixture[key]);start=time.perf_counter()
        ticks=[]
        try:
            for (slug,cap,_),trigger in [(a,"interval"),(b,"on_change")]:
                j=await configure(slug,cap,key,True,trigger)
                ticks.append(j.get("lastRunAt"))
            await asyncio.sleep(.85)
            source.write_bytes(b"new source for on change\n")
            done={}
            deadline=time.monotonic()+28
            while time.monotonic()<deadline and len(done)<2:
                for i,(slug,cap,_) in enumerate((a,b)):
                    if slug in done:continue
                    j=await get_job(slug,cap)
                    if j.get("lastRunAt") and j["lastRunAt"]!=ticks[i] and j.get("lastReport") and not j["running"]:
                        assert not j["error"],j
                        done[slug]=j["lastRunAt"]
                await asyncio.sleep(.2)
            assert len(done)==2,done
            return {"observedTriggers":done,"operationMs":round((time.perf_counter()-start)*1000,2)}
        finally:
            for slug,cap,_ in (a,b):await configure(slug,cap,key,False)
    await check("full-extension-background-interval-and-on-change",scheduled)

    async def template_scan():
        slug="tdraw-template-scan";selection={"id":id_for(slug),"capabilityId":"tdraw_scan"}
        source=fixture["tdraw"]
        native=await ipc("public-archive:inspect-file",{"path":source,"scanTemplate":True})
        external=await ipc("public-archive:inspect-file",{"path":source,"scanTemplate":True,"templateScanner":selection})
        assert external.get("templateSlots") and external["templateSlots"]==native["templateSlots"] and not external.get("scanWarning"),external
        bad=await ipc("public-archive:inspect-file",{"path":fixture["badTdraw"],"scanTemplate":True,"templateScanner":selection})
        assert bad.get("scanWarning") and not bad.get("templateSlots"),bad
        try:
            disabled=await ipc("extension-host:set-enabled",{"id":id_for(slug),"enabled":False});assert not disabled["active"]
            fallback=await ipc("public-archive:inspect-file",{"path":source,"scanTemplate":True,"templateScanner":selection})
            assert fallback["templateSlots"]==native["templateSlots"] and fallback.get("scanWarning"),fallback
        finally:assert (await ipc("extension-host:set-enabled",{"id":id_for(slug),"enabled":True}))["active"]
        full["capabilityReports"][f"{slug}/template_scan/tdraw_scan"]=external
        return {"slots":len(external["templateSlots"]),"matchesInternal":True,"disabledFallback":True,"malformedRejected":True}
    await check("ext:tdraw-template-scan:template_scan:tdraw_scan",template_scan)

    async def cancel_real_tool():
        # Real private data large enough that host input copy/worker cannot finish before cancellation.
        p=fixture_root/"large-cancel-probe.bin"
        with p.open("wb") as f:f.truncate(128<<20)
        before=sha(p);token=request_id()
        task=asyncio.create_task(ipc("extension-host:run-tool",{"id":id_for("file-integrity"),"capabilityId":"sha256-report","paths":[str(p)],"requestId":token}))
        confirmed=False
        try:
            deadline=time.monotonic()+5
            while time.monotonic()<deadline and not task.done():
                result=await ipc("extension-host:cancel-task",{"requestId":token})
                if result["cancelled"]:confirmed=True;break
                await asyncio.sleep(.005)
            assert confirmed,"native cancel did not observe an active request"
            try:
                result=await asyncio.wait_for(task,20)
                assert result.get("error"),"cancelled actual report incorrectly completed"
            except AssertionError:raise
            except Exception as exc:
                assert "取消" in str(exc) or "cancel" in str(exc).lower(),str(exc)
            assert sha(p)==before
            status=await ipc("extension-host:cancel-task",{"requestId":token})
            assert status["cancelled"] is False,status
            return {"activeCancelAcknowledged":True,"originalSha256Preserved":True,"retiredRequest":True}
        finally:
            if not task.done():
                await ipc("extension-host:cancel-task",{"requestId":token})
                try:await asyncio.wait_for(task,20)
                except Exception:pass
    await check("full-extension-real-tool-cancel",cancel_real_tool)

    async def disable_restore():
        slug="file-integrity";id=id_for(slug)
        try:
            disabled=await ipc("extension-host:set-enabled",{"id":id,"enabled":False});assert not disabled["enabled"] and not disabled["active"]
            error=await call_error("extension-host:run-tool",{"id":id,"capabilityId":"sha256-report","paths":[fixture["text"]],"requestId":request_id()})
            r=await ipc("extension-host:inspect",{"path":fixture["text"],"requestId":request_id()})
            assert not any(g["extensionId"]==id for g in r["groups"]),r
            jobs=(await ipc("extension-host:list-background"))["jobs"]
            assert all(not j["enabled"] and not j["running"] for j in jobs if j["extensionId"]==id)
        finally:assert (await ipc("extension-host:set-enabled",{"id":id,"enabled":True}))["active"]
        await tool(slug,"sha256-report",["text"],{"SHA256":data["expected"]["textSha256"]})
        return {"disabledToolRejected":error,"inspectorRemoved":True,"backgroundPaused":True,"reenabled":True}
    await check("full-extension-disable-hide-capabilities-and-reenable",disable_restore)
    async def uninstall_restore():
        slug="pnm-renderer";id=id_for(slug)
        try:
            r=await ipc("extension-host:uninstall",{"id":id});assert r["removed"] and await row(slug) is None
            inactive=await ipc("extension-host:render-preview",{"path":fixture["pnm"],"maxSize":128})
            assert inactive["path"] is None,inactive
        finally:await install(slug)
        return {"removed":True,"restored":await preview(slug,"pnm")}
    await check("full-extension-uninstall-reinstall-pnm",uninstall_restore)
    async def final_state():
        rows=await list_rows()
        active=[]
        for slug,p in packages.items():
            r=rows.get(p["id"]);assert r and r["enabled"] and r["active"] and r["manifest"]["version"]==p["version"],r
            active.append(p["id"])
        jobs=(await ipc("extension-host:list-background"))["jobs"]
        assert all(not j["running"] and not j["enabled"] for j in jobs),jobs
        for key,item in data["sources"].items():
            if key=="bgChange":continue
            assert sha(item["path"])==item["sha256"],key
        return {"activeExtensions":active,"backgroundAllPaused":True,"sourceHashesPreserved":len(data["sources"])-1}
    await check("full-extension-nine-active-final-originals-preserved",final_state)
    # Report actual one-by-one capability outcome. The parent runner is responsible for app close/reopen.
    selected=[c for c in report["checks"] if c["case"].startswith("ext:")]
    full["declaredPassed"]=sum(c["status"]=="pass" for c in selected)
    full["declaredFailed"]=sum(c["status"]=="fail" for c in selected)
    full["declaredExecuted"]=len(selected)
    assert len(selected)==sum(data["capabilityCounts"].values()),(len(selected),data["capabilityCounts"])
    # UI retests are orchestrated by test-business-real-app.py, not by package capability cases.
    return full
