"""Windows native live-refresh acceptance (only temporary, synthetic files).

Run from the FileLane checkout: python scripts/test-live-file-refresh-isolated.py
Requires the project native dev prerequisites + Playwright, Pillow and psutil.
No user app/build may be running. The shared debug executable is backed up and
restored by the guarded native host. Results: printed TEMP path / live-refresh.json.
"""
import asyncio
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time

sys.dont_write_bytecode = True
from PIL import Image
from playwright.async_api import expect

HERE = Path(__file__).resolve().parent
TIMEOUT = 16000
KEEP = "00-keep-selected.txt"
PIX = "01-overwrite.png"
CREATED = "02-external-new.png"
RENAME_SOURCE = "00-rename-source.txt"
DELETE_SOURCE = "00-delete-source.txt"
RENAMED = "03-external-renamed.txt"
CHANNELS = {"red": (222, 30, 30), "blue": (30, 30, 222), "green": (30, 222, 30)}
ROWS = []


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


archive = load("guarded_archive_acceptance", "test-public-archive-isolated.py")
focused = load("folder_focus_acceptance", "test-folder-focus-browser-isolated.py")


def png(colour):
    buffer = io.BytesIO()
    Image.new("RGB", (96, 64), CHANNELS[colour]).save(buffer, format="PNG", compress_level=0)
    return buffer.getvalue()


def fixture(out):
    out = out.resolve()
    if out.parent != Path(tempfile.gettempdir()).resolve() or not out.name.startswith("filelane-focus-acceptance-"):
        raise RuntimeError("Refusing to create files outside a private acceptance directory")
    record, _ = focused.fixture(out)
    browser = out / "ordinary-directory"
    browser.mkdir()
    record["ordinary"] = browser
    for directory in (browser, record["linked"]):
        (directory / KEEP).write_text("immutable UI selection fixture", encoding="utf-8")
        (directory / PIX).write_bytes(png("red"))
        (directory / RENAME_SOURCE).write_text("external rename fixture", encoding="utf-8")
        (directory / DELETE_SOURCE).write_text("external delete fixture", encoding="utf-8")
    return record, (browser / KEEP, record["linked"] / KEEP)


def fingerprints(files):
    return tuple(hashlib.sha256(path.read_bytes()).hexdigest() for path in files)


def record_case(out, view, name, start, status="pass", **detail):
    ROWS.append(dict(view=view, case=name, status=status,
                     ms=round((time.perf_counter()-start)*1000), **detail))
    (out / "live-refresh.json").write_text(json.dumps(ROWS, indent=2, ensure_ascii=False), encoding="utf-8")
    print(view, name, status, ROWS[-1]["ms"], "ms", flush=True)


def card(scope, name, canvas=False):
    if canvas:
        return scope.locator('[data-grid-key]').filter(has=scope.page.locator(f'[aria-label="{name}"]')).first
    return scope.locator(f'.fl-fb-card[data-item-id$="{name}"]').first


async def pixel(img, colour, out, filename):
    channel = {"red": 0, "green": 1, "blue": 2}[colour]
    until = time.monotonic() + TIMEOUT/1000
    fraction = 0
    while time.monotonic() < until:
        if await img.count() and await img.is_visible():
            try:
                rect = await img.bounding_box(timeout=1400)
                if not rect or rect["width"] < 2 or rect["height"] < 2:
                    await asyncio.sleep(.18)
                    continue
                # Locator.screenshot() can scroll the very viewport under test.
                # Clip the existing screen; do not scroll any DOM element.
                shot = await img.page.screenshot(clip=rect, timeout=1800, animations="allow")
                with Image.open(io.BytesIO(shot)) as original:
                    sample = original.convert("RGB").resize((32, 32))
                    fraction = sum(1 for p in sample.getdata()
                        if p[channel] > 100 and p[channel] > max(p[(channel+1)%3], p[(channel+2)%3])+55) / 1024
                if fraction >= .35:
                    (out / filename).write_bytes(shot)
                    return round(fraction, 3)
            except Exception as ex:
                if "Timeout" not in str(ex) and "detached" not in str(ex): raise
        await asyncio.sleep(.18)
    raise AssertionError(f"{filename}: expected real {colour} pixels, fraction={fraction:.3f}")


