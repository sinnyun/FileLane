"""Targeted, isolated Windows acceptance for the annotated FileLane Browser workspace.

From the repository root:
    python -B scripts/test-browser-markup-isolated.py
    python -B scripts/test-browser-markup-isolated.py --browser-only
Default: independent native Tauri/WebView2 test, safely skips a running FileLane.
Browser-only: installed Chrome, fresh profile, actual application UI paired
with synthetic read-only bridge data; does not validate Windows IPC or disk I/O.
Prerequisites: dependencies installed in the project, Python Playwright, psutil,
Pillow and (for the native variant) Rust/Bun. A fresh TEMP directory holds test
data and screenshots. No destructive actions, user profiles or windows are used.
"""
import asyncio
import importlib.util
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
from playwright.async_api import expect

HERE = Path(__file__).resolve().parent


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


host = module("markup_isolated_host", "test-folder-focus-isolated.py")
focus = module("markup_focus_fixture", "test-folder-focus-browser-isolated.py")


def fixture(out):
    r, sources = focus.fixture(out)
    r["normal"] = Path(r["project"]["rootPath"])
    (r["normal"] / "原浏览标记.txt").write_text("private fixture", encoding="utf8")
    (r["normal"] / "资料文件夹").mkdir()
    (r["normal"] / "结构.json").write_text("{}", encoding="utf8")
    return r, sources


def state(record):
    def pane(side, path, view):
        ident = "markup-" + side
        return dict(tabs=[dict(id=ident, path=str(path), viewMode=view, groupBy="type",
                               sortBy="name", sortDir="asc", query="")], activeTabId=ident)
    return dict(layoutMode="dual", activePane="left", splitRatio=.5, sidebarOpen=True,
                collapsedSections=["drives","quick"], previewOpen=True,
                favorites=[dict(path=str(record["normal"]), label="验收收藏")],
                recents=[str(record["linked"])],
                panes=dict(left=pane("left", record["normal"], "grid"),
                           right=pane("right", record["linked"], "details")))


def item(pane, filename):
    return pane.locator('[data-marquee-key$="' + filename + '"]').first


async def geometry(locator):
    return await locator.evaluate("(e)=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}}")


async def screenshot(page, path):
    if not await page.evaluate("Boolean(window.__TAURI_INTERNALS__)"):
        await page.screenshot(path=path)
        return
    # Synthetic data only. Mask system drive/quick links, temp-profile crumbs and path metadata.
    await page.screenshot(path=path, mask=[
        page.locator(".fl-fb-crumb-box, .fl-bw-preview-path, .fl-bw-drive-groups, .fl-bw-sidebar-section .fl-bw-quick-item"),
        page.locator(".fl-bw-sidebar-section:first-child :is(ul, .fl-bw-sidebar-group-body)"),
    ], mask_color="#30353c")


