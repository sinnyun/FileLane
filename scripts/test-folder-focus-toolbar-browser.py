"""Regression: actual Chromium node top toolbar -> reused floating BrowserWorkspace.

Run from FileLane with populated node_modules, Python Playwright, Pillow:
    python -B scripts/test-folder-focus-toolbar-browser.py

Uses a fresh headless profile/private localhost Vite and the repository's
synthetic read-only browser bridge. No native windows, real projects, real
file operation or user settings are touched. Evidence lives in a unique TEMP.
"""
import asyncio
import importlib.util
import json
from pathlib import Path
import re
import sys

from playwright.async_api import expect
sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("folder_focus_toolbar_host", HERE / "test-browser-markup-isolated.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
base_fixture = host.fixture


def fixture(out):
    rec, tree = base_fixture(out)
    project = Path(rec["project"]["rootPath"])
    inside = project / "内部资料"
    inside.mkdir()
    child = inside / "内部子目录"
    child.mkdir()
    (inside / "内部甲.txt").write_text("internal A", encoding="utf8")
    (inside / "内部乙.txt").write_text("internal B", encoding="utf8")
    (child / "内部子级.txt").write_text("internal child", encoding="utf8")
    rec["internal"] = inside
    rec["internalChild"] = child
    document_path = Path(rec["project"]["workspaceFilePath"])
    model = json.loads(document_path.read_text(encoding="utf8"))
    external = next(row for row in model["items"] if row["id"] == "external-focus")
    # Keep the external as a real container partition; internal is a free folder.
    internal = {
        **external, "id": "internal-focus", "title": "内部资料", "sourcePath": str(inside),
        "position": dict(x=690, y=0), "size": dict(width=470,height=360),
        "metadata": dict(lazyDirectory=True,viewMode="grid",sizePolicy="manual",collapsed=True,folderGridTileSize=90),
    }
    group = next(row for row in model["items"] if row["id"] == "virtual-group")
    group["position"] = dict(x=690,y=400)
    group_note = next(row for row in model["items"] if row["id"] == "group-note")
    group_note["position"] = dict(x=715,y=450)
    image = next(row for row in model["items"] if row["id"] == "preview-image")
    image["position"] = dict(x=1050,y=400)
    model["items"].append(internal)
    document_path.write_text(json.dumps(model, ensure_ascii=False),encoding="utf8")
    return rec, tree


async def click_hit(target):
    await expect(target).to_be_visible(timeout=16000)
    hit = await target.evaluate("""e=>{const r=e.getBoundingClientRect(), cx=r.x+r.width/2,cy=r.y+r.height/2;
      const t=document.elementFromPoint(cx,cy);const s=getComputedStyle(e);
      const samples=[.2,.5,.8].flatMap(x=>[.2,.5,.8].map(y=>{
        const target=document.elementFromPoint(r.x+r.width*x,r.y+r.height*y);
        return {at:[x,y],clear:e.contains(target),top:target?.outerHTML.slice(0,160)};
      }));
      return {target:e.contains(t), rect:[r.x,r.y,r.width,r.height],over:t?.outerHTML.slice(0,200),pointer:s.pointerEvents,samples}}""")
    assert hit["target"] and all(sample["clear"] for sample in hit["samples"]), hit
    await target.click()
    return hit["rect"]


async def exercise(page,out,rec):
    results=[]
    def ok(check, **evidence):
        result={"check":check, **evidence}
        results.append(result)
        (out/"folder-focus-toolbar-results.json").write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding="utf8")
        print("PASS",check,json.dumps(evidence,ensure_ascii=True),flush=True)

    project=rec["project"]
    await page.evaluate("""([p,s])=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([p]));
      localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(s))}""",[project,host.state(rec)])
    await page.reload(wait_until="domcontentloaded")
    nav=page.get_by_label("工作空间")
    await nav.get_by_role("button",name="项目",exact=True).click()
    await page.locator(".fl-project-home").get_by_text(project["name"],exact=True).first.click()
    canvas=page.get_by_test_id("rf-workspace")
    await expect(canvas).to_be_visible(timeout=20000)
    transform = canvas.locator(".react-flow__viewport")
    toolbar = canvas.locator(".fl-rf-node-toolbar")
    overlay = page.get_by_test_id("focused-folder-overlay")
    node=lambda ident: canvas.locator(f'.react-flow__node[data-id="{ident}"]')
    inside=node("internal-focus")
    external=node("external-focus")
    group=node("virtual-group")
    await expect(inside).to_be_visible(timeout=20000)
    await expect(external).to_be_visible(timeout=20000)
    await page.wait_for_timeout(4400)
    async def camera():
        return await transform.evaluate("(e)=>getComputedStyle(e).transform")
    async def node_positions():
        return await canvas.locator(".react-flow__node[data-id]").evaluate_all("(xs)=>xs.map(e=>[e.dataset.id,e.style.transform,e.style.width,e.style.height]).sort()")
    initial_camera=await camera()
    initial_nodes=await node_positions()
    await expect(canvas.get_by_test_id("focus-folder-toolbar")).to_have_count(0)

    # Normal folder selected by the actual header, not by test-state injection.
    async def select(current,title):
        await current.locator(".fl-rf-folder-header .fl-rf-folder-title").first.click()
        await expect(current.locator(".fl-rf-node--selected")).to_be_visible()
        # Scope to actual XYFlow floating toolbar, never hidden header/menu.
        b=toolbar.get_by_test_id("focus-folder-toolbar")
        await expect(b).to_be_visible(timeout=10000)
        await expect(b).to_have_attribute("aria-label","聚焦 "+title)
        await expect(b).to_be_enabled()
        assert await b.locator("svg").count()==1
        await expect(toolbar.get_by_test_id("open-folder-in-browser")).to_be_visible()
        await expect(toolbar.get_by_label("显示方式")).to_be_visible()
        for label in ("创建分支 "+title,"创建副本 "+title,"锁定 "+title,"删除 "+title):
            await expect(toolbar.get_by_role("button",name=label,exact=True)).to_be_visible()
        return b

    async def focus(b, ident, path, marker):
        hit=await click_hit(b)
        await expect(overlay).to_be_visible(timeout=16000)
        await expect(overlay).to_have_attribute("data-folder-id",ident)
        await expect(overlay).to_have_attribute("data-folder-path",path)
        await expect(overlay).to_have_attribute("data-floating-panel-id","focused-folder-browser")
        inner=overlay.get_by_test_id("focused-folder-browser")
        await expect(inner).to_be_visible()
        pane=inner.locator(".fl-bw-pane").first
        await expect(pane.locator(".fl-fb-scroll")).to_be_visible()
        await expect(host.item(pane,marker)).to_be_visible(timeout=16000)
        await expect(pane.locator('summary[aria-label^="排序，"]')).to_be_visible()
        await expect(pane.locator('summary[aria-label^="分组，"]')).to_be_visible()
        await expect(pane.locator('summary[aria-label^="视图模式"]')).to_be_visible()
        return pane,hit

    b=await select(inside,"内部资料")
    await page.screenshot(path=out/"01-internal-selected-top-toolbar.png")
    pane,hit=await focus(b,"internal-focus",rec["internal"],"内部甲.txt")
    await page.screenshot(path=out/"02-internal-focus-full-browser.png")
    ok("internal folder: selected node toolbar contains real visible focus icon/action; opens shared browser with correct path and actual controls",buttonRect=hit,path=rec["internal"])
    search=pane.locator('input[placeholder="搜索文件、文件夹…"]')
    await expect(search).to_be_visible()
    await search.fill("内部乙")
    await expect(host.item(pane,"内部乙.txt")).to_be_visible()
    await expect(host.item(pane,"内部甲.txt")).to_have_count(0)
    await search.fill("")
    await expect(host.item(pane,"内部甲.txt")).to_be_visible()
    # Real view-mode menu, not the canvas folder view selector.
    view=pane.locator('summary[aria-label^="视图模式"]')
    await view.click()
    await pane.get_by_role("group",name="视图模式").get_by_role("button",name="详情",exact=True).click()
    await expect(pane.locator('.fl-fb-row[data-marquee-key$="内部甲.txt"]')).to_be_visible()
    await page.screenshot(path=out/"03-internal-real-details.png")
    await pane.locator('.fl-fb-row[data-marquee-key$="内部子目录"]').dblclick()
    await expect(overlay).to_have_attribute("data-folder-path",rec["internalChild"])
    await expect(host.item(pane,"内部子级.txt")).to_be_visible()
    ok("focused browser uses real search, view mode, file rows, and subdirectory navigation",path=rec["internalChild"])
    await overlay.get_by_role("button",name="关闭聚焦文件浏览器",exact=True).click()
    await expect(overlay).to_have_count(0)
    assert await camera()==initial_camera
    assert await node_positions()==initial_nodes
    await expect(inside).to_be_visible()
    ok("close returns to unchanged selected canvas and original geometry")

    # Focus is a read-only browse action and must remain available while a node is locked.
    b=await select(inside,"内部资料")
    canvas_mode=toolbar.get_by_label("显示方式")
    await canvas_mode.select_option("list")
    await expect(inside.locator(".fl-rf-folder-list-row").first).to_be_visible()
    await canvas_mode.select_option("grid")
    await expect(canvas_mode).to_have_value("grid")
    await expect(inside.locator(".fl-rf-folder-grid").first).to_be_visible()
    await toolbar.get_by_role("button",name="锁定 内部资料",exact=True).click()
    await expect(toolbar.get_by_role("button",name="解锁 内部资料",exact=True)).to_be_visible()
    await expect(toolbar.get_by_test_id("focus-folder-toolbar")).to_be_enabled()
    await focus(toolbar.get_by_test_id("focus-folder-toolbar"),"internal-focus",rec["internal"],"内部甲.txt")
    await overlay.get_by_role("button",name="关闭聚焦文件浏览器",exact=True).click()
    await expect(overlay).to_have_count(0)
    await toolbar.get_by_role("button",name="解锁 内部资料",exact=True).click()
    await expect(toolbar.get_by_role("button",name="锁定 内部资料",exact=True)).to_be_visible()
    ok("canvas grid/list mode and node lock/unlock preserved; locked physical folder can still focus read-only")

    b=await select(external,"外联聚焦")
    await page.screenshot(path=out/"04-external-selected-top-toolbar.png")
    pane,hit=await focus(b,"external-focus",rec["linked"],"聚焦-02.txt")
    await page.screenshot(path=out/"05-external-focus-full-browser.png")
    ok("external workbench partition: same top action opens its external directory, not project root",buttonRect=hit,path=rec["linked"])

    # First shrink the panel so there is space for physical titlebar drag.
    await pane.evaluate("e=>e.dataset.testMountToken='same-browser'")
    before=await host.geometry(overlay)
    corner=overlay.locator('[data-floating-panel-resize="se"]')
    r=await corner.bounding_box()
    assert r
    x,y=r["x"]+r["width"]/2,r["y"]+r["height"]/2
    await page.mouse.move(x,y); await page.mouse.down()
    await page.mouse.move(x-135,y-125,steps=12); await page.mouse.up()
    await page.wait_for_timeout(200)
    shrunk=await host.geometry(overlay)
    assert shrunk["w"]<before["w"]-70 and shrunk["h"]<before["h"]-70,(before,shrunk)
    header=overlay.locator("[data-floating-panel-drag]")
    r=await header.bounding_box()
    assert r
    x,y=r["x"]+r["width"]*.34,r["y"]+r["height"]*.55
    await page.mouse.move(x,y); await page.mouse.down()
    await page.mouse.move(x+75,y+65,steps=12); await page.mouse.up()
    await page.wait_for_timeout(200)
    moved=await host.geometry(overlay)
    assert abs(moved["x"]-shrunk["x"])>30 and abs(moved["y"]-shrunk["y"])>30,(shrunk,moved)
    assert moved["w"]==shrunk["w"] and moved["h"]==shrunk["h"],(moved,shrunk)
    await expect(pane).to_have_attribute("data-test-mount-token","same-browser")
    await expect(host.item(pane,"聚焦-02.txt")).to_be_visible()
    await page.screenshot(path=out/"06-external-floating-panel-moved-resized.png")
    await page.keyboard.press("Escape")
    await expect(overlay).to_have_count(0)
    assert await camera()==initial_camera
    assert await node_positions()==initial_nodes
    ok("shared floating panel: physical resize and titlebar drag preserve mounted browser; Escape closes; canvas unchanged",before=before,shrunk=shrunk,moved=moved)

    # Former menu entry must still be available for container partitions.
    await external.locator('[data-workbench-actions="external-focus"]').click()
    old_menu=page.locator('[data-workbench-menu="external-focus"]')
    await expect(old_menu.get_by_role("button",name="聚焦",exact=True)).to_be_visible()
    await old_menu.get_by_role("button",name="聚焦",exact=True).click()
    await expect(overlay).to_have_attribute("data-folder-id","external-focus")
    await overlay.get_by_role("button",name="关闭聚焦文件浏览器",exact=True).click()
    await expect(overlay).to_have_count(0)
    ok("existing workbench ellipsis focus route preserved")

    # Reverse link remains separate from focus. It opens MAIN browser new tab.
    b=await select(external,"外联聚焦")
    await toolbar.get_by_test_id("open-folder-in-browser").click()
    main=page.get_by_test_id("browser-workspace")
    await expect(main).to_be_visible()
    await expect(main).to_have_attribute("data-browser-path",rec["linked"])
    await expect(host.item(main,"聚焦-02.txt")).to_be_visible(timeout=10000)
    await expect(overlay).to_have_count(0)
    ok("other toolbar action reverse-link still opens real main browser workspace")

    await nav.get_by_role("button",name="项目",exact=True).click()
    await expect(canvas).to_be_visible()
    # Non-folder selected with actual pointer has no new physical-folder action.
    await group.locator(".fl-rf-folder-header .fl-rf-folder-title").first.click()
    await expect(group.locator(".fl-rf-node--selected")).to_be_visible()
    await expect(toolbar.get_by_test_id("focus-folder-toolbar")).to_have_count(0)
    ok("virtual group does not advertise physical folder browser action")

    # Collapsed-container layer must remain functional when not obstructing
    # the selected folder toolbar; the synthetic hidden note is safe to expand.
    await expect(node("group-note")).to_have_count(0)
    collapsed_layer=page.get_by_test_id("folder-container-overlay")
    await expect(collapsed_layer).to_be_visible()
    await collapsed_layer.get_by_role("button",name=re.compile("普通虚拟组")).click()
    await expect(node("group-note")).to_be_visible()
    await expect(collapsed_layer).to_have_count(0)
    ok("separate collapsed-container overlay retains actual group expand action")


if __name__=="__main__":
    host.fixture,host.exercise=fixture,exercise
    asyncio.run(host.browser_only())