async def surface(page, out, view, scope, directory, initial, canvas=False):
    selected = card(scope, KEEP, canvas)
    img = card(scope, PIX, canvas).locator("img").first
    imagefile = directory / PIX
    made, renamed = directory / CREATED, directory / RENAMED
    rename_source, delete_source = directory / RENAME_SOURCE, directory / DELETE_SOURCE
    assert not made.exists() and not renamed.exists() and rename_source.exists() and delete_source.exists()
    await expect(selected).to_be_visible(timeout=TIMEOUT)
    # Establish a real independent sibling selection. Do not click/navigate/refresh during mutations.
    await selected.click()
    attr = "aria-selected" if canvas else "aria-pressed"
    await expect(selected).to_have_attribute(attr, "true", timeout=5000)
    started = time.perf_counter()
    fraction = await pixel(img, initial, out, f"{view}-initial-{initial}.png")
    record_case(out, view, "initial-thumbnail", started, colour=initial, fraction=fraction)
    symbol = await img.evaluate("e => {const a=[];for(let p=e.parentElement;p;p=p.parentElement) if(/auto|scroll/.test(getComputedStyle(p).overflowY)) a.push([p.scrollLeft,p.scrollTop]);return a}")
    async def stable():
        await expect(selected).to_have_attribute(attr, "true", timeout=1500)
        scroll = await img.evaluate("e => {const a=[];for(let p=e.parentElement;p;p=p.parentElement) if(/auto|scroll/.test(getComputedStyle(p).overflowY)) a.push([p.scrollLeft,p.scrollTop]);return a}")
        assert symbol == scroll, f"Scroll position changed: {symbol} -> {scroll}"
    async def added():
        made.write_bytes(png("blue"))
        tile = card(scope, CREATED, canvas)
        await expect(tile).to_be_visible(timeout=TIMEOUT)
        score = await pixel(tile.locator("img").first, "blue", out, f"{view}-external-new.png")
        return {"colour": "blue", "fraction": score}
    async def move():
        # An initially present file makes rename independent of the create case.
        await expect(card(scope, RENAME_SOURCE, canvas)).to_be_visible(timeout=3000)
        rename_source.rename(renamed)
        await expect(card(scope, RENAMED, canvas)).to_be_visible(timeout=TIMEOUT)
        await expect(card(scope, RENAME_SOURCE, canvas)).to_have_count(0, timeout=TIMEOUT)
    async def drop():
        # Never mark a deletion pass for a file that wasn't visible before.
        await expect(card(scope, DELETE_SOURCE, canvas)).to_be_visible(timeout=3000)
        delete_source.unlink()
        await expect(card(scope, DELETE_SOURCE, canvas)).to_have_count(0, timeout=TIMEOUT)
    async def overwrite(colour, atomic):
        previous = imagefile.stat()
        destination = imagefile.with_name(".temporary-save") if atomic else imagefile
        destination.write_bytes(png(colour))
        assert previous.st_size == destination.stat().st_size
        if atomic: os.replace(destination, imagefile)
        score = await pixel(img, colour, out, f"{view}-{'atomic' if atomic else 'inplace'}-{colour}.png")
        return {"colour": colour, "fraction": score, "sameByteLength": True}
    first = "blue" if initial != "blue" else "red"
    for name, func in (("external-create", added), ("external-rename", move), ("external-delete", drop),
                       ("same-name-inplace-thumbnail", lambda: overwrite(first, False)),
                       ("same-name-atomic-thumbnail", lambda: overwrite("green", True))):
        start = time.perf_counter()
        try:
            info = await func()
            await stable()
            record_case(out, view, name, start, selectionStable=True, scrollStable=True, **(info or {}))
        except Exception as err:
            record_case(out, view, name, start, "failed", error=type(err).__name__)
            print("FAILED", view, name, err, flush=True)
            if canvas and name == "external-create":
                await watch_diagnostics(page,out,"external-folder-failed-auto-create")
                (out/"live-refresh-canvas-failed-cards.json").write_text(json.dumps(await scope.locator("[data-grid-key]").evaluate_all("(a)=>a.map(e=>e.innerText)"),ensure_ascii=False,indent=2),encoding="utf8")
                raise AssertionError("Automatic canvas create failed; native diagnostics saved. No explicit watch used.") from err
    # Return independent fixtures to their starting presence for the focus view.
    if made.exists(): made.unlink()
    if renamed.exists(): renamed.rename(rename_source)
    if not delete_source.exists(): delete_source.write_text("external delete fixture", encoding="utf-8")
    await asyncio.sleep(.9)


