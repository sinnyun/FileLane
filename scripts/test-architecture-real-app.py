"""Real hidden Windows FileLane dev entry acceptance, isolated profile and artifact target.

Usage from project root:
  python -B scripts/test-architecture-real-app.py prepare
  python -B scripts/test-architecture-real-app.py build --root <printed TEMP path>
  python -B scripts/test-architecture-real-app.py run --root <printed TEMP path>

Requires existing Bun/Node/Rust dependencies, Python psutil + Playwright, WebView2.
No ordinary FileLane window, desktop input, real project data or external apps.
"""
import argparse
import asyncio
import hashlib
import json
import mmap
import os
from pathlib import Path
import re
import shutil
import socket
import statistics
import subprocess
import tempfile
import time
import urllib.request
import uuid

import psutil
from playwright.async_api import async_playwright, expect

REPO = Path(__file__).resolve().parents[1]
PREFIX = "filelane-architecture-acceptance-"
NATIVE_TARGETS = ["extension_host_runtime", "extension_host_modes", "zero_plugin_host"]
SAMPLES = 3
CYCLES = 3
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def clean_root(root):
    root = Path(root).resolve(strict=True)
    if root.parent != Path(tempfile.gettempdir()).resolve() or not root.name.startswith(PREFIX):
        raise RuntimeError("Refusing non-private acceptance root")
    return root


def check_inside(child, root):
    child = Path(child).resolve()
    if child != root and root not in child.parents:
        raise RuntimeError("Refusing path outside private acceptance root")
    return child


def unused_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf8")


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def git(*args):
    return subprocess.check_output(["git", *args], cwd=REPO, encoding="utf8", errors="replace").strip()


def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def prepare():
    root = Path(tempfile.mkdtemp(prefix=PREFIX)).resolve()
    tag = uuid.uuid4().hex
    cfg = dict(
        identifier="dev.filelane.architecture." + tag,
        productName="FileLane Architecture Acceptance",
        build=dict(devUrl=f"http://localhost:{unused_port()}", beforeDevCommand=""),
        app=dict(
            appDirectoriesOverride=str(root / "app"),
            windows=[dict(label="main", title="FileLane architecture private", width=1280,
                          height=840, minWidth=960, minHeight=640, focus=False, visible=False,
                          center=False, resizable=True, decorations=False)],
        ),
    )
    (root / "app").mkdir()
    dump(root / "tauri-private.json", cfg)
    print("PRIVATE_ROOT", root, flush=True)
    return root


def config(root):
    cfg = read(root / "tauri-private.json")
    assert cfg["identifier"].startswith("dev.filelane.architecture.")
    assert Path(cfg["app"]["appDirectoriesOverride"]).resolve() == root / "app"
    assert cfg["app"]["windows"][0]["visible"] is False
    assert cfg["app"]["windows"][0]["focus"] is False
    assert re.fullmatch(r"http://localhost:\d+", cfg["build"]["devUrl"])
    return cfg


def find_artifacts(root, cfg, rows):
    bin_file = root / "target" / "debug" / "filelane.exe"
    if not bin_file.is_file():
        candidates = [Path(a["executable"]) for a in rows if a["target"]["kind"] == ["bin"]
                      and a["target"]["name"] == "filelane" and not a["profile"]["test"]
                      and a.get("executable")]
        if not candidates:
            raise RuntimeError("No actual FileLane executable in cargo output")
        bin_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(candidates[-1], bin_file)
    bin_file = check_inside(bin_file, root)
    with bin_file.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as image:
        assert image.find(cfg["identifier"].encode()) >= 0, "Executable lacks private profile marker"
        assert image.find(cfg["build"]["devUrl"].encode()) >= 0, "Executable lacks private dev URL"
    tests = {}
    for a in rows:
        if not a.get("executable") or not a["profile"]["test"]:
            continue
        target_name = a["target"]["name"]
        if target_name not in NATIVE_TARGETS and target_name != "filelane_lib":
            continue
        source = Path(a["executable"]).resolve()
        # Cargo may report its shared intermediate executable. Copy the exact
        # tested artifact to private storage before another incremental build.
        destination = root / "native-tests" / source.name
        destination.parent.mkdir(exist_ok=True)
        shutil.copy2(source, destination)
        tests[target_name] = str(destination)
    assert all(name in tests for name in NATIVE_TARGETS), tests.keys()
    return bin_file, tests


