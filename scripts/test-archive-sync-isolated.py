"""Native Windows smoke for the archive sync controls. Run Python with -B from FileLane:
    python -B scripts/test-archive-sync-isolated.py
Needs the installed ZPAQ engine, Bun, Rust, Python Playwright and psutil. Uses the
usual private Tauri/WebView2 runner. Never point this at your real archive or sync
directory. Refuses to build with another FileLane, Cargo or Rust process present.
"""
import asyncio
import csv
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from playwright.async_api import expect

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
RUN = None


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guarded = load_module("archive_sync_private_guard", "test-public-archive-isolated.py")
library_ui = load_module("archive_sync_library_ui", "test-project-library-lock-isolated.py")
host = guarded.host


def check_temp_location():
    """Do not inspect/modify Huawei files; compare the registered path as a string."""
    import winreg

    temp = Path(tempfile.gettempdir()).resolve(strict=True)
    if temp.drive.startswith("\\\\") or temp.parent == temp:
        raise RuntimeError("Test requires an ordinary local Windows TEMP directory")
    who = subprocess.check_output(["whoami.exe", "/user", "/fo", "csv", "/nh"], encoding="mbcs")
    sid = next(csv.reader(who.splitlines()))[1].strip()
    if not re.fullmatch(r"S-1-[0-9-]+", sid):
        raise RuntimeError("Cannot verify Windows user SID; refusing to create fixture")
    key = (r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager"
           + "\\MemoSyncFileProvider!" + sid + "!MemoSyncFileAccount\\UserSyncRoots")
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key) as reg:
            root, _ = winreg.QueryValueEx(reg, sid)
    except FileNotFoundError:
        return
    root = Path(os.path.abspath(os.path.expandvars(root)))  # No stat/list of a registered sync root.
    if temp == root or root in temp.parents:
        raise RuntimeError("TEMP is in registered Huawei sync directory; refusing to run")


def fixture(out):
    global RUN
    RUN = out
    root = out / "fixture-library"
    project = root / "ArchiveDemo"
    (project / ".filelane").mkdir(parents=True)
    local = Path(os.environ["LOCALAPPDATA"])
    candidates = [local / "FileLane/tools/zpaqfranz.exe",
                  local / "LocalFolio/plugins/feature-archive-host/data/tools/zpaqfranz/zpaqfranz.exe",
                  local / "LocalFolio/plugins/base-env-check-host/data/tools/zpaqfranz/zpaqfranz.exe"]
    engine = next((p for p in candidates if p.is_file()), None)
    if not engine:
        raise RuntimeError("Native fixture requires an installed FileLane/LocalFolio zpaqfranz.exe")
    (project / "sample.txt").write_text("FileLane private archive sample\n", encoding="utf8")
    subprocess.run([str(engine), "backup", "ArchiveDemo.zpaq", "sample.txt", "-chunk", "256MB"],
                   cwd=project, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.STDOUT, check=True, timeout=60)
    first = project / "ArchiveDemo_00000001.zpaq"
    assert first.is_file()
    shutil.copy2(first, project / "ArchiveDemo_00000001 (1).zpaq")
    catalog = {"archive": {"mode": "archived", "archiveLayout": "backup-chunk",
                           "archiveFileName": "ArchiveDemo.zpaq", "volumeCount": 1, "versions": 1},
               "groups": []}
    (project / ".filelane/archive.json").write_text(json.dumps(catalog), encoding="utf8")
    return {"root": root}, root


def fingerprints(directory):
    return {p.relative_to(directory).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob("*") if p.is_file()}


