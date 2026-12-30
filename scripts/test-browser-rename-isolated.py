"""Targeted Windows FileLane rename acceptance. Run: python scripts/test-browser-rename-isolated.py

Uses a private Tauri/WebView2 process/profile, Vite port and temporary synthetic files;
does not drive an existing window, refresh the listing, mock the bridge or write to user data.
The existing launcher skips an active FileLane/Cargo run and backs up/restores the debug binary.
Results are written as browser-rename.json under the printed private TEMP directory.
"""
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile

sys.dont_write_bytecode = True
from playwright.async_api import expect

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("live_harness", HERE / "test-live-file-refresh-isolated.py")
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
LONG = "01-华为火花奖 KV-修改时间-修改文字间隙-川大.最终版.jpg"
CASES = ["02-普通.txt", "03-取消.txt", "04-碰撞.txt", "05-已存在.txt", "06-双栏.txt", "07-分栏列.txt", "08-详情.txt"]
FOLDER = "09-文件夹.初稿"
INPUT = ".fl-fb-rename-input"
ROWS = []


def fixture(out):
    if out.resolve().parent != Path(tempfile.gettempdir()).resolve() or not out.name.startswith("filelane-focus-acceptance-"):
        raise ValueError("Expected a private acceptance directory")
    directory = out / "synthetic-rename"
    directory.mkdir()
    seed(directory)
    return directory, [directory / live.KEEP]


def seed(directory):
    for name in [LONG, *CASES, live.KEEP, '10-编辑中.txt','12-输入法.txt','13-失焦.txt']:
        (directory / name).write_text("synthetic fixture: " + name, encoding="utf-8")
    (directory / FOLDER).mkdir()
    (directory / FOLDER / "inside.txt").write_text("folder contents preserved", encoding="utf-8")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def disk_hash(root, name):
    path = root / name
    return sha(path / "inside.txt" if path.is_dir() else path)


def item(scope, name, miller=False):
    if miller:
        return scope.locator("button.fl-bw-col-item").filter(has=scope.page.locator(f'[title="{name}"],[aria-label="{name}"]')).or_(
            scope.locator(f'button.fl-bw-col-item[title$="\\\\{name}"]')).first
    return scope.locator(f'[data-item-id$="{name}"]').first