async def grid_mode(page, pane):
    menu = pane.locator('summary[aria-label^="视图模式"]')
    await expect(menu).to_be_visible(timeout=8000)
    current = await menu.get_attribute("aria-label")
    if current and current.endswith("网格"):
        return
    await menu.click()
    await page.get_by_role("button", name="网格", exact=True).click(timeout=8000)


async def navigate(page, pane, path):
    await pane.locator(".fl-fb-scroll").focus()
    await page.keyboard.press("Control+l")
    address = pane.get_by_label("地址栏路径")
    if not await address.is_visible():
        crumb = pane.locator(".fl-fb-crumb-box").first
        rect = await crumb.bounding_box()
        await crumb.click(position={"x": rect["width"]-6, "y":rect["height"]/2})
    await expect(address).to_be_visible(timeout=8000)
    await address.fill(str(path))
    await address.press("Enter")
    await expect(focused.mq.full_marker(pane, KEEP)).to_be_visible(timeout=TIMEOUT)
    await grid_mode(page, pane)
    await expect(card(pane, KEEP)).to_be_visible(timeout=TIMEOUT)


async def watch_diagnostics(page, out, view):
    # Read-only tap on the real Tauri event stream. No explicit watch registration,
    # no synthetic IPC dispatch and no extra polling on source directories.
    result = await page.evaluate(r"""async () => {
      try {
        if (!window.__liveRefreshNativeTap) {
          window.__liveRefreshNativeTap=[];
          const api=window.__TAURI_INTERNALS__;
          await api.invoke('plugin:event|listen', {
            event:'ipc:push', target:{kind:'Any'},
            handler:api.transformCallback(e=>{
              const envelope=e.payload;
              if (envelope?.event !== 'fs:items-changed') return;
              const p=envelope.payload;
              const leaf=path=>String(path||'').split(/[\\/]/).filter(Boolean).pop();
              window.__liveRefreshNativeTap.push({
                rootLeaf:leaf(p.rootPath), rescanRequired:p.rescanRequired,
                changes:(p.changes||[]).map(c=>({kind:c.kind,file:leaf(c.path),entry:leaf(c.entry?.path)}))
              });
            })
          });
        }
        const list=window.__liveRefreshNativeTap.splice(0);
        return {events:list};
      } catch (error) { return {error:String(error)}; }
    }""")
    path=out/"live-refresh-native-events.json"
    prior=json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    prior[view]=result
    path.write_text(json.dumps(prior,ensure_ascii=False,indent=2),encoding="utf-8")


async def exercise(page, out, record):
    out = out.resolve()
    await focused.click_workspace(page, "浏览")
    browser = page.get_by_test_id("browser-workspace")
    await browser.get_by_role("button", name="单栏", exact=True).click()
    pane = browser.locator(".fl-bw-pane").first
    await navigate(page, pane, record["ordinary"])
    # Open a synthetic independent browser directory first (without testing it yet), so the
    # canvas startup reproduces the prior failure precisely. Test canvas first.

    # Seed only a synthetic project record and load it once, between scenarios.
    await focused.open_project(page, record, seed=True)
    folder = page.locator('.react-flow__node[data-id="external-focus"]')
    await expect(card(folder, KEEP, True)).to_be_visible(timeout=TIMEOUT)
    camera = await focused.stable_camera(page)
    box = await folder.evaluate("e=>e.style.transform")
    await watch_diagnostics(page,out,"canvas-start")
    await surface(page, out, "external-folder-on-canvas", folder, record["linked"], "red", True)
    await watch_diagnostics(page,out,"external-folder-on-canvas")
    assert camera == await focused.stable_camera(page) and box == await folder.evaluate("e=>e.style.transform")
    record_case(out, "canvas", "camera-and-node-position-stable", time.perf_counter())

    await folder.locator('[data-workbench-actions="external-focus"]').click()
    await page.locator('[data-workbench-menu="external-focus"]').get_by_role("button", name="聚焦", exact=True).click()
    overlay = page.get_by_test_id(focused.FOCUS_TESTID)
    await expect(overlay).to_be_visible(timeout=TIMEOUT)
    assert Path(await overlay.get_attribute("data-folder-path")).resolve() == record["linked"].resolve()
    pane = overlay.locator(".fl-bw-pane").first
    await grid_mode(page, pane)
    await watch_diagnostics(page,out,"focus-start")
    await surface(page, out, "focused-external-folder", pane, record["linked"], "green")
    await watch_diagnostics(page,out,"focused-external-folder")
    await overlay.get_by_role("button", name="关闭聚焦文件浏览器", exact=True).click()
    assert camera == await focused.stable_camera(page)
    record_case(out, "focus", "canvas-camera-when-closed", time.perf_counter())
    await page.get_by_role("button",name="关闭 "+record["project"]["name"],exact=True).click()
    await focused.click_workspace(page,"浏览")
    browser=page.get_by_test_id("browser-workspace")
    pane=browser.locator(".fl-bw-pane").first
    await navigate(page,pane,record["ordinary"])
    await watch_diagnostics(page,out,"browser-start")
    await surface(page,out,"browser-without-project",pane,record["ordinary"],"red")
    await watch_diagnostics(page,out,"browser-without-project")
    failed = [(r["view"],r["case"]) for r in ROWS if r["status"] != "pass"]
    if failed: raise AssertionError(f"Live-refresh failures: {failed}")