async def exercise(page, out, record):
    evidence = []
    def ok(name, **details):
        msg = {"check": name, **details}
        evidence.append(msg)
        print("MARKUP", json.dumps(msg, ensure_ascii=True), flush=True)
        (out / "markup-checks.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf8")

    await page.evaluate("""([p,s])=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([p]));localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(s))}""",
                        [record["project"], state(record)])
    await page.reload(wait_until="domcontentloaded")
    title = page.locator(".fl-titlebar")
    nav = title.get_by_label("工作空间")
    await nav.get_by_role("button", name="浏览", exact=True).click()
    workspace = page.get_by_test_id("browser-workspace")
    left, right = [workspace.get_by_test_id("bw-pane-" + side) for side in ("left", "right")]
    await expect(item(left, "原浏览标记.txt")).to_be_visible(timeout=20000)
    await expect(item(right, "聚焦图片.png")).to_be_visible(timeout=20000)
    nav_metrics = {}
    for label in ("浏览", "项目", "项目库"):
        b = nav.get_by_role("button", name=label, exact=True)
        assert await b.locator("svg").count(), label + " missing icon"
        r = await geometry(b)
        assert r["h"] >= 30 and r["w"] >= 52, (label, r)
        nav_metrics[label] = r
    assert nav_metrics["项目"]["x"] - nav_metrics["浏览"]["right"] >= 3
    ok("three named workspace buttons, visible icons, spacing and target size", **nav_metrics)

    query = title.get_by_test_id("browse-title-search")
    await expect(query).to_have_count(1)
    await expect(query).to_be_visible()
    await expect(left.locator('input[placeholder*=搜索]')).to_have_count(0)
    await expect(right.locator('input[placeholder*=搜索]')).to_have_count(0)
    scope = right.get_by_role("button", name=re.compile("子目录|当前层|递归"))
    await query.fill("原浏览标记")
    await expect(item(left, "结构.json")).to_have_count(0)
    await expect(item(left, "原浏览标记.txt")).to_be_visible()
    await right.get_by_role("tab").first.click()
    await expect(query).to_have_value("")
    await query.fill("子级标记")
    await expect(item(right, "聚焦图片.png")).to_have_count(0)
    await expect(item(right, "子级标记.txt")).to_have_count(0)
    await scope.click()
    await expect(item(right, "子级标记.txt")).to_be_visible(timeout=12000)
    await left.get_by_role("tab").first.click()
    await expect(query).to_have_value("原浏览标记")
    await query.fill("")
    await right.get_by_role("tab").first.click()
    await expect(query).to_have_value("子级标记")
    await query.fill("")
    await scope.click()
    await expect(item(right, "聚焦图片.png")).to_be_visible()
    ok("titlebar search follows active pane; local and recursive results differ; no lower duplicate")

    separators = workspace.locator(".fl-bw-sidebar-section + .fl-bw-sidebar-section")
    bounds = await separators.evaluate_all("(xs)=>xs.map(e=>[getComputedStyle(e).borderBlockStartStyle,getComputedStyle(e).borderBlockStartWidth])")
    assert len(bounds) >= 3 and all(s != "none" and float(w.removesuffix("px")) > 0 for s,w in bounds), bounds
    group = right.locator("section + section > .fl-fb-group-title-row").first
    await expect(group).to_be_visible()
    assert await group.evaluate("(e)=>getComputedStyle(e,'::after').borderTopStyle") == "dashed"
    gb = group.get_by_role("button")
    await gb.click()
    await expect(gb).to_have_attribute("aria-expanded","false")
    await gb.click()
    await expect(gb).to_have_attribute("aria-expanded","true")
    ok("sidebar major sections separated; dashed file group rows stay collapsible", sections=len(bounds)+1)

    await item(right, "聚焦图片.png").click()
    preview = workspace.locator(".fl-bw-preview")
    footer = preview.locator(":scope > .fl-bw-preview-actions")
    await expect(footer.get_by_role("button", name="加入收集篮", exact=True)).to_be_visible()
    pr, fr = await geometry(preview), await geometry(footer)
    assert abs(fr["bottom"] - pr["bottom"]) < 12, (pr,fr)
    await expect(footer.get_by_role("button", name="复制到对侧", exact=True)).to_be_visible()
    await footer.get_by_role("button", name="加入收集篮", exact=True).click()
    await expect(workspace.get_by_role("button", name=re.compile(r"收集篮.*1"))).to_be_visible()
    delete = footer.get_by_role("button",name="删除",exact=True)
    assert await delete.evaluate("(e)=>{let r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"),"collection pill blocks the delete action"
    basket = workspace.get_by_role("button", name=re.compile(r"收集篮.*1"))
    await basket.click()
    drawer = page.get_by_role("region",name="临时文件收集篮")
    await expect(drawer).to_be_visible()
    assert (await geometry(drawer))["y"] < fr["y"]
    await drawer.get_by_role("button",name="收起收集篮",exact=True).click()
    await expect(drawer).to_have_count(0)
    ok("bottom actions pinned and hit-testable with a nonempty collection; top basket opens and closes", gap=pr["bottom"]-fr["bottom"])

    await screenshot(page, out / "markup-dual.png")
    tail = workspace.locator(".fl-bw-end-actions")
    await expect(tail.get_by_role("button",name=re.compile("收集篮"))).to_be_visible()
    assert await tail.locator("summary").count() >= 1
    before, end = await geometry(workspace.get_by_label("浏览布局")), await geometry(tail)
    assert end["x"] >= before["right"], (before, end)
    ok("collection and tools in trailing command group")
    issues=[]
    await pane_controls(page, left, right, ok,issues,out)

    layouts = workspace.get_by_label("浏览布局")
    await layouts.get_by_role("button", name="单栏", exact=True).click()
    await expect(right).not_to_be_visible()
    await expect(item(left,"原浏览标记.txt")).to_be_visible()
    cdp = await page.context.new_cdp_session(page)
    try:
        await cdp.send("Emulation.setDeviceMetricsOverride", dict(width=960,height=640, deviceScaleFactor=1,mobile=False))
        if page.viewport_size:
            old_vp = page.viewport_size
            await page.set_viewport_size({"width":960,"height":640})
        assert await page.evaluate("innerWidth") == 960
        await expect(query).to_be_visible()
        assert (await geometry(query))["w"] >= 68
        await query.fill("结构")
        await expect(item(left,"结构.json")).to_be_visible()
        await expect(item(left,"原浏览标记.txt")).to_have_count(0)
        await query.fill("")
        await screenshot(page, out / "markup-single-960.png")
        await layouts.get_by_role("button",name="双栏",exact=True).click()
        await expect(right).to_be_visible()
        await screenshot(page,out/"markup-dual-960-before.png")
        await pane_controls(page,left,right,ok,issues,out)
        await screenshot(page, out / "markup-dual-960.png")
        if not await page.evaluate("Boolean(window.__TAURI_INTERNALS__)"):
            await left.get_by_role("tab").first.click()
            await layouts.get_by_role("button",name="分栏列",exact=True).click()
            await expect(query).to_have_attribute("aria-label","搜索当前列")
            columns=workspace.locator(".fl-bw-column.is-active")
            await expect(columns.get_by_label("结构.json",exact=True)).to_be_visible(timeout=10000)
            await query.fill("结构")
            await expect(columns.get_by_label("原浏览标记.txt",exact=True)).to_have_count(0)
            await expect(columns.get_by_label("结构.json",exact=True)).to_be_visible()
            await query.fill("")
            ok("Miller active column uses top search; other filenames filtered")
        await layouts.get_by_role("button",name="单栏",exact=True).click()
    finally:
        await cdp.send("Emulation.clearDeviceMetricsOverride")
        if "old_vp" in locals():
            await page.set_viewport_size(old_vp)
        await cdp.detach()
    ok("single-pane layout and active search at 960x640 emulated CSS viewport")

    project = left.get_by_role("button", name="在项目画布中打开", exact=True)
    await project.click()
    await expect(page.get_by_test_id("workbench-root")).to_be_visible(timeout=25000)
    await expect(query).to_have_count(0)
    folder = page.locator('.react-flow__node[data-id="external-focus"]')
    await folder.locator('[data-workbench-actions="external-focus"]').click(timeout=12000)
    await page.locator('[data-workbench-menu="external-focus"]').get_by_role("button",name="聚焦",exact=True).click()
    focused = page.get_by_test_id("focused-folder-overlay")
    await expect(item(focused,"聚焦-02.txt")).to_be_visible(timeout=16000)
    local = focused.locator('input[placeholder="搜索文件、文件夹…"]')
    await expect(local).to_be_visible()
    await local.fill("聚焦-02")
    await expect(item(focused,"聚焦-02.txt")).to_be_visible()
    await expect(item(focused,"聚焦-03.txt")).to_have_count(0)
    await focused.get_by_role("button",name="关闭聚焦文件浏览器").click()
    await expect(focused).to_have_count(0)
    ok("compact project action opened registered project; focused real folder retained its search; title search hidden on canvas")
    assert not issues, "Missed menu first click: "+str(issues)


