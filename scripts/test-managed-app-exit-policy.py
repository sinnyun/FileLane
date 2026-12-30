"""Actual browser and Rust policy acceptance, without running any user software.

Uses a temporary app registry, a test-only Rust policy bridge, and an isolated
Chromium. The displayed app statuses represent synthetic installed/uninstalled
examples; only their exit policy is served by real Rust. Every launch, install,
network update and external shell command is blocked.
"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location("studio_visual", Path(__file__).with_name("test-tracedraw-studio-visual.py"))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

HOOK = """
window.appPolicyKernel=kernel;
kernel.bridge.setMockHandler('apps:manage', (args={}) => window.appPolicyCall(args));
kernel.bridge.setMockHandler('library:tools', () => ({activeMounts:[]}));
return kernel;
"""

def fixture_app(id,name,category,install,launchable,integration="none"):
    # Purely synthetic paths; no real programs are touched by the example catalog.
    return {
        "spec":{"id":id,"name":name,"category":category,"description":"合成退出策略验收项目",
                "homepageUrl":"https://example.invalid/fixture","builtin":True,
                "integrationKind":integration,"source":{"kind":"manualPage","downloadPageUrl":"https://example.invalid/fixture"},
                "installKind":"portableExe" if launchable else "installerMsi"},
        "installed":install,"source":"managed" if install else "none",
        "path":"C:/SyntheticApps/"+id+".exe" if install and launchable else None,
        "managedDir":"C:/SyntheticApps","customPath":None,"installedVersion":None,
        "latestVersion":None,"latestReleaseUrl":None,"downloaded":None,
        "hasUpdate":False,"launchable":launchable,"minimumVersion":None,"versionOk":True,"error":None,
    }


FIXTURES=[
    fixture_app("tracedraw","TraceDraw","builtin",True,True,"tracedraw"),
    fixture_app("argus","Argus","system",True,True),
    fixture_app("zed","Zed","dev",False,False),
    fixture_app("zpaqfranz","zpaqfranz","builtin",True,True,"zpaq"),
    fixture_app("winfsp","WinFsp","builtin",True,False,"winfsp"),
]
INITIAL={
    "unknownFixturePlugin":{"preserve":True,"name":"untouched"},
    "mirrorPrefix":"",
    "appOverrides":{"tracedraw":{"installedVersion":"fixture-old"},"argus":{"installedAsset":"fixture-old.zip","closeOnExit":True}},
}

class Session:
    def __init__(self,work,bridge):
        self.work=work; self.bridge=bridge
        self.config=work/"config.json"; self.config.write_text(json.dumps(INITIAL,ensure_ascii=False,indent=2),encoding="utf8")
        self.ops=[]; self.checks=[]; self.lock=threading.Lock(); self.delay_next=False; self.fail_next=False

    def check(self,title,**evidence):
        self.checks.append({"check":title,**evidence})
        print("PASS",title,json.dumps(evidence,ensure_ascii=False),flush=True)

    def config_value(self):
        return json.loads(self.config.read_text(encoding="utf8"))

    def native(self,req):
        # Test-only adapter is restricted in Rust to a named fresh OS-temp root.
        assert req.get("action") in ("status","setCloseOnExit")
        result=self.work/"result.json"
        if result.exists(): result.unlink()
        (self.work/"input.json").write_text(json.dumps(req),encoding="utf8")
        child=subprocess.run([str(self.bridge),"temporary_app_manager_policy_bridge","--ignored","--nocapture"],env={**os.environ,"FL_APP_POLICY_TMP":str(self.work)}, stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=60,creationflags=base.FLAGS)
        if child.returncode or not result.exists():
            raise RuntimeError(child.stdout.decode("utf8",errors="replace")[-2200:])
        return json.loads(result.read_text(encoding="utf8"))

    def direct(self,req):
        with self.lock: return self.native(req)

    def call(self,req=None):
        req=dict(req or {})
        with self.lock:
            assert req.get("action") in ("status","setCloseOnExit"), f"Blocked unexpected managed-app request: {req!r}"
            self.ops.append(req)
            if req["action"]=="setCloseOnExit":
                assert req.get("appId") in {f["spec"]["id"] for f in FIXTURES}
                assert type(req.get("closeOnExit")) is bool
                if self.delay_next:
                    self.delay_next=False; time.sleep(1.1)
                if self.fail_next:
                    self.fail_next=False; time.sleep(.15); raise RuntimeError("isolated simulated write failure")
            policy=self.native(req)
            if policy.get("error"):
                raise RuntimeError(policy["error"])
            mapping={app["appId"]:app for app in policy["apps"]}
            return {"apps":[{**f,**{key:mapping[f["spec"]["id"]][key] for key in ("closeOnExit","closeOnExitSupported","lifecycleKind")}} for f in FIXTURES],
                    "settings":{"storageDir":"C:/SyntheticApps","defaultStorageDir":"C:/SyntheticApps","mirrorPrefix":""}}

    def report(self,error=None):
        f=self.work/"results.json";f.write_text(json.dumps({"checks":self.checks,"bridgeActions":self.ops,"error":error},ensure_ascii=False,indent=2),encoding="utf8")
        print(f,flush=True)


def run(page,s,url):
    page.set_default_timeout(8000)
    page.expose_function("appPolicyCall",s.call)
    def activate_app_manager(route):
        response=route.fetch(timeout=45000)
        body=response.text()
        if "/src/App.tsx" in route.request.url:
            assert "return kernel;" in body
            body=body.replace("return kernel;",HOOK,1)
        else:
            assert "ctx.bridge.isTauri()" in body
            body=body.replace("ctx.bridge.isTauri()","true")
        route.fulfill(response=response,body=body)
    page.route(re.compile(r"/src/(App\.tsx|plugins/feature-app-manager/index\.tsx?)(\?.*)?$"),activate_app_manager)
    def allow_request(route):
        u=route.request.url
        if u.startswith(url+"/") or u.startswith(("data:","blob:","about:")): route.continue_()
        else: route.abort()
    page.context.route("**/*",allow_request)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(url,wait_until="domcontentloaded",timeout=45000)
    page.wait_for_load_state("networkidle",timeout=45000)
    button=lambda label:page.get_by_role("button",name=label,exact=True)
    toggle=lambda name:page.get_by_role("switch",name=name+" 随 FileLane 退出",exact=True)
    def open_settings():
        button("设置").click()
        page.get_by_role("tab",name="应用与更新",exact=True).click()
        entree=button("打开应用与工具管理")
        if entree.count():
            entree.click()
            # A separate concurrently implemented settings entry can leave the
            # native-modal Settings overlay open above the app manager.
            close_settings=button("关闭设置")
            if close_settings.is_visible(): close_settings.click()
        expect(page.get_by_role("tab",name="应用目录",exact=True)).to_be_visible(timeout=10000)
        expect(toggle("TraceDraw")).to_be_visible(timeout=15000)
    def shot(name,target=None):
        if target is not None: target.scroll_into_view_if_needed()
        page.wait_for_timeout(80)
        page.screenshot(path=s.work/(name+".png"))
    def search(text):
        page.get_by_label("搜索应用或工具",exact=True).fill(text)
    def card(name):
        return page.locator("article").filter(has=page.get_by_text(name,exact=True))
    def category(name,text):
        return card(name).get_by_text(text,exact=True)
    def complete(name, checked):
        val=toggle(name)
        if checked: expect(val).to_be_checked(timeout=15000)
        else: expect(val).not_to_be_checked(timeout=15000)
        expect(val).to_be_enabled(timeout=15000)
    def set_policy(name, value):
        val=toggle(name)
        # A launched process is deliberately never operated. Only this configuration switch.
        if val.is_checked()!=value: val.click()
        complete(name,value)
    def save_ops():
        return [r for r in s.ops if r["action"]=="setCloseOnExit"]
    native_initial={p["appId"]:p for p in s.direct({"action":"status"})["apps"]}
    keys=("tracedraw","argus","zed","zpaqfranz","winfsp")
    assert all(native_initial[k]["closeOnExit"] is False for k in keys)
    assert native_initial["tracedraw"]["closeOnExitSupported"] is True
    assert native_initial["tracedraw"]["lifecycleKind"]=="collaborative"
    assert all(native_initial[k]["closeOnExitSupported"] is False for k in ("argus","zed","zpaqfranz","winfsp"))
    assert all(native_initial[k]["lifecycleKind"]=="independent" for k in ("argus","zed"))
    assert all(native_initial[k]["lifecycleKind"]=="internal" for k in ("zpaqfranz","winfsp"))
    assert "quicklook" not in native_initial, "System preview is not the managed application launcher"
    # Audit the sole ownership-registration call site. Installer/download,
    # QuickLook and TraceDraw's internal MCP paths must never register Child handles.
    sites=[]
    for source in (base.ROOT/"src-tauri/src").rglob("*.rs"):
        code=source.read_text(encoding="utf8")
        if "lifecycle::record_verified_launch(" in code:
            sites.append((source.relative_to(base.ROOT).as_posix(),code.count("lifecycle::record_verified_launch(")))
            segment=code[code.index('"launch" => {'):code.index('"pickCustomPath" => {')]
            assert "link_exit && lifecycle::managed_entry_allowed" in segment
            assert "collaborative_launch::launch_owned(" in segment
            assert "independent_launch::launch(" in segment
            assert "cmd.spawn()" not in segment
    assert sites==[("src-tauri/src/core/managed_apps.rs",1)],sites
    s.check("registration boundary: explicit collaborative opt-in only; ordinary/default-off use independent launch; installer, QuickLook and internal background never register",sites=sites)
    s.check("native policy defaults: all false, ordinary legacy opt-in ignored; three explicit lifecycle kinds",
            defaults={k:native_initial[k]["closeOnExit"] for k in keys})
    open_settings()
    expect(toggle("TraceDraw")).not_to_be_checked()
    assert all(toggle(n).count()==0 for n in ("Argus","Zed","zpaqfranz","WinFsp"))
    search("Argus");expect(category("Argus","独立软件 · 独立启动，关闭 FileLane 不影响")).to_be_visible()
    shot("05-ordinary-independent",category("Argus","独立软件 · 独立启动，关闭 FileLane 不影响"))
    card("Argus").screenshot(path=s.work/"05-ordinary-card.png")
    search("Zed");expect(category("Zed","独立软件 · 独立启动，关闭 FileLane 不影响")).to_be_visible()
    search("zpaqfranz");expect(category("zpaqfranz","内部工具 · 按 FileLane 内部生命周期管理")).to_be_visible()
    shot("06-internal-excluded",category("zpaqfranz","内部工具 · 按 FileLane 内部生命周期管理"))
    card("zpaqfranz").screenshot(path=s.work/"06-internal-card.png")
    search("WinFsp");expect(category("WinFsp","内部工具 · 按 FileLane 内部生命周期管理")).to_be_visible()
    search("TraceDraw");expect(toggle("TraceDraw")).to_be_visible()
    shot("01-default-off",toggle("TraceDraw"))
    s.check("settings distinguish collaboration, independent and internal tools; only TraceDraw has a default-off switch")
    # The synchronous Python bridge can finish before Playwright's click command
    # returns. Observe transient DOM changes from the actual browser itself.
    page.evaluate("""()=>{window.policyBusyEvidence={disabled:false,saving:false};
      const check=()=>{const i=document.querySelector('input[aria-label="TraceDraw 随 FileLane 退出"]');
        if(i?.disabled)window.policyBusyEvidence.disabled=true;
        if(document.body.innerText.includes('保存中…'))window.policyBusyEvidence.saving=true;};
      window.policyBusyObserver=new MutationObserver(check);
      window.policyBusyObserver.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});}""")
    s.delay_next=True
    toggle("TraceDraw").click()
    complete("TraceDraw",True)
    observed=page.evaluate("()=>{window.policyBusyObserver.disconnect();return window.policyBusyEvidence;}")
    assert observed=={"disabled":True,"saving":True},observed
    assert save_ops()[-1]=={"action":"setCloseOnExit","appId":"tracedraw","closeOnExit":True}
    assert s.config_value()["appOverrides"]["tracedraw"]["closeOnExit"] is True
    shot("02-opt-in",toggle("TraceDraw"))
    toggle("TraceDraw").locator("xpath=ancestor::article[1]").screenshot(path=s.work/"02-opt-in-card.png")
    assert s.config_value()["appOverrides"]["argus"]["closeOnExit"] is True  # raw legacy setting ignored, not overwritten
    s.check("collaborative app opt-in persisted; disabled during saving; no ordinary app setting or launch called",mutations=save_ops())
    close_apps=button("关闭应用与工具管理")
    if close_apps.count(): close_apps.click()
    close_settings=button("关闭设置")
    if close_settings.count(): close_settings.click()
    page.reload(wait_until="domcontentloaded",timeout=45000)
    open_settings()
    expect(toggle("TraceDraw")).to_be_checked()
    search("TraceDraw");shot("03-after-reopen",toggle("TraceDraw"))
    before=s.config.read_bytes()
    s.fail_next=True
    toggle("TraceDraw").click()
    expect(page.get_by_role("alert").filter(has_text="isolated simulated write failure").first).to_be_visible(timeout=15000)
    complete("TraceDraw",True)
    assert s.config.read_bytes()==before
    shot("04-write-failure",page.get_by_role("alert").filter(has_text="isolated simulated write failure").first)
    s.check("failed write explicitly shown, switch reflects actual persisted state")
    set_policy("TraceDraw",False)
    assert s.config_value()["appOverrides"]["tracedraw"]["closeOnExit"] is False
    button("刷新状态").click()
    expect(toggle("TraceDraw")).not_to_be_checked()
    before=s.config.read_bytes()
    for id in ("argus","zed","zpaqfranz","winfsp","no-such-fixture"):
        unsupported=s.direct({"action":"setCloseOnExit","appId":id,"closeOnExit":True})
        assert unsupported.get("error"),unsupported
        assert s.config.read_bytes()==before
    conf=s.config_value()
    assert conf["unknownFixturePlugin"]==INITIAL["unknownFixturePlugin"] and conf["appOverrides"]["tracedraw"]["installedVersion"]=="fixture-old"
    assert conf["appOverrides"]["argus"]["installedAsset"]=="fixture-old.zip"
    assert not errors,errors
    s.check("unsupported/unknown IDs rejected by actual backend; non-policy config keys preserved; no actual user app/installer launched")


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bridge-exe",type=Path,required=True); p.add_argument("--chromium",type=Path)
    p.add_argument("--native",action="store_true",help="Run only the known synthetic Rust policy tests and private-desktop close lifecycle acceptance")
    a=p.parse_args(); exe=a.bridge_exe.resolve(strict=True)
    work=Path(tempfile.mkdtemp(prefix="FileLane-app-policy-")).resolve()
    print("Evidence:",work,flush=True)
    s=Session(work,exe)
    proc,log,url=base.startup(work)
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,executable_path=str(a.chromium.resolve()) if a.chromium else None)
            try:
                page=browser.new_page(viewport={"width":1440,"height":980},accept_downloads=False)
                try:run(page,s,url)
                except Exception as exc:
                    s.report(str(exc));print(page.locator("body").inner_text()[-2400:],flush=True);page.screenshot(path=work/"failed.png");raise
            finally:browser.close()
        if a.native:
            # Deliberately allow only these reviewed, synthetic fixtures. Never
            # run an arbitrary ignored/native test which could launch a real app.
            cases=[
                ("policy",["core::managed_apps::lifecycle::tests::"]),
                ("private-window",["--ignored","--exact","core::managed_apps::lifecycle::win::tests::private_desktop_normal_close_is_owned_opt_in_and_nonblocking"]),
            ]
            for name, args in cases:
                command=[str(exe),*args,"--nocapture","--test-threads=1"]
                proc_native=subprocess.run(command,capture_output=True,timeout=180,creationflags=base.FLAGS)
                native_log=(proc_native.stdout+proc_native.stderr).decode("utf8",errors="replace")
                (work/("native-"+name+".txt")).write_text(native_log,encoding="utf8")
                assert proc_native.returncode==0 and not re.search(r"test result: ok\. 0 passed",native_log),native_log
                summary=next((line for line in reversed(native_log.splitlines()) if "test result:" in line),"")
                s.check("compiled synthetic native test",case=name,summary=summary)
        s.report()
    except Exception as exc:
        if not (work/"results.json").exists():s.report(str(exc))
        raise
    finally:proc.terminate();proc.wait(timeout=15);log.close()
if __name__=="__main__":main()
