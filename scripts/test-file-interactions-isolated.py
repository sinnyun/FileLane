"""Windows FileLane synthetic file interaction smoke. No active app/build, no refresh, no mock IPC.
Run python -B scripts/test-file-interactions-isolated.py. Report path: EVIDENCE/file-interactions.json.
Clipboard-specific cases only run when the system clipboard starts empty. Existing contents are never replaced.
"""
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import uuid

sys.dont_write_bytecode = True
from playwright.async_api import expect

HERE = Path(__file__).resolve().parent

def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

live = load("interaction_live_host", "test-live-file-refresh-isolated.py")
win = load("interaction_windows_probes", "file-interaction-windows-probes.py")
PARTIAL = False
CASES = ["01-复制 空格.txt","02-移动.txt","03-保留同名.txt","04-系统复制.txt","05-系统剪切.txt"]


def fixture(out):
    out = out.resolve()
    if out.parent != Path(tempfile.gettempdir()).resolve() or not out.name.startswith("filelane-focus-acceptance-"):
        raise ValueError("Refusing to use non-private fixtures")
    stamp = uuid.uuid4().hex
    source = out / ("synthetic-interaction-" + stamp)
    source.mkdir()
    dest = source / "目标目录"
    dest.mkdir()
    trash = source / ("只回收此测试样本.fltest" + stamp)
    for base in [source, dest]:
        (base / live.KEEP).write_bytes(("untouched-" + base.name).encode("utf8"))
    for name in CASES:
        (source / name).write_bytes(("synthetic:" + name + "/" + stamp).encode("utf8"))
    (dest / CASES[2]).write_bytes(b"different bytes; never replace this collision")
    trash.write_bytes(("verify original recycle content:" + stamp).encode("ascii"))
    return (source, dest, trash), [source/live.KEEP, dest/live.KEEP]


async def until(probe, why, timeout=10):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        res = probe()
        if res:
            return res
        await asyncio.sleep(.10)
    raise AssertionError(why)