async def pane_controls(page, left, right, ok, issues, out):
    for side, pane in (("left", left),("right", right)):
        btn = lambda rx: pane.get_by_role("button",name=re.compile(rx)).first
        copy = btn("复制.*路径")
        await expect(copy).to_be_visible()
        project = pane.get_by_role("button", name="在项目画布中打开", exact=True)
        if side=="left":
            await expect(project).to_be_visible()
        else:
            await expect(project).to_have_count(0)
        bounds=[]
        for kind,rx in (("sort","排序"),("group","分组"),("view","视图|查看方式"),("scope","当前层|子目录|递归")):
            control=pane.locator({'sort':'summary[aria-label^="排序，"]','group':'summary[aria-label^="分组，"]','view':'summary[aria-label^="视图模式"]'}[kind]) if kind in ("sort","group","view") else btn(rx)
            await expect(control).to_be_visible()
            assert await control.locator("svg").count(), (side,kind)
            assert await control.get_attribute("title"), (side,kind,"no tooltip")
            cr, rr = await geometry(copy), await geometry(control)
            assert rr["x"] >= cr["right"] - 2 and abs(rr["y"]+rr["h"]/2-cr["y"]-cr["h"]/2)<12,(side,kind,cr,rr)
            bounds.append(rr["w"])
            if kind in ("sort","group","view"):
                await page.evaluate("""()=>{window.__markupEvents=[];if(window.__markupInstalled)return;window.__markupInstalled=true;for(const ev of ['pointerdown','pointerup','click'])document.addEventListener(ev,e=>{const t=e.target.closest('button,summary');window.__markupEvents.push([ev,t?.getAttribute('aria-label')||t?.title,e.clientX,e.clientY,t?.getBoundingClientRect().y])},true)}""")
                await control.click()
                if not await control.evaluate("(e)=>e.closest('details').open"):
                    details = {"side":side,"kind":kind,"viewWidth":await page.evaluate("innerWidth"),"before":rr,"after":await geometry(control),"events":await page.evaluate("window.__markupEvents")}
                    await screenshot(page,out/f"menu-issue-{side}-{kind}.png")
                    print("FIRST_CLICK_MISS",json.dumps(details,ensure_ascii=False),flush=True)
                    issues.append(details)
                    await control.click()
                assert abs((await geometry(control))["y"]-rr["y"])<1, (side,kind,"pointer-down changed address-row y")
                assert await control.evaluate("(e)=>e.closest('details').open"),(side,kind)
                menu = control.locator("..").locator(".fl-command-popover")
                await expect(menu).to_be_visible()
                assert await menu.evaluate("(e)=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1}"),(side,kind,"clipped menu")
                await page.keyboard.press("Escape")
        ok("address-row controls and menus after copy path", side=side,widths=bounds)


