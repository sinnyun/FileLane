"""Exercise FileLane project-library lock controls through a private Windows Tauri UI.
Uses only new synthetic TEMP libraries. No normal FileLane instance/settings are touched.
Requires bun, Rust, Python playwright+psutil, and the existing isolated launcher.
"""
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

from playwright.async_api import expect

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location(
    "private_filelane_launcher", HERE / "test-folder-focus-isolated.py"
)
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
RUN = None
LOCK_MESSAGE = "已完成整库上锁：1 个归档项目共锁定 1 个分卷文件"
UNLOCK_MESSAGE = "已完成整库解锁：1 个归档项目共解锁 1 个分卷文件"
EMPTY_MESSAGE = "未找到可解锁的归档分卷"


def fixture(out):
    global RUN
    RUN = out.resolve()
    empty = RUN / "合成空库"
    root = RUN / "合成归档库"
    project = root / "模拟项目"
    empty.mkdir()
    (project / ".filelane").mkdir(parents=True)
    archive = project / "模拟项目.zpaq"
    archive.write_bytes(b"SYNTHETIC test archive - not valid ZPAQ, ACL only")
    normal = project / "work.txt"
    normal.write_text("test ordinary project file", encoding="utf-8")
    cat = project / ".filelane" / "archive.json"
    cat.write_text(
        json.dumps({
            "archive": {
                "mode": "archived", "archiveFileName": archive.name,
                "versions": 1, "volumeCount": 1, "protectedLock": False
            },
            "groups": []
        }, ensure_ascii=False),
        encoding="utf-8"
    )
    return {"empty": empty, "root": root, "project": project,
            "archive": archive, "catalog": cat}, root


def fingerprints(directory):
    return {
        str(p.relative_to(directory)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in directory.rglob("*")
        if p.is_file() and ".filelane" not in p.relative_to(directory).parts
    }


async def add_library(page, root, name):
    await page.get_by_role("button", name="添加项目库", exact=True).click(timeout=30000)
    dlg = page.get_by_role("dialog", name="添加项目库")
    await dlg.get_by_text("库名称（可选）", exact=True).locator("input").fill(name)
    await dlg.get_by_placeholder("输入目录路径或选择文件夹").fill(str(root))
    await dlg.get_by_role("button", name="添加并扫描").click()
    await expect(page.get_by_text(name, exact=True).first).to_be_visible(timeout=30000)


async def batch(page, name, lock):
    await page.get_by_role("button", name="防删锁与迁移", exact=True).click(timeout=30000)
    dlg = page.get_by_role("dialog", name="防删锁与整库迁移")
    card = dlg.locator(".lib-tool-card").filter(has_text=name)
    await card.get_by_role("button", name=re.compile("整库批量" + ("上锁" if lock else "解锁"))).click()
    await page.get_by_role("button", name="确认整库批量" + ("上锁" if lock else "解锁"), exact=True).click()


async def exercise(page, out, record):
    await page.get_by_role("button", name="项目库", exact=True).click(timeout=30000)
    await add_library(page, record["empty"], "合成空库")
    await batch(page, "合成空库", False)
    await expect(page.get_by_text(re.compile(EMPTY_MESSAGE)).first).to_be_visible(timeout=30000)
    await page.screenshot(path=out / "01-empty-warning.png")
    print("REAL UI: empty-library no work warning", flush=True)
    await add_library(page, record["root"], "合成归档库")
    await expect(page.get_by_text("模拟项目", exact=True).first).to_be_visible(timeout=30000)
    await batch(page, "合成归档库", True)
    try:
        await expect(page.get_by_text(re.compile(LOCK_MESSAGE)).first).to_be_visible(timeout=30000)
        await expect(page.get_by_text(re.compile("已归档锁定")).first).to_be_visible(timeout=30000)
        assert json.loads(record["catalog"].read_text(encoding="utf-8"))["archive"]["protectedLock"] is True
        await page.screenshot(path=out / "02-library-locked.png")
        print("REAL UI: actual backend lock success, card locked, disk metadata true", flush=True)
    finally:
        # Only the private synthetic project selected above; always undo its lock after the check.
        await batch(page, "合成归档库", False)
        await expect(page.get_by_text(re.compile(UNLOCK_MESSAGE)).first).to_be_visible(timeout=30000)
        await expect(page.get_by_text(re.compile("已归档锁定"))).to_have_count(0)
        assert json.loads(record["catalog"].read_text(encoding="utf-8"))["archive"]["protectedLock"] is False
        await page.screenshot(path=out / "03-library-unlocked.png")
        print("REAL UI: actual backend unlock success, card cleared, disk metadata false", flush=True)


launcher.fixture = fixture
launcher.fingerprints = fingerprints
launcher.exercise = exercise
launcher.PASS_MESSAGE = "PASS: private native UI empty warning, real lock+unlock, card states, catalog and source SHA invariance"


def clean_success():
    if RUN is None or not RUN.exists():
        return
    temp = Path(tempfile.gettempdir()).resolve()
    if RUN.parent != temp or not RUN.name.startswith("filelane-focus-acceptance-"):
        raise RuntimeError("Refusing cleanup outside the private test path")
    evidence = HERE.parent / "docs" / "project-library-lock-evidence"
    evidence.mkdir(exist_ok=True)
    for name in ("01-empty-warning.png", "02-library-locked.png", "03-library-unlocked.png"):
        if (RUN / name).is_file():
            shutil.copy2(RUN / name, evidence / name)
    # The launcher only terminates children it started and only on a verified PID creation time.
    # Wait for those private files to be released; never terminate unrelated FileLane processes.
    for _ in range(20):
        try:
            shutil.rmtree(RUN)
            print("Private test directory removed", flush=True)
            return
        except PermissionError:
            time.sleep(.5)
    print("Private evidence directory retained:", RUN, flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(launcher.main())
    except BaseException:
        if RUN is not None:
            print("Private failure evidence retained:", RUN, flush=True)
        raise
    else:
        clean_success()