async def diagnostic_exercise(page, out, record):
    """Native-only wire diagnosis. Only watcher registration is explicitly
    nudged in the second phase if the first automatic registration proves absent.
    """
    await focused.click_workspace(page,"浏览")
    browser=page.get_by_test_id("browser-workspace")
    await browser.get_by_role("button",name="单栏",exact=True).click()
    await navigate(page,browser.locator(".fl-bw-pane").first,record["ordinary"])
    # Repeat the same context/reload path as acceptance, but tap before the
    # project canvas is opened and mounts its FolderNode.
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",record["project"])
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_label("工作空间").wait_for(timeout=30000)
    bridge_tap=await page.evaluate(r"""async () => {
      try {
        const u=performance.getEntriesByType('resource').map(x=>x.name)
          .find(u=>new URL(u).pathname.endsWith('/src/core/services/bridge.service.ts'));
        if(!u)return {error:'BridgeService module URL not found'};
        const {BridgeService}=await import(u);
        const old=BridgeService.prototype.invoke;
        const leaf=x=>String(x||'').split(/[\\/]/).filter(Boolean).pop();
        window.__liveRefreshBridgeTap=[];
        BridgeService.prototype.invoke=function(command,request) {
          const tracked=command==='fs:watch-directory'||command==='fs:unwatch-directory'||command==='fs:list-children';
          const path=request?.rootPath??request?.parentPath??request?.path;
          if(!tracked||!String(path||'').includes('filelane-focus-acceptance-')) return old.call(this,command,request);
          const row={command,path,recursive:request?.recursive};
          window.__liveRefreshBridgeTap.push(row);
          return old.call(this,command,request).then(response=>{
            row.response={watching:response?.watching,rootPath:response?.rootPath,totalCount:response?.totalCount};
            return response;
          },error=>{row.error=String(error);throw error});
        };
        return {tapped:true,module:new URL(u).pathname};
      }catch(error){return {error:String(error)}}
    }""")
    await watch_diagnostics(page,out,"diagnostic-start")
    print("BRIDGE TAP",bridge_tap,flush=True)
    await focused.open_project(page,record)
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    await expect(card(folder,KEEP,True)).to_be_visible(timeout=TIMEOUT)
    await focused.stable_camera(page)
    data={"bridgeTap":bridge_tap}
    def emit():
        (out/"live-refresh-wire-diagnostic.json").write_text(json.dumps(data,indent=2,ensure_ascii=False),encoding="utf-8")
    async def snapshot(stage):
        data[stage]=dict(
            cards=await folder.locator('[data-grid-key]').evaluate_all("(a)=>a.map(e=>e.innerText)"),
            bridge=await page.evaluate("()=>window.__liveRefreshBridgeTap||[]"))
        await watch_diagnostics(page,out,stage)
        data[stage]["events"]=json.loads((out/"live-refresh-native-events.json").read_text(encoding="utf8"))[stage]
        emit()
        print(stage,json.dumps(data[stage],ensure_ascii=False),flush=True)
    await snapshot("canvas-baseline")
    a="02-native-auto-watch.png"; b="03-native-manual-watch.png"
    (record["linked"]/a).write_bytes(png("blue"))
    await asyncio.sleep(4)
    await snapshot("automatic-create")
    if not await card(folder,a,True).is_visible():
        # Only temporary directory, and only after the unassisted scenario has
        # failed. This cannot be counted as an automatic refresh pass.
        data["explicitWatchResponse"]=await page.evaluate("""async path =>
          window.__TAURI_INTERNALS__.invoke('ipc_invoke',{
            command:'fs:watch-directory',payload:{rootPath:path,recursive:false}})
        """,str(record["linked"]))
        emit()
        print("EXPLICIT TEST-ONLY WATCH",data["explicitWatchResponse"],flush=True)
        (record["linked"]/b).write_bytes(png("green"))
        await asyncio.sleep(4)
        await snapshot("explicit-watch-create")
    else:
        print("Automatic create visible; explicit test-only watch not needed.",flush=True)


