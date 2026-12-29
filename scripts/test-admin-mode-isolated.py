"""Real Windows settings persistence regression, isolated Tauri dev identity.

Uses the existing private dev launcher. It deliberately does NOT run an elevated
GUI or reuse the ordinary FileLane identity/profile. On Windows, all input paths
are generated unique identifiers; cleanup targets are checked before removal.
"""
import asyncio
import ctypes
import importlib.util
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time
import uuid

import psutil
from playwright.async_api import expect

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("private_filelane_launcher", HERE / "test-folder-focus-isolated.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
PREFIX = "dev.filelane.adminAcceptance."
IDENTIFIER = PREFIX + uuid.uuid4().hex
RUNS = []
PHASE = 0
TOKEN = None
WITH_WORKBENCH = "--with-workbench" in sys.argv[1:]
workbench = None
if WITH_WORKBENCH:
    wb_spec = importlib.util.spec_from_file_location("private_workbench_test", HERE / "test-workbench-geometry-isolated.py")
    workbench = importlib.util.module_from_spec(wb_spec)
    wb_spec.loader.exec_module(workbench)


def known_folder(guid):
    iid = (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID(guid).bytes_le)
    path = ctypes.c_wchar_p()
    hr = ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(iid), 0, None, ctypes.byref(path))
    if hr < 0 or not path.value:
        raise RuntimeError(f"Cannot determine Windows known folder ({hr:#x})")
    try:
        return Path(path.value).resolve(strict=True)
    finally:
        ctypes.windll.ole32.CoTaskMemFree(ctypes.cast(path, ctypes.c_void_p))


ROAMING = known_folder("3EB685DB-65F9-4CF6-A03A-E3EF65729F3D")
LOCAL = known_folder("F1B32785-6FBA-4FCF-9D55-7B8E7F157091")
PROFILES = [base / IDENTIFIER for base in dict.fromkeys([ROAMING, LOCAL])]
PREF = ROAMING / IDENTIFIER / "admin-startup.json"


class PrivateJson:
    """Use the launcher's exact temp-only setup, but a unique Windows profile ID.
    A custom appDirectoriesOverride intentionally disables admin preference in production,
    so this regression only changes the test identity in its private Tauri config.
    """
    @staticmethod
    def dumps(value, *args, **kw):
        if (isinstance(value, dict) and str(value.get("identifier", "")).startswith("dev.filelane.focus.")
                and "app" in value):
            value = dict(value)
            app = dict(value["app"])
            override = Path(app.pop("appDirectoriesOverride")).resolve()
            if not RUNS or override != RUNS[-1] / "app":
                raise RuntimeError("Refusing config outside the private fixture")
            value["app"] = app
            value["identifier"] = IDENTIFIER
        return json.dumps(value, *args, **kw)

    loads = staticmethod(json.loads)


def fixture(out):
    run = out.resolve()
    RUNS.append(run)
    if PHASE == 1 and workbench is not None:
        record, sources = workbench.fixture(out)
        return {"workbench": record}, sources
    source = run / "source"
    source.mkdir()
    (source / "synthetic.txt").write_text("private test", encoding="utf-8")
    return {}, source


async def open_settings(page):
    await page.get_by_role("button", name="项目", exact=True).click(timeout=30000)
    await page.get_by_role("button", name="设置", exact=True).click(timeout=30000)
    dlg = page.get_by_role("dialog", name="设置")
    await dlg.get_by_role("button", name="程序", exact=True).click()
    await expect(dlg.get_by_text(re.compile("^当前进程：(?:管理员权限|普通权限)$"))).to_be_visible(timeout=30000)
    return dlg


async def wait_pref(enabled):
    for _ in range(40):
        if PREF.is_file() and json.loads(PREF.read_text(encoding="utf8")) == {"enabled": enabled}:
            return
        await asyncio.sleep(.25)
    raise AssertionError("The private Windows profile did not persist the selected startup preference")