async def exercise(page, out, record):
    root, dest, trash = record
    import platform
    import subprocess
    from datetime import datetime, timezone
    repo=HERE.parent
    def git(*args):
        return subprocess.check_output(["git",*args],cwd=repo,encoding="utf8",errors="replace").strip()
    meta={"startedUtc":datetime.now(timezone.utc).isoformat(),"os":platform.platform(),"nativeTauri":True,
          "gitHead":git("rev-parse","HEAD"),"workingTreeModified":bool(git("status","--porcelain")),
          "source":"real private FileLane Tauri/WebView2; Playwright mouse/key; local NTFS fixtures"}
    report=out/"file-interactions-run.json"
    rows = []
    def note(name, status, **details):
        rows.append(dict(case=name, status=status, **details))
        (out/"file-interactions.json").write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding="utf8")
        report.write_text(json.dumps({**meta,"counts":{s:sum(r["status"]==s for r in rows) for s in ("pass","fail","not-run")}},
                                     ensure_ascii=False,indent=2),encoding="utf8")
        print(status.upper(), name, details.get("reason", ""), flush=True)

    async def test(name, fn):
        try:
            result = await fn()
            note(name, "pass", **(result or {}))
        except Exception as e:
            message = str(e).replace(str(out),"<TEMP>").replace(str(Path.home()),"<USER>")
            note(name, "fail", reason=message[:550])
            await page.keyboard.press("Escape")

    await live.focused.click_workspace(page, "浏览")
    browser = page.get_by_test_id("browser-workspace")
    await browser.get_by_role("button",name="双栏",exact=True).click()
    left, right = (browser.locator(".fl-bw-pane").nth(i) for i in (0,1))
    await live.navigate(page, left, root)
    await live.navigate(page, right, dest)
    card = live.card
    def verify(dir_, name, digest):
        assert (dir_/name).is_file() and win.sha(dir_/name) == digest, f"unexpected bytes for {name}"

    async def create(is_dir):
        label = "新建文件夹" if is_dir else "新建文件"
        name = "新建 目录 Ω" if is_dir else "新建 文本 Ω.txt"
        await card(left,live.KEEP).click()
        await browser.get_by_role("button",name=label,exact=True).click()
        form = page.get_by_role("dialog",name=label)
        await form.get_by_role("textbox",name="名称").fill(name)
        await form.get_by_role("button",name="创建").click()
        await expect(card(left,name)).to_be_visible(timeout=9000)
        if is_dir:
            assert (root/name).is_dir() and not list((root/name).iterdir())
        else:
            assert (root/name).read_bytes() == b""
        assert not (dest/name).exists()
        return {"ui":"toolbar → name form → create","disk":"correct parent, kind and contents"}

    async def selection():
        await card(left,CASES[0]).click()
        await card(left,CASES[1]).click(modifiers=["Control"])
        await expect(left.locator(".fl-fb-card.is-selected")).to_have_count(2)
        await expect(card(left,CASES[0])).to_have_attribute("aria-pressed","true")
        await expect(card(left,CASES[1])).to_have_attribute("aria-pressed","true")
        await card(left,CASES[0]).click(modifiers=["Control"])
        await expect(left.locator(".fl-fb-card.is-selected")).to_have_count(1)
        await expect(card(left,CASES[1])).to_have_attribute("aria-pressed","true")
        assert not await right.locator(".fl-fb-card.is-selected").count()
        return {"ui":"Ctrl multi/toggle; opposite pane remains unselected"}

    async def navigation():
        await card(left,dest.name).dblclick()
        await expect(card(left,CASES[2])).to_be_visible(timeout=7000)
        await expect(card(left,CASES[0])).to_have_count(0)
        await left.locator(".fl-fb-scroll").focus()
        await page.keyboard.press("Alt+ArrowUp")
        await expect(card(left,CASES[0])).to_be_visible(timeout=7000)
        await expect(card(right,CASES[2])).to_be_visible()
        return {"ui":"double click directory, Alt+Up, opposite pane unchanged"}

    async def opposite(name, move, conflict=False):
        original = win.sha(root/name)
        prior = win.sha(dest/name) if conflict else None
        await card(left,name).click(button="right")
        action = (page.get_by_role("button",name="移动到对侧栏",exact=True) if move
                  else page.get_by_role("menuitem",name="复制到对侧栏",exact=True))
        await action.click(timeout=5000)
        if conflict:
            await page.get_by_role("button",name="跳过",exact=True).click(timeout=8000)
            await expect(page.get_by_role("button",name="跳过",exact=True)).to_have_count(0)
            verify(root,name,original)
            verify(dest,name,prior)
            assert sorted(p.name for p in dest.glob("03-*")) == [name]
            return {"decision":"skip","sourceSha256":original,"targetSha256":prior}
        await expect(card(right,name)).to_be_visible(timeout=13000)
        verify(dest,name,original)
        if move:
            await expect(card(left,name)).to_have_count(0)
            assert not (root/name).exists()
        else:
            verify(root,name,original)
        return {"sha256":original,"sourceRemains":not move}

    async def undo_move():
        name = CASES[1]
        digest = win.sha(dest/name)
        await right.locator(".fl-fb-scroll").focus()
        await expect(browser.get_by_role("button",name="撤销磁盘操作")).to_have_attribute("title",
                          __import__("re").compile("移动"))
        await page.keyboard.press("Control+z")
        await expect(card(left,name)).to_be_visible(timeout=10000)
        await expect(card(right,name)).to_have_count(0)
        verify(root,name,digest)
        assert not (dest/name).exists()
        return {"sha256":digest, "ui":"Ctrl+Z restored actual move"}

    await test("create-empty-file",lambda:create(False))
    await test("create-empty-folder",lambda:create(True))
    await test("multi-select-and-toggle",selection)
    await test("directory-open-and-parent",navigation)
    await test("copy-to-opposite-pane",lambda:opposite(CASES[0],False))
    await test("move-to-opposite-pane",lambda:opposite(CASES[1],True))
    await test("undo-move",undo_move)
    await test("skip-copy-conflict-preserves-both",lambda:opposite(CASES[2],False,True))

    clipboard = win.Clipboard()
    if not clipboard.empty():
        for case in ["Ctrl+C/Ctrl+V","Ctrl+X/Ctrl+V","Ctrl+Shift+C"]:
            note(case,"not-run",reason="Windows clipboard already populated; no user contents read or replaced")
    else:
        async def clip_transfer(name, move):
            if not clipboard.owns_or_empty():
                raise RuntimeError("Clipboard changed outside the test; stopped before writing")
            digest = win.sha(root/name)
            await card(left,name).click()
            await page.keyboard.press("Control+x" if move else "Control+c")
            await until(lambda: clipboard.check_paths([root/name]),"Windows CF_HDROP never matched fixture")
            await card(right,live.KEEP).click()
            if not clipboard.check_paths([root/name]):
                raise RuntimeError("Clipboard changed outside the test; refusing to paste")
            await page.keyboard.press("Control+v")
            await expect(card(right,name)).to_be_visible(timeout=12000)
            verify(dest,name,digest)
            if move:
                await expect(card(left,name)).to_have_count(0)
                assert not (root/name).exists()
            else:
                verify(root,name,digest)
            return {"sha256":digest, "format":"CF_HDROP + real paste"}
        async def copy_path():
            if not clipboard.owns_or_empty():
                raise RuntimeError("Clipboard changed outside the test; stopped before path copy")
            await card(left,live.KEEP).click()
            await page.keyboard.press("Control+Shift+c")
            await until(lambda:clipboard.check_path_text(root/live.KEEP),"Windows text did not equal the complete fixture path")
            return {"format":"CF_UNICODETEXT exactly equals fixture path"}
        try:
            await test("Ctrl+C/Ctrl+V",lambda:clip_transfer(CASES[3],False))
            await test("Ctrl+X/Ctrl+V",lambda:clip_transfer(CASES[4],True))
            await test("Ctrl+Shift+C",copy_path)
        finally:
            clipboard.release_our_data()

    before = win.sha(trash)
    async def to_bin():
        await card(left,trash.name).click()
        await page.keyboard.press("Delete")  # Del is recycle; never Shift+Del
        await expect(card(left,trash.name)).to_have_count(0,timeout=10000)
        assert not trash.exists()
        await until(lambda:win.recycled_payload(trash,before),"No matching $I original path and $R payload; disappearance is not a pass")
        return {"sha256":before,"proof":"matching unique recycle metadata, original absolute path and recycled contents"}
    async def restore():
        payload = win.recycled_payload(trash,before)
        if not payload:
            raise AssertionError("No verified synthetic item to restore")
        await asyncio.to_thread(win.restore_verified,trash,payload,before)
        await until(lambda:trash.is_file() and win.sha(trash)==before,"Shell restore did not recover original bytes")
        await expect(card(left,trash.name)).to_be_visible(timeout=11000)
        return {"sha256":before,"interaction":"Windows Shell restore, not FileLane Ctrl+Z; visible without refresh"}
    await test("Delete-sends-only-selected-file-to-Windows-Recycle-Bin",to_bin)
    if rows[-1]["status"]=="pass":
        await test("Windows-Shell-restore-synthetic-recycle-object",restore)
    else:
        note("Windows-Shell-restore-synthetic-recycle-object","not-run",reason="no verified recycle target")
    if any(row["status"]=="fail" for row in rows):
        raise AssertionError("File interaction failures; inspect file-interactions.json")
    if any(row["status"]=="not-run" for row in rows):
        global PARTIAL
        PARTIAL = True
        print("PARTIAL: see individual not-run rows. This is not a complete native pass.",flush=True)