async def exercise(page, out, record):
    root = record["root"]
    await page.get_by_role("button", name="项目库", exact=True).click(timeout=30000)
    await library_ui.add_library(page, root, "同步验收合成库")
    await expect(page.get_by_text("ArchiveDemo", exact=True).first).to_be_visible(timeout=30000)

    def modal():
        return page.get_by_role("dialog", name="归档冲突与同步")

    async def open_controls():
        await page.locator("summary.fl-btn").filter(has_text="库管理").click()
        await page.get_by_role("button", name="归档冲突与同步", exact=True).click()
        return modal()

    dialog = await open_controls()
    print("REAL UI: archive sync modal open", flush=True)
    select = dialog.get_by_label("本机归档模式")
    enable = dialog.get_by_role("button", name=re.compile("一键开启.*原归档|一键开启.*自动更新"))
    await expect(select).to_have_value("local", timeout=15000)
    await expect(enable).to_be_enabled()
    await enable.click()
    await expect(dialog.get_by_role("alert").filter(has_text=re.compile("华为|同步盘|同步目录")).first).to_be_visible()
    await expect(select).to_have_value("local")
    await expect(dialog.get_by_text(re.compile("已开启自动更新|上次原归档更新"))).to_have_count(0)
    print("REAL UI: outside Huawei rejection; local mode unchanged", flush=True)
    await dialog.get_by_role("button", name="扫描整库冲突").click()
    await expect(dialog.get_by_text(re.compile("疑似冲突 1 项")).first).to_be_visible()
    await dialog.get_by_role("button", name="比对 SHA-256").click()
    await expect(dialog.get_by_text(re.compile("疑似冲突 1 项 · 相同 1 项")).first).to_be_visible()
    await expect(dialog.get_by_text(re.compile("内容相同 ·")).first).to_be_visible()
    print("REAL UI: actual duplicate matched SHA-256", flush=True)
    # Do not isolate/move the copy: this smoke is a read-only comparison.
    await select.select_option("replica")
    await expect(select).to_have_value("replica")
    await expect(enable).to_be_disabled()
    await expect(select.locator("option[value=auto]")).to_have_attribute("disabled", "")
    print("REAL UI: replica disabled auto controls", flush=True)
    await dialog.get_by_role("button", name="关闭", exact=True).click()
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_role("button", name="项目库", exact=True).click(timeout=30000)
    dialog = await open_controls()
    print("REAL UI: archive sync modal open", flush=True)
    select = dialog.get_by_label("本机归档模式")
    await expect(select).to_have_value("replica", timeout=15000)
    await expect(dialog.get_by_role("button", name=re.compile("一键开启"))).to_be_disabled()
    await select.select_option("local")
    await expect(select).to_have_value("local")
    # Do not save UI screenshots with machine usernames / private directory strings.
    (out / "archive-sync-gui-checks.json").write_text(json.dumps({
        "surface": "real Windows Tauri WebView2/native IPC; synthetic ordinary TEMP directory",
        "passed": ["actual ZPAQ backup-chunk project visible", "non-Huawei auto enable rejected",
                   "failed enable leaves mode local and no success indicator",
                   "one numbered conflict discovered then verified identical by the backend",
                   "replica disables one-click auto and mode option; private profile reload retains replica",
                   "explicit switch back to local"],
        "notTested": ["real Huawei sync", "two physical PCs", "auto success in production GUI"]
    }, ensure_ascii=False, indent=2), encoding="utf8")


def exe_sha():
    exe = HERE.parent / "src-tauri/target/debug/filelane.exe"
    return guarded.sha(exe) if exe.is_file() else None


async def main():
    check_temp_location()
    host.fixture, host.fingerprints, host.exercise = fixture, fingerprints, exercise
    host.PASS_MESSAGE = "Native archive sync UI: TEMP failure/replica/conflict checks and source SHA passed"
    before = exe_sha()
    await guarded.guarded_main()
    if exe_sha() != before:
        raise RuntimeError("Normal debug exe restoration was not confirmed; see retained backup")
    evidence = RUN / "archive-sync-gui-checks.json"
    report = json.loads(evidence.read_text(encoding="utf8"))
    report.update(archiveAndMetadataFingerprintsUnchanged=True, normalDebugExeRestored=True)
    evidence.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    print("PASS:", evidence, flush=True)


if __name__ == "__main__":
    asyncio.run(main())