async def exercise(page, out, record):
    global TOKEN
    # Verify the actual native kernel profile before the first preference write.
    host = await page.evaluate("window.__TAURI_INTERNALS__.invoke('ipc_invoke', {command:'host:get-info', payload:null})")
    if Path(host["configDir"]).resolve() != PREF.parent.resolve():
        raise RuntimeError("Refusing to toggle: the actual native configuration directory is not our unique private profile")
    dlg = await open_settings(page)
    current = await dlg.get_by_text(re.compile("^当前进程：")).inner_text()
    owner_elevated = bool(ctypes.windll.shell32.IsUserAnAdmin())
    expected = "当前进程：管理员权限" if owner_elevated else "当前进程：普通权限"
    assert current == expected, (current, expected)
    control = dlg.get_by_role("checkbox", name="以管理员身份运行程序")
    await expect(control).to_be_enabled(timeout=30000)
    if PHASE == 0:
        TOKEN = current
        await expect(control).not_to_be_checked()
        assert not PREF.exists(), "A new private profile must start with preference disabled"
        await page.screenshot(path=out / "01-default-off.png")
        await control.click()
        await wait_pref(True)
        await expect(control).to_be_checked()
        await expect(dlg.get_by_text(current, exact=True)).to_be_visible()
        if not owner_elevated:
            await expect(dlg.get_by_text("启动偏好已保存：管理员模式 · 请使用正式版或 start-static.bat 重启生效")).to_be_visible()
        await page.screenshot(path=out / "02-pref-enabled-token-unchanged.png")
        print("REAL DEV: default OFF, saved ON, actual token unchanged", current, flush=True)
    else:
        assert current == TOKEN
        await expect(control).to_be_checked()
        assert json.loads(PREF.read_text(encoding="utf8")) == {"enabled": True}
        await page.screenshot(path=out / "03-new-process-persisted.png")
        await control.click()
        await wait_pref(False)
        await expect(control).not_to_be_checked()
        await expect(dlg.get_by_text(current, exact=True)).to_be_visible()
        await page.screenshot(path=out / "04-pref-disabled-token-unchanged.png")
        print("REAL DEV: new process read ON, saved OFF, token unchanged", current, flush=True)
        if workbench is not None:
            await dlg.get_by_role("button", name="关闭设置").click()
            await workbench.exercise(page, out, record["workbench"])


launcher.json = PrivateJson
launcher.fixture = fixture
if workbench is not None:
    # Geometry sources are nested; preserve the original simple admin fixture too.
    old_fingerprints = launcher.fingerprints
    launcher.fingerprints = lambda p: workbench.fingerprints(p) if p.name == "fixtures" else old_fingerprints(p)
launcher.exercise = exercise
launcher.PASS_MESSAGE = "PASS: private native dev settings and real profile"


def check_idle():
    return not any((p.info.get("name") or "").lower() in ("filelane.exe", "cargo.exe", "rustc.exe")
                   for p in psutil.process_iter(["name"]))


def safe_remove(path, parent, prefix):
    if not path.exists():
        return
    if path.resolve().parent != parent.resolve() or not path.name.startswith(prefix):
        raise RuntimeError("Refusing cleanup outside the unique test profile")
    for _ in range(30):
        try:
            shutil.rmtree(path)
            return
        except PermissionError:
            time.sleep(.5)
    raise RuntimeError(f"Private test directory still locked: {path}")


async def main():
    global PHASE
    if any(p.exists() for p in PROFILES):
        raise RuntimeError("Unexpected pre-existing isolated profile")
    for PHASE in (0, 1):
        for _ in range(30):
            if check_idle():
                break
            await asyncio.sleep(.5)
        else:
            raise RuntimeError("Refusing to open a test while FileLane or Cargo is running")
        await launcher.main()
    evidence = HERE.parent / "docs" / "admin-mode-evidence"
    evidence.mkdir(exist_ok=True)
    for run in RUNS:
        for path in run.glob("0?-*.png"):
            shutil.copy2(path, evidence / path.name)
    if workbench is not None:
        workbench.save_evidence(RUNS[-1])
    for run in RUNS:
        safe_remove(run, Path(tempfile.gettempdir()), "filelane-focus-acceptance-")
    for profile in PROFILES:
        safe_remove(profile, profile.parent, PREFIX)
    print("PASS: both private native runs; temporary profile/fixtures removed", flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except BaseException:
        print("Private diagnostic profile ID:", IDENTIFIER, flush=True)
        for run in RUNS:
            print("Private test evidence retained:", run, flush=True)
        raise