async def held_diagnostic_exercise(page, out, record):
    """Hold one native isolated process while TypeScript-only fixes are evaluated.
    A request file accepts exactly 'retry' or 'stop'. No manual watch registration.
    """
    await focused.click_workspace(page,"浏览")
    browser=page.get_by_test_id("browser-workspace")
    await browser.get_by_role("button",name="单栏",exact=True).click()
    await navigate(page,browser.locator(".fl-bw-pane").first,record["ordinary"])
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",record["project"])
    request=out/"live-refresh-retry.request"
    records=[]
    deadline=time.monotonic()+480
    for attempt in range(1,13):
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_label("工作空间").wait_for(timeout=30000)
        await page.evaluate("()=>{window.__FL_WATCH_TRACE__=[]}")
        await watch_diagnostics(page,out,f"held-{attempt}-start")
        await focused.open_project(page,record)
        folder=page.locator('.react-flow__node[data-id="external-focus"]')
        await expect(card(folder,KEEP,True)).to_be_visible(timeout=TIMEOUT)
        await focused.stable_camera(page)
        file=record["linked"]/f"02-watch-attempt-{attempt:02}.png"
        assert not file.exists()
        file.write_bytes(png("blue"))
        start=time.perf_counter()
        try:
            await expect(card(folder,file.name,True)).to_be_visible(timeout=6000)
            visible=True
        except AssertionError:
            visible=False
        await watch_diagnostics(page,out,f"held-{attempt}-result")
        row=dict(attempt=attempt,visible=visible,ms=round((time.perf_counter()-start)*1000),
                 trace=await page.evaluate("()=>window.__FL_WATCH_TRACE__||[]"),
                 cards=await folder.locator("[data-grid-key]").evaluate_all("(a)=>a.map(e=>e.innerText)"),
                 events=json.loads((out/"live-refresh-native-events.json").read_text(encoding="utf8"))[f"held-{attempt}-result"])
        records.append(row)
        (out/"live-refresh-held-diagnostic.json").write_text(json.dumps(records,indent=2,ensure_ascii=False),encoding="utf8")
        print("HELD DIAGNOSTIC",attempt,"visible",visible,"elapsed",row["ms"],"trace rows",len(row["trace"]),flush=True)
        print("HOLDING ISOLATED NATIVE WINDOW; request retry or stop in",request,flush=True)
        while time.monotonic()<deadline and not request.exists():
            await asyncio.sleep(.25)
        if not request.exists(): break
        action=request.read_text(encoding="utf8").strip().lower()
        request.unlink()
        if action=="stop": break
        if action!="retry": raise ValueError("Unsupported diagnostic request")
        file.unlink()
        await asyncio.sleep(.5)
    print("Held diagnostics completed without requesting any explicit watch.",flush=True)


if __name__ == "__main__":
    archive.host.fixture = fixture
    archive.host.fingerprints = fingerprints
    archive.host.exercise = (held_diagnostic_exercise if "--hold-canvas" in sys.argv else diagnostic_exercise if "--diagnose-canvas" in sys.argv else exercise)
    archive.host.PASS_MESSAGE = ("Diagnostic completed; inspect the recorded native event/bridge traces." if ("--diagnose-canvas" in sys.argv or "--hold-canvas" in sys.argv) else "PASS live directory updates, actual thumbnail pixel replacements, retained selection and camera")
    asyncio.run(archive.guarded_main())
