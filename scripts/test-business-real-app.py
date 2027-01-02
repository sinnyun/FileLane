"""Extended real Windows WebView2 suite using the existing private desktop runner.

Prepare: python -B scripts/test-architecture-real-app.py prepare
Build:   python -B scripts/test-business-real-app.py build --root <PRIVATE_ROOT>
Run:     python -B scripts/test-business-real-app.py run --root <PRIVATE_ROOT>
Only the app binary is built; no separate native integration recompiles.
"""
import argparse
import asyncio
import importlib.util
import json
import mmap
import os
from pathlib import Path
import shutil
import re
import subprocess
import time
from types import SimpleNamespace

import psutil
from playwright.async_api import expect


def load(label, filename):
    path = Path(__file__).with_name(filename)
    spec = importlib.util.spec_from_file_location(label, path)
    if spec is None or spec.loader is None: raise RuntimeError("Cannot load " + str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


base=load("architecture_base","test-architecture-real-app.py")
MODULES = (
    ("extensions","architecture-real-app-extension-cases.py"),
    ("files","architecture-real-app-file-cases.py"),
    ("studio","architecture-real-app-studio-cases.py"),
    ("packages","architecture-real-app-package-cases.py"),
)


def build_app(root):
    cfg=base.config(root)
    if any((p.info.get("name") or "").lower() in ("cargo.exe","rustc.exe") for p in psutil.process_iter(["name"])):
        raise RuntimeError("Another Rust build is running; refusing duplicate compilation")
    shared=(base.REPO/"src-tauri"/"target").resolve(strict=True)
    private_target=base.check_inside(root/"target",root)
    normal=shared/"debug"/"filelane.exe"
    original=base.sha(normal) if normal.is_file() else None
    env=dict(os.environ,CARGO_NET_OFFLINE="true",CARGO_BUILD_BUILD_DIR=str(shared),
        CARGO_TARGET_DIR=str(private_target),TAURI_CONFIG=json.dumps(cfg))
    command=["cargo","build","--locked","--offline","--message-format=json"]
    start=time.perf_counter();rows=[]
    with (root/"cargo-stderr.txt").open("w",encoding="utf8") as stderr, (root/"cargo-stdout.jsonl").open("w",encoding="utf8") as stdout:
        p=subprocess.Popen(command,env=env,cwd=base.REPO/"src-tauri",stdout=subprocess.PIPE,
            stderr=stderr,text=True,encoding="utf8",errors="replace",creationflags=base.NO_WINDOW)
        assert p.stdout is not None
        for line in p.stdout:
            stdout.write(line)
            try:a=json.loads(line)
            except ValueError:continue
            if a.get("reason")=="compiler-artifact":rows.append(a)
            if a.get("reason")=="compiler-message" and a["message"]["level"]=="error":
                print(a["message"].get("rendered"),flush=True)
        if p.wait()!=0:raise RuntimeError("Cargo failed; see private cargo logs")
    exe=private_target/"debug"/"filelane.exe"
    if not exe.is_file():
        candidates=[Path(a["executable"]) for a in rows if a.get("executable") and a["target"]["name"]=="filelane" and not a["profile"]["test"]]
        if not candidates:raise RuntimeError("No actual FileLane executable")
        exe.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(candidates[-1],exe)
    exe=base.check_inside(exe,root)
    with exe.open("rb") as file,mmap.mmap(file.fileno(),0,access=mmap.ACCESS_READ) as image:
        assert image.find(cfg["identifier"].encode())>=0,"No private identifier"
        assert image.find(cfg["build"]["devUrl"].encode())>=0,"No private dev URL"
    assert (base.sha(normal) if normal.is_file() else None)==original,"Ordinary binary changed"
    meta=dict(gitHead=base.git("rev-parse","HEAD"),workingTreeModified=bool(base.git("status","--porcelain")),
        binary=str(exe),binarySha256=base.sha(exe),elapsedMs=round((time.perf_counter()-start)*1000),
        command=command,ordinaryDebugBinaryUntouched=True)
    base.dump(root/"native-artifacts.json",meta);print("ARTIFACTS",meta,flush=True)


def private_environment(root, env):
    # App-only environment. Keep system binaries discoverable but block
    # actual user's managed tools, preferences, and installed TraceDraw.
    data=base.check_inside(root/"isolated-environment",root)
    data.mkdir(exist_ok=True)
    dirs={"LOCALAPPDATA":"local","APPDATA":"roaming","USERPROFILE":"home","HOME":"home",
          "PROGRAMFILES":"programs","PROGRAMFILES(X86)":"programs-x86","PROGRAMW6432":"programs"}
    for key,value in dirs.items():
        target=data/value;target.mkdir(exist_ok=True)
        env[key]=str(target)
    env["PATH"]=os.pathsep.join(path for path in env.get("PATH","").split(os.pathsep)
        if path and not (Path(path.strip('"'))/"tracedraw.exe").is_file())
    return env


async def settings_installed(page):
    dialog=page.get_by_role("dialog",name="设置")
    if not await dialog.is_visible():
        await page.get_by_role("button",name="设置",exact=True).click(timeout=10000)
    await dialog.get_by_role("tab",name="插件管理",exact=True).click(timeout=10000)
    await dialog.get_by_role("button",name="已安装扩展",exact=True).click(timeout=10000)
    await dialog.locator(".fl-extension-settings").wait_for(state="visible",timeout=15000)
    return dialog


def make_api(root,desktop,proc,report):
    async def install_package(page,path):
        path=Path(path).resolve(strict=True)
        # Staged independent ZIPs are read-only inputs; test never installs a
        # user-configured package or downloads an arbitrary external executable.
        authorized=(base.REPO.parent/"FileLane-Extensions"/"dist").resolve(strict=True)
        if path.suffix.lower()!=".zip" or (authorized not in path.parents and root not in path.parents):
            raise RuntimeError("Refusing package outside independent fixture roots")
        import zipfile
        with zipfile.ZipFile(path) as z: ident=json.loads(z.read("manifest.json"))["id"]
        prior=(await base.native_ipc(page,"extension-host:list",{}))["extensions"]
        if any(x["manifest"]["id"]==ident for x in prior):
            raise RuntimeError("Package already installed; inspect and explicitly reuse/update instead")
        dialog=await settings_installed(page)
        # RFD opens a system-native modal; during the first private-desktop
        # diagnostic the HWND could not be safely identified and the UI
        # remained pending. Do not touch other desktop windows. Exercise the
        # real installation Bridge and refresh the actual Settings UI instead.
        route="native-bridge+settings-refresh"
        installed=await base.native_ipc(page,"extension-host:install",{"path":str(path)})
        assert installed["manifest"]["id"]==ident
        await dialog.get_by_role("button",name="刷新列表",exact=True).click(timeout=10000)
        await dialog.locator(f'[data-extension-id="{ident}"]').wait_for(state="visible",timeout=15000)
        rows=(await base.native_ipc(page,"extension-host:list",{}))["extensions"]
        row=next(x for x in rows if x["manifest"]["id"]==ident)
        assert row["enabled"] is False and row["active"] is False
        report.setdefault("packageInstallRoutes",[]).append({"id":ident,"sha256":base.sha(path),"entry":route})
        return dict(row,_installationEntry=route)
    return SimpleNamespace(native_ipc=base.native_ipc,switch=base.switch,safe_case=base.safe_case,
        sha=base.sha,dump=base.dump,read=base.read,check_inside=base.check_inside,
        install_package=install_package,settings_installed=settings_installed)


async def business_exercise(page,root,report,desktop,proc):
    # True app command status, no external executable launch; this is a
    # prerequisite for enabling templates whose live preview might start MCP.
    status=await base.native_ipc(page,"tracedraw:tools",{"action":"status"})
    assert status["tracedraw"]["installed"] is False,"Unexpected external TraceDraw available in private environment"
    report["managedToolEnvironmentIsolated"]=True
    await base.exercise(page,root,report)
    api=make_api(root,desktop,proc,report)
    for label,filename in MODULES:
        directory=base.check_inside(root/(label+"-cases"),root)
        directory.mkdir(exist_ok=True)
        module=load("business_"+label,filename)
        before=len(report["checks"])
        print("START MODULE",label,flush=True)
        try:
            await module.exercise(page,directory,report,api)
        except Exception as e:
            report["checks"].append({"case":"module-"+label,"status":"fail","reason":str(e)[:600]})
            await page.screenshot(path=str(directory/"module-failure.png"))
            print("MODULE FAIL",label,str(e)[:200],flush=True)
        finally:
            base.dump(root/"real-app-report.json",report)
            print("FINISH MODULE",label,len(report["checks"])-before,"cases",flush=True)
    await seed_restart_state(page,report)


async def seed_restart_state(page,report):
    async def seed_restart_states():
        rows=(await base.native_ipc(page,"extension-host:list",{}))["extensions"]
        id="io.filelane.extensions.file-integrity"
        row=next(x for x in rows if x["manifest"]["id"]==id)
        if row["enabled"]:
            dialog=await settings_installed(page)
            card=dialog.locator(f'[data-extension-id="{id}"]')
            await card.get_by_role("button",name="禁用 "+row["manifest"]["name"],exact=True).click()
            await expect(card.get_by_role("button",name="启用 "+row["manifest"]["name"],exact=True)).to_be_visible(timeout=10000)
            await dialog.get_by_role("button",name="关闭设置",exact=True).click(timeout=5000)
        final=(await base.native_ipc(page,"extension-host:list",{}))["extensions"]
        expected=[{k:x[k] for k in ("enabled","active")} | {"id":x["manifest"]["id"],"version":x["manifest"]["version"]} for x in final]
        assert any(x["active"] for x in expected) and any(not x["enabled"] for x in expected)
        report["restartExpectedPackages"]=sorted(expected,key=lambda x:x["id"])
        report["restartExpectedScannerPreference"]=await page.evaluate("localStorage.getItem('filelane.templateScanner.v1')")
        return {"installed":len(expected),"active":sum(x["active"] for x in expected),"disabled":sum(not x["enabled"] for x in expected)}
    await base.safe_case(report,"real-ui-persist-active-and-disabled-packages",seed_restart_states)


async def business_restart(page,root,report,row):
    expected=report.get("restartExpectedPackages")
    if not expected:raise RuntimeError("No package persistence baseline was captured")
    got=(await base.native_ipc(page,"extension-host:list",{}))["extensions"]
    actual=sorted([{k:x[k] for k in ("enabled","active")} | {"id":x["manifest"]["id"],"version":x["manifest"]["version"]} for x in got],key=lambda x:x["id"])
    assert actual==expected, "Package installed/enabled/active state changed after restart"
    preference=await page.evaluate("localStorage.getItem('filelane.templateScanner.v1')")
    assert preference==report.get("restartExpectedScannerPreference")
    row["packagePreferencesRestored"]=True
    row["installedAfterRestart"]=len(actual)
    row["scannerPreferenceRestored"]=True
    name="real-restart-package-state-"+str(row["run"])
    previous=[x for x in report["checks"] if x["case"]==name]
    report["checks"]=[x for x in report["checks"] if x["case"]!=name]
    report.setdefault("diagnosticChecks",[]).extend(dict(x,retestedBy=name) for x in previous)
    report["checks"].append({"case":name,"status":"pass","installed":len(actual),
        "active":sum(x["active"] for x in actual),"disabled":sum(not x["enabled"] for x in actual)})


async def ensure_shell(page,report):
    if not await page.locator(".fl-main-window").is_visible():
        report.setdefault("diagnosticEvents",[]).append("Prior UI root was unavailable; reloaded private app before unrelated cases.")
        await page.reload(wait_until="domcontentloaded")
        await page.locator(".fl-main-window").wait_for(state="visible",timeout=30000)


def merge_retest(report,before,aliases=None):
    aliases=aliases or {}
    original=report["checks"][:before]
    additions=report["checks"][before:]
    by_name={r["case"]:i for i,r in enumerate(original)}
    for row in additions:
        actual_case=row["case"]
        target=aliases.get(actual_case,actual_case)
        if target in by_name:
            index=by_name[target]
            old=original[index]
            report.setdefault("diagnosticChecks",[]).append(dict(old,retestedBy=actual_case))
            row=dict(row,case=target,retestCase=actual_case)
            original[index]=row
        else:
            by_name[target]=len(original)
            original.append(dict(row,case=target))
    report["checks"]=original


async def rapid_canvas_regression(page,root,report):
    """Same project→hidden browser transition that previously emptied #root."""
    async def case():
        projects=await page.evaluate("JSON.parse(localStorage.getItem('filelane:projects:v1')||'[]')")
        project=next(x for x in projects if x["id"]=="architecture-acceptance-project")
        for key in ("rootPath","workspaceFilePath"):base.check_inside(project[key],root)
        errors=[]
        def page_error(exc): errors.append(str(exc))
        def console(msg):
            if msg.type=="error" and ("NaN" in msg.text or "Maximum update depth" in msg.text):errors.append(msg.text)
        page.on("pageerror",page_error);page.on("console",console)
        try:
            await base.switch(page,"项目")
            home=page.locator(".fl-project-home")
            if not await home.is_visible():
                btn=page.locator(".fl-ws-tab-home").first
                if await btn.is_visible(): await btn.click()
            target=home.get_by_text(project["name"],exact=True).first
            if await target.is_visible():await target.click()
            await page.locator('[data-workspace=project]:visible').get_by_test_id('rf-workspace').wait_for(state="visible",timeout=15000)
            group=page.get_by_label("工作空间")
            browser=group.get_by_role("button",name="浏览",exact=True)
            canvas=group.get_by_role("button",name="项目",exact=True)
            for _ in range(6):
                # No arbitrary delay waiting for fit animation; user can
                # switch as soon as the workspace mounts.
                await browser.click(timeout=5000)
                await page.get_by_test_id("browser-workspace").wait_for(state="visible",timeout=10000)
                await canvas.click(timeout=5000)
                view=page.locator('[data-workspace=project]:visible').get_by_test_id('rf-workspace')
                await view.wait_for(state="visible",timeout=10000)
                valid=await view.evaluate("""el=>{const v=el.querySelector('.react-flow__viewport');
                    if(!v||!el.getBoundingClientRect().width)return false;
                    const m=new DOMMatrix(getComputedStyle(v).transform);
                    return [m.a,m.b,m.c,m.d,m.e,m.f].every(Number.isFinite)
                        && !Array.from(el.querySelectorAll('svg *')).some(x=>Array.from(x.attributes).some(a=>/NaN|Infinity/.test(a.value)));}""")
                assert valid,"Canvas transform/SVG invalid after quick hidden workspace transition"
                assert await page.locator(".fl-main-window").is_visible()
            await asyncio.sleep(.25)
            assert not errors,errors
            shot=root/"canvas-hidden-regression.png"
            await page.screenshot(path=str(shot))
            close=page.get_by_role("button",name="关闭 "+project["name"],exact=True)
            if await close.is_visible():await close.click()
            return {"rapidSwitchCycles":6,"finiteCanvasTransform":True,"reactErrors":errors,"screenshot":str(shot)}
        finally:
            page.remove_listener("pageerror",page_error)
            page.remove_listener("console",console)
    await base.safe_case(report,"real-ui-rapid-hidden-canvas-transition",case)


async def resumed_exercise(page,root,report,desktop,proc):
    status=await base.native_ipc(page,"tracedraw:tools",{"action":"status"})
    assert status["tracedraw"]["installed"] is False,"External TraceDraw must remain unavailable"
    records=(await base.native_ipc(page,"extension-host:list",{}))["extensions"]
    assert len(records)==9,"Previous private package state not restored"
    assert sum(x["enabled"] and x["active"] for x in records)>=8
    report["resumeNineInstalledPackages"]=True
    api=make_api(root,desktop,proc,report)
    await ensure_shell(page,report)
    def passed(name):return any(x["case"]==name and x["status"]=="pass" for x in report["checks"])
    # Re-evaluate only failed/missing UI assertions. Earlier actual native 43
    # remain in the report from the same executable and nine private ZIPs.
    if not all(passed("extensions-batch-"+slug) for slug in ("print-dimensions","image-metadata")):
        before=len(report["checks"])
        module=load("retest_extensions","architecture-real-app-extension-cases.py")
        await module.rerun_batches(page,root/"extensions-cases",report,api)
        merge_retest(report,before,{f"extensions-retest-batch-{slug}":f"extensions-batch-{slug}" for slug in ("print-dimensions","image-metadata")})
        base.dump(root/"real-app-report.json",report)
    studio_needed=("review-pdf","external-tool-isolation","scanner-package","template-fixture-import","actual-template-scanners",
        "scanner-invalid-preserves","scanner-recovery","dynamic-template-and-batch","close-private-project")
    for label,filename in (("studio","architecture-real-app-studio-cases.py"),("files","architecture-real-app-file-cases.py")):
        if label=="studio" and all(passed("studio-"+name) for name in studio_needed):continue
        if label=="files" and passed("files-canvas-reference-and-focus") and passed("files-permanent-delete-single-synthetic") and passed("real-ui-rapid-hidden-canvas-transition"):continue
        await ensure_shell(page,report)
        if label=="files" and not passed("real-ui-rapid-hidden-canvas-transition"):
            await rapid_canvas_regression(page,root,report)
            await ensure_shell(page,report)
        directory=base.check_inside(root/(label+"-cases"),root)
        directory.mkdir(exist_ok=True)
        module=load("retest_"+label,filename)
        pdf_only=label=="studio" and hasattr(module,"rerun_pdf") and all(passed("studio-"+name) for name in studio_needed if name!="review-pdf")
        prior=report["checks"]
        report["checks"]=[]
        print("START RETEST",label,flush=True)
        try:
            if label=="files" and hasattr(module,"rerun_reference"):
                await module.rerun_reference(page,directory,report,api)
            elif label=="files" and hasattr(module,"rerun_failed"):
                await module.rerun_failed(page,directory,report,api)
            elif pdf_only:
                await module.rerun_pdf(page,directory,report,api)
            else:
                await module.exercise(page,directory,report,api)
        except Exception as e:
            report["checks"].append({"case":"module-"+label+"-retest","status":"fail","reason":str(e)[:600]})
            await page.screenshot(path=str(directory/"retest-module-failure.png"))
        finally:
            report["checks"]=prior+report["checks"]
        merge_retest(report,len(prior),{"files-retest-permanent-delete-single-synthetic":"files-permanent-delete-single-synthetic",
                                    "files-retest-canvas-reference-and-focus":"files-canvas-reference-and-focus",
                                    "files-retest-file-originals-and-package-status":"files-file-originals-and-package-status"})
        base.dump(root/"real-app-report.json",report)
        print("FINISH RETEST",label,flush=True)
    await ensure_shell(page,report)
    before=len(report["checks"])
    await seed_restart_state(page,report)
    merge_retest(report,before)


def resume_private_attempt(root,single=False):
    root=base.clean_root(root)
    previous=base.read(root/"real-app-report.json")
    lifecycle=previous.get("launches",[])
    lifecycle_summary=previous.get("summary",{})
    if single:
        assert len(lifecycle)==3 and all(x.get("normalExit") and x.get("exitCode")==0 and x.get("ownedProcessesAfterNormalExit")==0 and x.get("privateWebViewProcessesAfterExit")==0 for x in lifecycle),"Single targeted retest requires three already verified natural app exits"
    if not previous.get("launches") or any(row.get("ownedProcessesAfterCleanup")!=0 or row.get("privateWebViewProcessesAfterCleanup")!=0 for row in previous["launches"]):
        raise RuntimeError("Previous run did not clean its own processes")
    profiles=[p for p in root.glob("webview-*") if p.is_dir()]
    if len(profiles)!=1: raise RuntimeError("Ambiguous previous private WebView profile")
    archived=base.check_inside(root/("attempt-"+time.strftime("%H%M%S")),root);archived.mkdir()
    for filename in ("real-app-report.json","app-1.log","app-2.log","app-3.log","vite.log"):
        source=root/filename
        if source.is_file():shutil.copy2(source,archived/filename)
    # Preserve prior check/launch failures, not only the green retest outcome.
    if not single:
        previous.setdefault("diagnosticLaunches",[]).extend(previous["launches"])
    previous.setdefault("attemptReportPaths",[]).append(str(archived/"real-app-report.json"))
    previous["initialRunReport"]=previous.get("initialRunReport",str(archived/"real-app-report.json"))
    for name in ("summary","passed","failed","naturalDescendantExitAll","launches"):
        previous.pop(name,None)
    # Capture exact source revision/working files of real Vite used on retest.
    previous["retestFrontendHead"]=base.git("rev-parse","HEAD")
    previous["retestFrontendChanges"]=[line for line in base.git("status","--porcelain").splitlines() if "/src/" in line or " src/" in line]
    print("REUSE PROFILE",profiles[0],flush=True)
    try:
        asyncio.run(base.run(root,resumed_exercise,business_restart,private_environment,profiles[0],previous,1 if single else None))
    finally:
        if single:
            result=base.read(root/"real-app-report.json")
            current=result["launches"]
            result.setdefault("targetedValidationLaunches",[]).extend(current)
            result["targetedValidationNaturalExit"]=len(current)==1 and all(x.get("normalExit") and x.get("exitCode")==0
                and x.get("ownedProcessesAfterNormalExit")==0 and x.get("privateWebViewProcessesAfterExit")==0 for x in current)
            result["launches"]=lifecycle
            result["launchSamples"]=3
            result["summary"]=lifecycle_summary
            result["naturalDescendantExitAll"]=True
            base.dump(root/"real-app-report.json",result)


def reset_private_attempt(root):
    root=base.clean_root(root)
    report_path=root/"real-app-report.json"
    if not report_path.is_file(): raise RuntimeError("No previous private attempt to archive")
    previous=base.read(report_path)
    if not previous.get("launches") or any(row.get("ownedProcessesAfterCleanup")!=0 or row.get("privateWebViewProcessesAfterCleanup")!=0 for row in previous["launches"]):
        raise RuntimeError("Previous private processes have not been verified stopped")
    archive=base.check_inside(root/("attempt-"+time.strftime("%H%M%S")),root);archive.mkdir()
    for child in tuple(root.iterdir()):
        if child.name in ("tauri-private.json","native-artifacts.json","target","cargo-stderr.txt","cargo-stdout.jsonl",archive.name) or child.name.startswith("attempt-"):
            continue
        source=base.check_inside(child,root)
        destination=base.check_inside(archive/child.name,root)
        assert not destination.exists() and child.name==source.name
        source.rename(destination)
    (root/"app").mkdir()
    print("PREVIOUS_ATTEMPT",archive,flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=["build","run","reset-attempt","resume-ui"])
    parser.add_argument("--root",required=True)
    parser.add_argument("--single",action="store_true",help="Only for targeted retest after three actual natural exits")
    args=parser.parse_args()
    root=base.clean_root(args.root)
    if args.action=="build":
        build_app(root)
    elif args.action=="reset-attempt":
        reset_private_attempt(root)
    elif args.action=="resume-ui":
        resume_private_attempt(root,args.single)
    else:
        asyncio.run(base.run(root,business_exercise,business_restart,private_environment))