def build(root):
    cfg = config(root)
    if any(((p.info.get("name") or "").lower() in ("cargo.exe", "rustc.exe")) for p in psutil.process_iter(["name"])):
        raise RuntimeError("Another Rust build is running; refusing duplicate compilation")
    shared = (REPO / "src-tauri" / "target").resolve(strict=True)
    private_target = check_inside(root / "target", root)
    normal_binary = shared / "debug" / "filelane.exe"
    original_normal = sha(normal_binary) if normal_binary.is_file() else None
    # Cargo 1.100: keep final binaries private, while retaining the checkout's
    # normal intermediate build/dependency cache and existing linker settings.
    env = dict(os.environ, CARGO_NET_OFFLINE="true", CARGO_BUILD_BUILD_DIR=str(shared),
               CARGO_TARGET_DIR=str(private_target), TAURI_CONFIG=json.dumps(cfg))
    command = ["cargo", "test", "--locked", "--offline", "--no-run", "--lib"]
    for target in NATIVE_TARGETS:
        command += ["--test", target]
    command += ["--message-format=json"]
    begin = time.perf_counter()
    rows = []
    with (root / "cargo-stderr.txt").open("w", encoding="utf8") as stderr, \
         (root / "cargo-stdout.jsonl").open("w", encoding="utf8") as stdout:
        proc = subprocess.Popen(command, env=env, cwd=REPO / "src-tauri", stdout=subprocess.PIPE,
                                stderr=stderr, text=True, encoding="utf8", errors="replace",
                                creationflags=NO_WINDOW)
        assert proc.stdout is not None
        for line in proc.stdout:
            stdout.write(line)
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if entry.get("reason") == "compiler-artifact":
                rows.append(entry)
            if entry.get("reason") == "compiler-message" and entry["message"]["level"] == "error":
                print(entry["message"].get("rendered"), flush=True)
        if proc.wait() != 0:
            raise RuntimeError("Cargo failed; see cargo-stderr.txt / cargo-stdout.jsonl")
    exe, tests = find_artifacts(root, cfg, rows)
    after_normal = sha(normal_binary) if normal_binary.is_file() else None
    assert after_normal == original_normal, "Ordinary dev executable changed during private target build"
    meta = dict(gitHead=git("rev-parse", "HEAD"), workingTreeModified=bool(git("status", "--porcelain")),
                binary=str(exe), binarySha256=sha(exe), tests=tests,
                elapsedMs=round((time.perf_counter() - begin) * 1000),
                ordinaryDebugBinaryUntouched=True, command=command)
    dump(root / "native-artifacts.json", meta)
    print("ARTIFACTS", meta, flush=True)


def owned_tree(proc, seen):
    try:
        candidates = [proc, *proc.children(recursive=True)] if proc.is_running() else []
    except psutil.NoSuchProcess:
        candidates = []
    for candidate in candidates:
        try:
            seen[candidate.pid] = candidate.create_time()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    result = []
    for pid, created in list(seen.items()):
        try:
            candidate = psutil.Process(pid)
            if abs(candidate.create_time() - created) < .001 and candidate.is_running():
                result.append(candidate)
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return result


def terminate_only_owned(proc, seen):
    alive = owned_tree(proc, seen)
    for p in reversed(alive):
        try:
            p.terminate()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return psutil.wait_procs(alive, timeout=5)[1]


def private_profile_process_count(profile):
    # A detached WebView2 can cease being an immediate child. Verify only the
    # unique private profile token; never report command lines of other apps.
    needle = str(profile).replace("\\", "/").casefold()
    count=0
    for p in psutil.process_iter(["name", "cmdline"]):
        try:
            if (p.info.get("name") or "").casefold() != "msedgewebview2.exe":
                continue
            if any(needle in arg.replace("\\","/").casefold() for arg in (p.info.get("cmdline") or [])):
                count += 1
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return count