async def browser_only():
    """Real Chromium UI with read-only synthetic file listings; NOT a native IPC/Windows test."""
    import base64
    import os
    import shutil
    import subprocess
    import tempfile
    from urllib.request import urlopen
    from playwright.async_api import async_playwright
    out = Path(tempfile.mkdtemp(prefix="filelane-browser-markup-web-"))
    root = HERE.parent
    print("BROWSER UI EVIDENCE", out, flush=True)
    record, tree = fixture(out)
    before = focus.fingerprints(tree)
    listings = {}
    for directory in [tree, *[d for d in tree.rglob("*") if d.is_dir() and ".filelane" not in d.parts]]:
        rows=[]
        for f in directory.iterdir():
            if f.name.startswith("."):
                continue
            rows.append(dict(id=str(f),name=f.name,path=str(f),kind="folder" if f.is_dir() else "image" if f.suffix==".png" else "file",
                             size=f.stat().st_size,mtimeMs=1700000000000,mimeType="image/png" if f.suffix==".png" else None))
        listings[str(directory)] = rows
    png = "data:image/png;base64,"+base64.b64encode((record["linked"]/"聚焦图片.png").read_bytes()).decode()
    actual_doc=Path(record["project"]["workspaceFilePath"]).read_text(encoding="utf8")
    # Keep all on-screen paths synthetic, including the parents in column view.
    # This mapping exists only inside the isolated browser test and touches no external directories.
    alias=r"F:\演示资料"
    def alias_json(obj):
        a=json.dumps(str(tree), ensure_ascii=False)[1:-1]
        b=json.dumps(alias, ensure_ascii=False)[1:-1]
        return json.loads(json.dumps(obj,default=str,ensure_ascii=False).replace(a,b))
    listings=alias_json(listings)
    actual_doc=json.dumps(alias_json(json.loads(actual_doc)),ensure_ascii=True)
    record=alias_json(record)
    mock = """
;const markupListings=LISTINGS, markupDoc=PROJECT, markupPath=WORKSPACEPATH;
const oldInvoke = BridgeService.prototype.invoke; const oldAsset=BridgeService.prototype.toAssetUrl;
BridgeService.prototype.toAssetUrl=function(p,v){if(p.endsWith("聚焦图片.png"))return SYNTHETICIMAGE;return oldAsset.call(this,p,v)};
BridgeService.prototype.invoke = function(command,req) {
  if(command==="host:list-quick-access")return Promise.resolve({entries:[{id:"downloads",label:"示例入口",path:markupDoc.rootPath}]});
  if(command==="fs:list-children"){const rows=markupListings[req.parentPath]||[]; return Promise.resolve({entries:rows.slice(req.offset||0,(req.offset||0)+(req.limit||500)),parentPath:req.parentPath,totalCount:rows.length,directFolderCount:rows.filter(r=>r.kind==="folder").length,directFileCount:rows.filter(r=>r.kind!=="folder").length,totalRecursiveCount:rows.length});}
  if(command==="fs:windows-search"){const rows=Object.values(markupListings).flat().filter(x=>x.path.startsWith(req.rootPath+String.fromCharCode(92))&&x.name.includes(req.query));return Promise.resolve({entries:rows,totalCount:rows.length});}
  if(command==="host:open-workspace"&&req.path===markupPath) return Promise.resolve(structuredClone(markupDoc));
  return oldInvoke.call(this,command,req)
};
""".replace("LISTINGS",json.dumps(listings,ensure_ascii=True)).replace("PROJECT",actual_doc).replace("WORKSPACEPATH",json.dumps(record["project"]["workspaceFilePath"])).replace("SYNTHETICIMAGE",json.dumps(png))
    port = host.port()
    vite = out/"run.mjs"
    opts = dict(optimizeDeps={"include":["@xyflow/system"]},root=str(root),configFile=str(root/"vite.config.ts"),cacheDir=str(out/"vite-cache"),server=dict(host="127.0.0.1",port=port,strictPort=True))
    vite.write_text("import {createServer} from "+json.dumps((root/"node_modules/vite/dist/node/index.js").as_uri())+";const s=await createServer("+json.dumps(opts)+");await s.listen();",encoding="utf8")
    with (out/"vite.log").open("wb") as log:
        process=subprocess.Popen([shutil.which("node"),str(vite)],cwd=root,stdout=log,stderr=log,stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            for _ in range(100):
                if process.poll() is not None: raise RuntimeError("private Vite exited")
                try:
                    with urlopen(f"http://127.0.0.1:{port}",timeout=.4): break
                except OSError: await asyncio.sleep(.2)
            async with async_playwright() as pw:
                edge=await pw.chromium.launch(channel="chrome",headless=True)
                try:
                    page=await edge.new_page(viewport={"width":1440,"height":900})
                    async def bridge_route(route):
                        response=await route.fetch()
                        await route.fulfill(response=response,body=(await response.text())+"\n"+mock)
                    await page.route("**/src/core/services/bridge.service.ts*",bridge_route)
                    await page.goto(f"http://127.0.0.1:{port}", wait_until="domcontentloaded")
                    await page.evaluate("([id,doc])=>localStorage.setItem('filelane:project-doc:v1:'+id,doc)",[record["project"]["id"],actual_doc])
                    try: await exercise(page,out,record)
                    except Exception:
                        await screenshot(page,out/"failure-web.png")
                        (out/"failure-web-ui.txt").write_text(await page.locator("body").inner_text(),encoding="utf8")
                        raise
                finally: await edge.close()
            assert before==focus.fingerprints(tree), "fixture file bytes changed"
            print("PASS: real Chromium browser UI with synthetic read-only host responses; not native IPC",flush=True)
        finally:
            process.terminate()
            try: process.wait(timeout=8)
            except subprocess.TimeoutExpired: process.kill()



if __name__ == "__main__":
    host.fixture, host.fingerprints, host.exercise = fixture, focus.fingerprints, exercise
    host.PASS_MESSAGE = "PASS: Browser markup native acceptance and fixture content fingerprints"
    if "--browser-only" in sys.argv:
        asyncio.run(browser_only())
    else:
        asyncio.run(host.main())