async def exercise(page, out, directory):
    async def case(name, task):
        try:
            result = await task()
            ROWS.append({"case": name, "passed": True, **(result or {})})
        except Exception as error:
            # Keep messages diagnostic but bounded. Only use the synthetic panel for a failure image.
            msg = str(error).replace(str(out), "<TEMP>").replace(str(Path.home()), "<HOME>")
            ROWS.append({"case":name, "passed":False, "error":msg[:1100]})
            try:
                pane = page.get_by_test_id("browser-workspace")
                field = pane.locator(INPUT).first
                if await field.is_visible():
                    await field.screenshot(path=out / (name + "-input.png"), timeout=800)
                await page.keyboard.press("Escape")
            except Exception:
                pass
        finally:
            (out / "browser-rename.json").write_text(json.dumps(ROWS, ensure_ascii=False, indent=2), encoding="utf-8")
            row = ROWS[-1]
            print(name, "PASS" if row["passed"] else "FAIL " + row["error"].splitlines()[0], flush=True)

    await live.focused.click_workspace(page, "浏览")
    browser = page.get_by_test_id("browser-workspace")
    await browser.get_by_role("button", name="单栏", exact=True).click()
    panel = browser.locator(".fl-bw-pane").first
    await live.navigate(page, panel, directory)

    async def start(scope, src, how, miller=False):
        entry = item(scope, src, miller)
        await expect(entry).to_be_visible(timeout=8000)
        if how == "context":
            await entry.click(button="right")
            await page.locator('[data-file-action="rename"]:visible').first.click(timeout=5000)
        elif how == "toolbar":
            await entry.click()
            await browser.get_by_role("button", name="重命名", exact=True).first.click(timeout=5000)
        else:
            await entry.click()
            await page.keyboard.press("F2")
        field = scope.locator(INPUT)
        await expect(field).to_be_visible(timeout=4500)
        await expect(field).to_be_focused(timeout=4500)
        await expect(field).to_have_value(src)
        return field

    async def rename(scope, src, dst, how="F2", action="enter", miller=False):
        before = disk_hash(directory, src)
        if action != "collision":
            assert not (directory / dst).exists(), "fixture destination already exists"
        else:
            original_dest = disk_hash(directory, dst)
        field = await start(scope, src, how, miller)
        if src == LONG or src == FOLDER:
            expected = src if src == FOLDER else src.rsplit(".", 1)[0]
            for _ in range(20):
                span = await field.evaluate("e=>e.value.slice(e.selectionStart,e.selectionEnd)")
                if span == expected:
                    break
                await asyncio.sleep(.05)
            assert span == expected, f"stem selection was {span!r}"
            replacement = dst if src == FOLDER else dst.rsplit(".", 1)[0]
            # Real keyboard typing replaces the selected stem; never pre-fill the extension.
            await page.keyboard.insert_text(replacement)
        else:
            await page.keyboard.press("Control+a")
            await page.keyboard.insert_text(dst)
        await expect(field).to_have_value(dst)
        # Ensure asynchronous selection/refresh doesn't reset the draft or eat a subsequent keystroke.
        await page.wait_for_timeout(220)
        await expect(field).to_be_focused()
        await expect(field).to_have_value(dst)
        if action == "cancel":
            await page.keyboard.press("Escape")
            await expect(field).to_have_count(0)
            await expect(item(scope, src, miller)).to_be_visible()
            assert not (directory / dst).exists() and disk_hash(directory, src) == before
        elif action == "collision":
            await page.keyboard.press("Enter")
            await expect(page.locator(".fl-toast--error:visible,.fl-toast--warning:visible").filter(has_text="已存在").last).to_be_visible(timeout=7000)
            assert disk_hash(directory, src) == before and disk_hash(directory, dst) == original_dest
            await expect(item(scope, src, miller)).to_be_visible()
            await expect(item(scope, dst, miller)).to_be_visible()
        else:
            await page.keyboard.press("Enter")
            await expect(item(scope, dst, miller)).to_be_visible(timeout=10000)
            await expect(item(scope, src, miller)).to_have_count(0, timeout=6000)
            assert not (directory / src).exists(), "old path remains"
            assert disk_hash(directory, dst) == before, "renamed bytes/contents mismatch"
        return {"source":src, "target":dst, "method":how, "action":action, "sourceSha256":before}

    await case("grid-f2-stem", lambda: rename(panel, LONG, "01-新名称.终版.jpg"))
    await case("grid-context-enter", lambda: rename(panel, CASES[0], "02-右键改名.txt", "context"))
    await case("escape", lambda: rename(panel, CASES[1], "03-不应生成.txt", action="cancel"))
    await case("conflict-no-overwrite", lambda: rename(panel, CASES[2], CASES[3], action="collision"))
    await case("folder-toolbar", lambda: rename(panel, FOLDER, "09-文件夹.定稿", "toolbar"))

    async def watched_draft():
        src = "10-编辑中.txt"
        dst = "10-输入不断行.txt"
        earlier = disk_hash(directory, src)
        field = await start(panel, src, "F2")
        await page.keyboard.press("Control+a")
        await page.keyboard.insert_text("10-输入")
        # Keep the caret at end of a partial draft while a REAL watcher updates the listing.
        sibling = directory / "11-监听期间出现.txt"
        sibling.write_text("synthetic watcher event", encoding="utf8")
        await expect(item(panel, sibling.name)).to_be_visible(timeout=10000)
        await page.wait_for_timeout(300)
        await expect(field).to_be_focused()
        caret = await field.evaluate("e=>[e.value,e.selectionStart,e.selectionEnd]")
        if caret != ["10-输入", 5, 5]:
            raise AssertionError(f"directory refresh changed active editor/caret: {caret!r}")
        await page.keyboard.insert_text("不断行.txt")
        await expect(field).to_have_value(dst)
        await page.keyboard.press("Enter")
        await expect(item(panel, dst)).to_be_visible(timeout=8000)
        assert not (directory/src).exists() and disk_hash(directory,dst)==earlier
        return {"source":src, "target":dst, "caretAfterRealWatcher":caret[1:], "sha256":earlier}
    await case("real-watch-mid-edit", watched_draft)

    async def ime():
        # Chromium's actual IME composition events in WebView2, not a claim of hardware/TSF testing.
        src, dst = "12-输入法.txt", "候选确认.txt"
        original = disk_hash(directory, src)
        field = await start(panel, src, "F2")
        await page.keyboard.press("Control+a")
        devtools = await page.context.new_cdp_session(page)
        try:
            await devtools.send("Input.imeSetComposition", {"text":"候选确认", "selectionStart":4, "selectionEnd":4})
            await devtools.send("Input.dispatchKeyEvent", {"type":"rawKeyDown", "key":"Enter", "code":"Enter",
                                                         "windowsVirtualKeyCode":229, "nativeVirtualKeyCode":229})
            await devtools.send("Input.dispatchKeyEvent", {"type":"keyUp", "key":"Enter", "code":"Enter",
                                                        "windowsVirtualKeyCode":229, "nativeVirtualKeyCode":229})
            await expect(field).to_be_focused()
            assert disk_hash(directory,src) == original and not (directory/dst).exists()
            await devtools.send("Input.insertText", {"text":dst})
            await expect(field).to_have_value(dst)
            await page.keyboard.press("Enter")
            await expect(item(panel,dst)).to_be_visible(timeout=10000)
            assert not (directory/src).exists() and disk_hash(directory,dst) == original
            return {"composition":"WebView2 CDP", "sha256":original}
        finally:
            await devtools.detach()
    await case("ime-accept-then-enter", ime)

    async def blur():
        src, dst = "13-失焦.txt", "13-点击空白保存.txt"
        old = disk_hash(directory,src)
        field = await start(panel, src, "F2")
        await page.keyboard.press("Control+a")
        await page.keyboard.insert_text(dst)
        await expect(field).to_have_value(dst)
        # A real pointer click elsewhere, not a script-triggered blur or manual refresh.
        await item(panel,live.KEEP).click()
        await expect(item(panel,dst)).to_be_visible(timeout=10000)
        assert not (directory/src).exists() and disk_hash(directory,dst) == old
        return {"source":src,"target":dst,"sha256":old}
    await case("click-away-commit", blur)


    async def details():
        await panel.locator('summary[aria-label^="视图模式"]').click()
        await page.get_by_role("button", name="详情", exact=True).click(timeout=4000)
        return await rename(panel, CASES[6], "08-详情改名.txt")
    await case("details-f2", details)

    async def dual():
        await browser.get_by_role("button", name="双栏", exact=True).click()
        right = browser.locator(".fl-bw-pane").nth(1)
        await live.navigate(page, right, directory)
        res = await rename(right, CASES[4], "06-右侧新名.txt")
        await expect(item(browser.locator(".fl-bw-pane").first, "06-右侧新名.txt")).to_be_visible(timeout=8000)
        return {**res, "otherPaneUpdated":True}
    await case("dual-right-f2", dual)

    async def columns():
        await browser.get_by_role("button", name="分栏列", exact=True).click()
        view = browser.get_by_test_id("bw-miller-columns")
        return await rename(view, CASES[5], "07-列式新名.txt", miller=True)
    await case("miller-f2", columns)
    if any(not row["passed"] for row in ROWS):
        raise AssertionError("Browser rename acceptance failures; inspect browser-rename.json in the private TEMP directory")


async def main():
    import psutil
    host=live.archive.host
    original_main=host.main
    exe=host.ROOT/"src-tauri"/"target"/"debug"/"filelane.exe"
    before=sha(exe) if exe.is_file() else None
    async def drain_processes():
        try:
            await original_main()
        finally:
            # terminate() on Windows is asynchronous. Give our isolated launcher time to exit
            # before the shared guard decides whether the normal binary can be restored.
            # Never end outside processes; the existing guard still refuses unsafe restoration.
            for _ in range(40):
                if not any((p.info["name"] or "").lower() in ("filelane.exe","cargo.exe","rustc.exe")
                           for p in psutil.process_iter(["name"])):
                    break
                await asyncio.sleep(.2)
    host.fixture=fixture
    host.fingerprints=live.fingerprints
    host.exercise=exercise
    host.main=drain_processes
    host.PASS_MESSAGE="PASS native browser rename paths; see browser-rename.json"
    try:
        await live.archive.guarded_main()
    finally:
        host.main=original_main
        after=sha(exe) if exe.is_file() else None
        if before != after:
            raise RuntimeError("Debug executable changed; do not overwrite a concurrent build. Inspect pre-test backup.")
        print("Original debug executable unchanged:", after or "(initially absent)", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