class PrivateDesktop:
    """A separate Windows desktop; never make it the input desktop."""
    def __init__(self):
        import ctypes
        from ctypes import wintypes
        self.ctypes=ctypes
        self.user=ctypes.WinDLL('user32',use_last_error=True)
        self.user.CreateDesktopW.restype=wintypes.HANDLE
        self.user.CreateDesktopW.argtypes=(wintypes.LPCWSTR,wintypes.LPCWSTR,
            ctypes.c_void_p,wintypes.DWORD,wintypes.DWORD,ctypes.c_void_p)
        self.user.GetProcessWindowStation.restype=wintypes.HANDLE
        self.user.GetUserObjectInformationW.argtypes=(wintypes.HANDLE,wintypes.INT,
            ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(wintypes.DWORD))
        self.user.CloseDesktop.argtypes=(wintypes.HANDLE,)
        self.user.OpenInputDesktop.restype=wintypes.HANDLE
        self.user.OpenInputDesktop.argtypes=(wintypes.DWORD,wintypes.BOOL,wintypes.DWORD)
        self.user.EnumDesktopWindows.argtypes=(wintypes.HANDLE,ctypes.c_void_p,wintypes.LPARAM)
        self.user.GetWindowThreadProcessId.argtypes=(wintypes.HWND,ctypes.POINTER(wintypes.DWORD))
        self.user.IsWindowVisible.argtypes=(wintypes.HWND,)
        self.short='FileLaneArchitecture-'+uuid.uuid4().hex
        station=self._name(self.user.GetProcessWindowStation())
        self.name=station+'\\'+self.short
        # ReadObjects/CreateWindow/CreateMenu/HookControl/Enumerate/WriteObjects.
        # No SwitchDesktop access requested.
        self.handle=self.user.CreateDesktopW(self.short,None,None,0,0xCF,None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        self.assert_not_input()
    def _name(self,handle):
        from ctypes import wintypes
        buf=self.ctypes.create_unicode_buffer(512)
        size=wintypes.DWORD()
        if not self.user.GetUserObjectInformationW(handle,2,buf,self.ctypes.sizeof(buf),self.ctypes.byref(size)):
            raise self.ctypes.WinError(self.ctypes.get_last_error())
        return buf.value
    def assert_not_input(self):
        active=self.user.OpenInputDesktop(0,False,0x1)
        if not active:
            raise self.ctypes.WinError(self.ctypes.get_last_error())
        try:
            assert self._name(active).casefold()!=self.short.casefold(), "Private desktop became input desktop"
        finally:
            self.user.CloseDesktop(active)
    def verify_pid(self,pid):
        from ctypes import wintypes
        self.assert_not_input()
        own=[]
        callback_type=self.ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
        @callback_type
        def visit(hwnd,_):
            owner=wintypes.DWORD()
            self.user.GetWindowThreadProcessId(hwnd,self.ctypes.byref(owner))
            if owner.value==pid:
                own.append(bool(self.user.IsWindowVisible(hwnd)))
            return True
        if not self.user.EnumDesktopWindows(self.handle,visit,0):
            raise self.ctypes.WinError(self.ctypes.get_last_error())
        assert own,"No private application window on the isolated desktop"
        return {"privateDesktopVerified":True,"privateDesktopWindows":len(own),
                "visibleOnlyInsidePrivateDesktop":sum(own)}
    def close(self):
        if self.handle:
            self.user.CloseDesktop(self.handle)
            self.handle=None


class DesktopProcess:
    """Minimal polling wrapper for a console-subsystem dev EXE, with redirected logs."""
    def __init__(self,exe,root,env,log,desktop):
        import msvcrt
        import win32con
        import win32process
        self.api=win32process
        startup=win32process.STARTUPINFO()
        startup.lpDesktop=desktop.name
        startup.dwFlags=win32con.STARTF_USESHOWWINDOW | win32con.STARTF_USESTDHANDLES
        startup.wShowWindow=win32con.SW_HIDE
        with open(os.devnull,'rb') as null:
            inp=msvcrt.get_osfhandle(null.fileno())
            out=msvcrt.get_osfhandle(log.fileno())
            startup.hStdInput=inp; startup.hStdOutput=out; startup.hStdError=out
            previous={handle:os.get_handle_inheritable(handle) for handle in [inp,out]}
            try:
                for handle in previous: os.set_handle_inheritable(handle,True)
                self.handle,thread,self.pid,_=win32process.CreateProcess(str(exe),
                    subprocess.list2cmdline([str(exe)]),None,None,True,NO_WINDOW,env,str(root),startup)
                thread.Close()
            finally:
                for handle,value in previous.items(): os.set_handle_inheritable(handle,value)
    def poll(self):
        code=self.api.GetExitCodeProcess(self.handle)
        return None if code==259 else code
    def close(self):
        self.handle.Close()


async def endpoint_ready(url, child, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError("Private process exited before startup")
        try:
            with urllib.request.urlopen(url, timeout=.3) as response:
                if response.status == 200:
                    return
        except (OSError, ValueError):
            pass
        await asyncio.sleep(.10)
    raise TimeoutError("Private local endpoint not ready: " + url)


async def native_ipc(page, command, payload=None):
    return await page.evaluate("""([command,payload])=>window.__TAURI_INTERNALS__.invoke('ipc_invoke',{command,payload})""",
                               [command, payload])


def process_values(proc, seen):
    rows = {}
    for p in owned_tree(proc, seen):
        try:
            times = p.cpu_times()
            rows[p.pid] = dict(cpu=times.user + times.system, rss=p.memory_info().rss)
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return rows


async def idle(proc, seen):
    await asyncio.sleep(2)
    result = []
    for _ in range(3):
        a = process_values(proc, seen)
        psutil.cpu_percent(interval=None)
        start = time.perf_counter()
        await asyncio.sleep(1)
        system_cpu = psutil.cpu_percent(interval=None)
        b = process_values(proc, seen)
        dt = time.perf_counter() - start
        result.append(dict(
            oneCoreCpuPct=round(sum(max(0, b[k]["cpu"] - a[k]["cpu"]) for k in a.keys() & b.keys()) / dt * 100, 2),
            systemCpuPct=system_cpu,
            combinedRssMiB=round(sum(v["rss"] for v in b.values()) / 2**20, 2),
            rootRssMiB=round(b.get(proc.pid, {}).get("rss", 0) / 2**20, 2),
            childCount=max(0, len(b) - 1),
        ))
    return result


WORKSPACES = {
    "浏览": '[data-testid="browser-workspace"]',
    "项目": '[data-testid="project-home-view"], .react-flow',
    "项目库": ".fl-library",
    "资产库": ".fl-archive",
    "工作室": ".fl-studio",
}


async def switch(page, label):
    group = page.get_by_label("工作空间")
    button = group.get_by_role("button", name=label, exact=True)
    start = time.perf_counter()
    await button.click(timeout=10000)
    await expect(button).to_have_attribute("aria-pressed", "true", timeout=10000)
    await page.locator(WORKSPACES[label]).first.wait_for(state="visible", timeout=15000)
    return round((time.perf_counter() - start) * 1000, 2)


async def safe_case(report, title, function):
    t = time.perf_counter()
    try:
        extra = await function()
        report["checks"].append(dict(case=title, status="pass", elapsedMs=round((time.perf_counter()-t)*1000, 2), **(extra or {})))
    except Exception as e:
        report["checks"].append(dict(case=title, status="fail", reason=str(e)[:700]))
        print("FAIL", title, str(e)[:180], flush=True)


async def exercise(page, root, report):
    directory = root / ("synthetic-files-" + uuid.uuid4().hex[:8])
    directory.mkdir()
    first = directory / "00-原始文件 Ω.txt"
    first.write_text("FileLane isolated real file probe", encoding="utf8")
    new_name = "00-重命名 Ω.txt"
    original = sha(first)
    state = dict(layoutMode="single", activePane="left", splitRatio=.5, sidebarOpen=False,
                 previewOpen=False, favorites=[], recents=[], panes={
                     key: dict(activeTabId=key, tabs=[dict(id=key, path=str(directory), viewMode="grid",
                         groupBy="none", sortBy="name", sortDir="asc", query="")]) for key in ("left", "right")})
    project_dir = root / ("synthetic-project-" + uuid.uuid4().hex[:8])
    (project_dir / ".filelane").mkdir(parents=True)
    title = "架构验收合成项目"
    stamp = "2027-01-02T00:00:00Z"
    doc = dict(version=1,name=title,rootPath=str(project_dir),viewport=dict(x=0,y=0,zoom=1,
        width=1280,height=840,bounds=dict(minX=0,minY=0,maxX=1280,maxY=840)),items=[],relations=[],savedAt=stamp)
    workspace_file = project_dir / ".filelane" / "project.json"
    dump(workspace_file,doc)
    project = dict(id="architecture-acceptance-project",name=title,rootPath=str(project_dir),
        workspaceFilePath=str(workspace_file),createdAt=stamp,lastOpenedAt=stamp)
    await page.evaluate("""([state,project])=>{
      localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(state));
      localStorage.setItem('filelane:projects:v1',JSON.stringify([project]));
    }""", [state,project])
    await page.reload(wait_until="domcontentloaded")
    await page.locator(".fl-main-window").wait_for(timeout=30000)
    async def open_private_project():
        await switch(page, "项目")
        if await page.locator(".fl-project-home").is_visible():
            await page.locator(".fl-project-home").get_by_text(title,exact=True).first.click()
        await page.locator(".react-flow").first.wait_for(state="visible",timeout=15000)
        return {"privateProjectOpened":True}
    await safe_case(report, "real-project-canvas-open", open_private_project)
    report["workspaceSwitches"] = {}
    for i in range(CYCLES):
        for label in WORKSPACES:
            async def run_switch(label=label):
                ms = await switch(page, label)
                report["workspaceSwitches"].setdefault(label, []).append(ms)
                return {"workspace":label, "transitionMs":ms}
            await safe_case(report, "workspace-" + str(i+1) + "-" + label, run_switch)

    async def real_rename():
        await switch(page, "浏览")
        browser = page.get_by_test_id("browser-workspace")
        tile = browser.locator('[data-item-id$="00-原始文件 Ω.txt"]').first
        await expect(tile).to_be_visible(timeout=15000)
        await tile.click()
        await page.keyboard.press("F2")
        field = browser.locator("input.fl-fb-rename-input").first
        await expect(field).to_be_visible(timeout=5000)
        await field.fill(new_name)
        await field.press("Enter")
        await expect(browser.locator('[data-item-id$="00-重命名 Ω.txt"]').first).to_be_visible(timeout=10000)
        moved = directory / new_name
        assert not first.exists() and sha(moved) == original
        return {"sha256Preserved":True,"realFile":True}
    await safe_case(report, "ui-file-rename", real_rename)

    async def real_external():
        await switch(page, "浏览")
        browser = page.get_by_test_id("browser-workspace")
        p = directory / "01-外部新增.txt"
        p.write_text("generated during watch", encoding="utf8")
        start = time.perf_counter()
        tile = browser.locator('[data-item-id$="01-外部新增.txt"]').first
        await expect(tile).to_be_visible(timeout=12000)
        return {"watchMs":round((time.perf_counter()-start)*1000,2),"noManualRefresh":True}
    await safe_case(report, "watch-external-new-file", real_external)

    async def real_toggle():
        times = []
        baseline = await native_ipc(page, "host:get-info")
        assert "extension_host" in baseline["enabledBackendPlugins"]
        await switch(page, "项目")
        await page.get_by_role("button",name="设置",exact=True).click(timeout=10000)
        dialog = page.get_by_role("dialog",name="设置")
        await dialog.get_by_role("tab",name="插件管理",exact=True).click(timeout=10000)
        await dialog.get_by_role("button",name="内置",exact=True).click(timeout=10000)
        front = dialog.locator('[data-plugin-key="frontend:feature-extension-host"]').get_by_role("checkbox")
        back = dialog.locator('[data-plugin-key="backend:extension_host"]').get_by_role("checkbox")
        await expect(front).to_be_checked(timeout=15000)
        await expect(back).to_be_checked(timeout=15000)
        front_times = []
        for _ in range(CYCLES):
            row = []
            for enabled in (False,True):
                start = time.perf_counter()
                assert await front.is_checked() is not enabled
                await front.click()
                if enabled:
                    await expect(front).to_be_checked(timeout=10000)
                else:
                    await expect(front).not_to_be_checked(timeout=10000)
                await expect(front).to_be_enabled(timeout=10000)
                assert (await native_ipc(page,"host:read-plugins-config"))["frontend"]["feature-extension-host"]["enabled"] is enabled
                assert "extension_host" in (await native_ipc(page,"host:get-info"))["enabledBackendPlugins"]
                row.append(round((time.perf_counter()-start)*1000,2))
            front_times.append(row)
        for _ in range(CYCLES):
            round_ms = []
            for enabled in (False, True):
                start = time.perf_counter()
                assert await back.is_checked() is not enabled
                await back.click()
                if enabled:
                    await expect(back).to_be_checked(timeout=10000)
                else:
                    await expect(back).not_to_be_checked(timeout=10000)
                await expect(back).to_be_enabled(timeout=10000)
                current = await native_ipc(page, "host:get-info")
                assert ("extension_host" in current["enabledBackendPlugins"]) is enabled
                if enabled:
                    assert (await native_ipc(page,"extension-host:list",{}))["extensions"] == []
                else:
                    try:
                        await native_ipc(page,"extension-host:list",{})
                    except Exception as e:
                        assert "not registered" in str(e).lower(), str(e)
                    else:
                        raise AssertionError("Old extension IPC retained after stop")
                round_ms.append(round((time.perf_counter()-start)*1000,2))
            times.append(round_ms)
        assert (await native_ipc(page,"host:read-plugins-config"))["backend"]["extension_host"]["enabled"]
        await dialog.get_by_role("button",name="关闭设置",exact=True).click(timeout=5000)
        return {"frontendToggleUiMs":front_times,"nativeToggleUiMs":times,"nativeCommandCleanup":True,"activePackages":0,
                "entry":"Settings > Plugin management > Built-in"}
    await safe_case(report, "native-plugin-toggle-3-cycles", real_toggle)
    remaining = page.get_by_role("dialog",name="设置")
    if await remaining.count():
        close = remaining.get_by_role("button",name="关闭设置",exact=True)
        if await close.is_visible():
            await close.click()
    async def close_private_project():
        await switch(page,"项目")
        close=page.get_by_role("button",name="关闭 "+title,exact=True)
        if await close.is_visible():
            await close.click()
        await page.get_by_test_id("project-home-view").wait_for(state="visible",timeout=15000)
        return {"returnedToProjectHome":True}
    await safe_case(report, "return-idle-project-home", close_private_project)


async def reopen_project(page):
    ms = await switch(page, "项目")
    return {"ms":ms}


async def launch_once(root, exe, cfg, profile_dir, desktop, index, report, exercise_callback=None, restart_callback=None, environment_callback=None):
    cdp = unused_port()
    vite_url = cfg["build"]["devUrl"]
    env = dict(os.environ, WEBVIEW2_USER_DATA_FOLDER=str(profile_dir),
               WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-address=127.0.0.1 --remote-debugging-port={cdp}")
    if environment_callback: env=environment_callback(root,env)
    seen = {}
    launch = time.perf_counter()
    row = {"run":index+1,"profile":"cold" if not profile_dir.exists() else "warm"}
    pop = None
    proc = None
    with (root / f"app-{index+1}.log").open("wb") as log:
        try:
            desktop.assert_not_input()
            pop = DesktopProcess(exe,root,env,log,desktop)
            proc = psutil.Process(pop.pid)
            owned_tree(proc, seen)
            await endpoint_ready(f"http://127.0.0.1:{cdp}/json/version",pop)
            row["cdpMs"] = round((time.perf_counter()-launch)*1000, 2)
            async with async_playwright() as pw:
                browser = await pw.chromium.connect_over_cdp(f"http://127.0.0.1:{cdp}")
                async def pick_page():
                    for context in browser.contexts:
                        for page in context.pages:
                            if page.url.startswith(vite_url):
                                return page
                    return None
                page = await pick_page()
                deadline = time.monotonic()+30
                while page is None and time.monotonic()<deadline:
                    await asyncio.sleep(.1)
                    page = await pick_page()
                if page is None: raise RuntimeError("No private app page on CDP")
                # Retain real runtime exceptions; a missing root/black screen
                # must not be mistaken for an ordinary selector mismatch.
                frontend_errors=[]
                def record_page_error(error):
                    frontend_errors.append({"type":"pageerror","message":str(error)[:1000],"stack":str(getattr(error,"stack",""))[:3500]})
                def record_console(message):
                    if message.type=="error" and len(frontend_errors)<200:
                        frontend_errors.append({"type":"console-error","message":message.text[:1000],"location":message.location})
                page.on("pageerror",record_page_error)
                page.on("console",record_console)
                row["frontendErrors"]=frontend_errors
                await page.wait_for_function("Boolean(window.__TAURI_INTERNALS__)",timeout=30000)
                info = await native_ipc(page,"host:get-info")
                for key in ("configDir","cacheDir"):
                    check_inside(info[key], root)
                row["privateProfileVerified"] = True
                row["realTauriIpcVerified"] = True
                row.update(desktop.verify_pid(proc.pid))
                await page.locator(".fl-main-window").wait_for(state="visible",timeout=45000)
                await page.get_by_test_id("browser-workspace").wait_for(state="visible",timeout=15000)
                row["shellAndIpcMs"] = round((time.perf_counter()-launch)*1000,2)
                # Don't assume backend readiness from shell mount. Wait for the
                # known optional extension's actual command.
                deadline=time.monotonic()+20
                while True:
                    try:
                        assert "extensions" in await native_ipc(page,"extension-host:list",{})
                        break
                    except Exception:
                        if time.monotonic()>deadline: raise
                        await asyncio.sleep(.1)
                row["extensionReadyMs"] = round((time.perf_counter()-launch)*1000,2)
                row["idle"] = await idle(proc,seen)
                if index==0:
                    if exercise_callback: await exercise_callback(page,root,report,desktop,proc)
                    else: await exercise(page,root,report)
                else:
                    config_state = await native_ipc(page,"host:read-plugins-config")
                    row["enabledPreferenceAfterRestart"] = config_state["backend"].get("extension_host",{}).get("enabled",True)
                    row["frontendPreferenceAfterRestart"] = config_state["frontend"].get("feature-extension-host",{}).get("enabled",True)
                    row["explicitRestoredPreferences"] = ("extension_host" in config_state["backend"] and "feature-extension-host" in config_state["frontend"])
                    assert row["enabledPreferenceAfterRestart"] and row["frontendPreferenceAfterRestart"]
                    if restart_callback: await restart_callback(page,root,report,row)
                owned_tree(proc,seen)
                # Normal Tauri close through the app's own private window button.
                start_close=time.perf_counter()
                try:
                    await page.locator(".fl-titlebar").get_by_role("button",name="关闭",exact=True).click(timeout=5000)
                except Exception as e:
                    # Closing the page can sever CDP before click returns;
                    # retain the actual interaction error, then separately
                    # judge whether Windows naturally exited (never infer it).
                    row["closeClickError"]=str(e)[:900]
                deadline = time.monotonic()+10
                while pop.poll() is None and time.monotonic()<deadline:
                    owned_tree(proc,seen)
                    await asyncio.sleep(.10)
                row["normalExit"] = pop.poll() is not None
                row["exitCode"] = pop.poll()
                row["exitMs"] = round((time.perf_counter()-start_close)*1000,2)
            deadline=time.monotonic()+15
            observed=time.monotonic()
            while owned_tree(proc,seen) and time.monotonic()<deadline:
                if time.monotonic()-observed>=5 and "ownedProcessesAfter5s" not in row:
                    row["ownedProcessesAfter5s"]=len(owned_tree(proc,seen))
                await asyncio.sleep(.15)
            row["descendantObservationMs"]=round((time.monotonic()-observed)*1000,2)
            row["ownedProcessesAfterNormalExit"] = len(owned_tree(proc,seen))
            row["privateWebViewProcessesAfterExit"] = private_profile_process_count(profile_dir)
        except Exception as e:
            row["error"]=str(e)[:700]
            print("LAUNCH FAIL",index+1,str(e)[:200],flush=True)
        finally:
            if proc:
                left=terminate_only_owned(proc,seen)
                row["ownedProcessesAfterCleanup"]=len(left)
                row["privateWebViewProcessesAfterCleanup"]=private_profile_process_count(profile_dir)
            if pop: pop.close()
            report["launches"].append(row)
            dump(root / "real-app-report.json",report)
            print("LAUNCH",index+1, row,flush=True)


async def run(root, exercise_callback=None, restart_callback=None, environment_callback=None, profile_override=None, initial_report=None, sample_count=None):
    samples=SAMPLES if sample_count is None else sample_count
    cfg=config(root)
    artifact=read(root/"native-artifacts.json")
    # Re-running a previously interrupted test may have left this *private*
    # profile's fixture switch off. Seed only the two probe preferences once,
    # before any process starts; subsequent restarts read actual UI writes.
    prefs=check_inside(root/"app"/"plugins-config.json",root)
    if prefs.exists():
        previous=read(prefs)
        assert previous.get("version")==1
    else:
        previous={"version":1,"frontend":{},"backend":{}}
    previous["frontend"]["feature-extension-host"]={"enabled":True}
    previous["backend"]["extension_host"]={"enabled":True}
    dump(prefs,previous)
    exe=check_inside(artifact["binary"],root)
    assert sha(exe)==artifact["binarySha256"]
    # Never use the ordinary dev script (which terminates existing app/port peers).
    port=int(cfg["build"]["devUrl"].rsplit(":",1)[1])
    with socket.socket() as probe:
        probe.bind(("127.0.0.1",port))
    run_tag = uuid.uuid4().hex[:8]
    profile_dir = check_inside(profile_override,root) if profile_override else root / ("webview-" + run_tag)
    script=root/"vite.mjs"
    vite=(REPO/"node_modules/vite/dist/node/index.js").resolve(strict=True).as_uri()
    script.write_text("import {createServer} from "+json.dumps(vite)+";const server=await createServer("
        +json.dumps(dict(root=str(REPO),configFile=str(REPO/"vite.config.ts"),cacheDir=str(root/("vite-cache-" + run_tag)),
                         optimizeDeps=dict(include=["@xyflow/system"]),server=dict(host="localhost",port=port,strictPort=True)))
        +");await server.listen();server.printUrls();",encoding="utf8")
    report=dict(gitHead=artifact["gitHead"],workingTreeModified=artifact["workingTreeModified"],
                binarySha256=artifact["binarySha256"],requestedNativeWebView2=True,requestedVisibleWindow=False,
                launchSamples=samples, idleSampleSeconds=1, checks=[], launches=[])
    if initial_report:
        report.update(initial_report)
        report["launches"]=[]
        report["launchSamples"]=samples
    node=shutil.which("node.exe") or shutil.which("node")
    if not node:raise RuntimeError("Node required for private Vite")
    desktop=PrivateDesktop()
    with (root/"vite.log").open("wb") as log:
        vite_proc=subprocess.Popen([node,str(script)],cwd=REPO,stdout=log,stderr=log,
                                   stdin=subprocess.DEVNULL,creationflags=NO_WINDOW)
        proc=psutil.Process(vite_proc.pid)
        seen={}
        try:
            owned_tree(proc,seen)
            await endpoint_ready(cfg["build"]["devUrl"],vite_proc)
            for index in range(samples):
                await launch_once(root,exe,cfg,profile_dir,desktop,index,report,exercise_callback,restart_callback,environment_callback)
                if "error" in report["launches"][-1]:
                    break
        finally:
            terminate_only_owned(proc,seen)
            desktop.close()
    def descriptive(values):
        return {"n":len(values),"median":round(statistics.median(values),2),
                "min":min(values),"max":max(values)} if values else {"n":0}
    report["summary"]={
        key:descriptive([r[key] for r in report["launches"] if key in r])
        for key in ("cdpMs","shellAndIpcMs","extensionReadyMs","exitMs")
    }
    for key in ("oneCoreCpuPct","combinedRssMiB","rootRssMiB","childCount","systemCpuPct"):
        report["summary"][key]=descriptive([sample[key] for r in report["launches"] for sample in r.get("idle",[])])
    report["passed"]=sum(x["status"]=="pass" for x in report["checks"])
    report["failed"]=sum(x["status"]=="fail" for x in report["checks"])
    report["naturalDescendantExitAll"]=len(report["launches"])==samples and all(
        r.get("normalExit") and r.get("exitCode")==0 and r.get("ownedProcessesAfterNormalExit",1)==0
        and r.get("privateWebViewProcessesAfterExit",1)==0 for r in report["launches"])
    dump(root/"real-app-report.json",report)
    if report["failed"] or len(report["launches"])!=samples or any(
        "error" in r or not r.get("normalExit") or r.get("ownedProcessesAfterCleanup",1)>0
        or r.get("privateWebViewProcessesAfterCleanup",1)>0
        for r in report["launches"]):
        raise SystemExit("Acceptance incomplete or failed; see real-app-report.json")
    if not report["naturalDescendantExitAll"]:
        print("OBSERVATION: normal Tauri exit completed; private WebView2 descendants required test cleanup")
    print("PASS",report["passed"],"checks",len(report["launches"]),"launches",flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=["prepare","build","run"])
    p.add_argument("--root")
    args=p.parse_args()
    if args.action=="prepare": prepare()
    elif not args.root: p.error("--root is required")
    elif args.action=="build": build(clean_root(args.root))
    else: asyncio.run(run(clean_root(args.root)))