async def main():
    import psutil
    host=live.archive.host
    normal=host.main
    exe=host.ROOT/"src-tauri"/"target"/"debug"/"filelane.exe"
    before=win.sha(exe) if exe.is_file() else None
    async def drain():
        try:
            await normal()
        finally:
            for _ in range(40):
                if not any((p.info["name"] or "").lower() in ("cargo.exe","rustc.exe","filelane.exe") for p in psutil.process_iter(["name"])):
                    break
                await asyncio.sleep(.2)
    host.fixture,host.fingerprints,host.exercise,host.main=fixture,live.fingerprints,exercise,drain
    host.PASS_MESSAGE="Native smoke finished. Only rows labeled pass were verified."
    if len(sys.argv)>1:
        allowed={"test-file-marquee-isolated.py","test-folder-focus-browser-isolated.py"}
        if len(sys.argv)!=3 or sys.argv[1]!="--safe-host" or sys.argv[2] not in allowed:
            raise SystemExit("Unknown scenario; no native process started")
        legacy=load("existing_filelane_scenario",sys.argv[2])
        host.fixture,host.fingerprints,host.exercise=legacy.fixture,legacy.fingerprints,legacy.exercise
        host.PASS_MESSAGE="Native scenario passed: "+sys.argv[2]
    try:
        await live.archive.guarded_main()
    finally:
        host.main=normal
        if before != (win.sha(exe) if exe.is_file() else None):
            raise RuntimeError("Normal dev binary was not restored; check the private evidence directory")
        print("Normal debug EXE unchanged:",before or "(initially absent)",flush=True)

if __name__=="__main__":
    if os.name != "nt":
        raise SystemExit("Windows native smoke requires Windows")
    asyncio.run(main())
    if PARTIAL:
        raise SystemExit(2)
