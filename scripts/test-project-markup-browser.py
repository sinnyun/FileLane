"""Isolated browser acceptance of the marked-up project canvas. Reuses the browser fixture host.
Windows IPC is simulated; this does not claim native desktop validation."""
import asyncio
import importlib.util
import json
from pathlib import Path
import sys

from playwright.async_api import expect
sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("project_markup_host", HERE / "test-browser-markup-isolated.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
base_fixture = host.fixture


def fixture(out):
    rec, tree = base_fixture(out)
    p = Path(rec["project"]["workspaceFilePath"])
    document = json.loads(p.read_text(encoding="utf8"))
    document["relations"] = [dict(id="markup-existing-edge", sourceId="external-focus", targetId="preview-image",
                                 kind="reference", label="合成关联",sourceHandle="out",targetHandle="in")]
    p.write_text(json.dumps(document, ensure_ascii=False), encoding="utf8")
    return rec, tree


async def exercise(page, out, record):
    checks = []
    def ok(name, **details):
        row = {"check": name, **details}
        checks.append(row)
        print("PROJECT MARKUP", json.dumps(row,ensure_ascii=False),flush=True)
        (out/"project-markup-checks.json").write_text(json.dumps(checks,ensure_ascii=False,indent=2),encoding="utf8")
    project=record["project"]
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",project)
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_label("工作空间").get_by_role("button",name="项目",exact=True).click()
    await page.locator(".fl-project-home").get_by_text(project["name"],exact=True).first.click()
    canvas=page.get_by_test_id("rf-workspace")
    await expect(canvas).to_be_visible(timeout=25000)
    pane=canvas.locator(".react-flow__node[data-id='external-focus']")
    await expect(pane).to_be_visible(timeout=25000)
    bar=page.get_by_test_id("project-document-bar")
    status=bar.get_by_test_id("project-status-bar")
    tab=bar.get_by_role("tab",name=project["name"],exact=True)
    await expect(tab).to_have_attribute("aria-selected","true")
    await expect(bar.get_by_role("tab",name="项目主页")).to_be_visible()
    await expect(status.locator(".fl-addr-path-display")).to_have_attribute("title",project["rootPath"])
    await expect(status.get_by_role("button",name="浏览",exact=True)).to_be_visible()
    await status.get_by_role("button",name="保存",exact=True).click()
    await expect(status.locator(".fl-save-pill")).to_have_text("已保存至项目",timeout=10000)
    saved=await page.evaluate("(id)=>JSON.parse(localStorage.getItem('filelane:project-doc:v1:'+id))",project["id"])
    assert [r["id"] for r in saved["relations"]]==["markup-existing-edge"],saved.get("relations")
    ok("central project tab/status, complete root path and working save",path=project["rootPath"])
    tools=page.get_by_test_id("project-canvas-command-host").get_by_role("group",name="画布工具")
    await expect(tools).to_be_visible()
    for label in ("搜节点","路径修复","关联线","选中高亮"):
        await expect(tools.get_by_role("button",name=label,exact=True)).to_be_visible()
        await expect(page.get_by_role("button",name=label,exact=True)).to_have_count(1)
    await expect(tools.locator("summary").filter(has_text="镜头书签")).to_be_visible()
    ok("central top canvas commands without duplicates")
    source=pane.locator(".fl-rf-folder-header .fl-workbench-source")
    await expect(source).to_have_attribute("title",record["linked"])
    assert await source.evaluate("(e)=>!e.closest('details')")
    trigger=pane.locator(".fl-rf-folder-header-actions .fl-folder-display summary")
    await expect(trigger).to_be_visible(timeout=10000)
    header=pane.locator(".fl-rf-folder-header")
    geom=await host.geometry(header)
    focus_region=pane.locator("[data-working-folder][data-open=true]")
    main_grid=pane.locator("[data-folder-pane-main]")
    before_content=[await host.geometry(region) for region in (focus_region,main_grid)]
    # Click the actual summary using Playwright user-level input. Floating overlay must not resize node header.
    await trigger.click()
    popup=trigger.locator("..").locator(".fl-folder-display-meta")
    await expect(popup).to_be_visible()
    assert await trigger.evaluate("(e)=>e.closest('details').open")
    for label in ("分组","排序","版本显示"):
        await expect(popup.get_by_label(label,exact=True)).to_be_visible()
    await expect(popup.locator("input[type='range']")).to_be_visible()
    assert await host.geometry(header)==geom,(geom, await host.geometry(header))
    assert [await host.geometry(region) for region in (focus_region,main_grid)]==before_content
    assert await popup.evaluate("(e)=>{let r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1}")
    # The real sort-direction button should change without closing or reflowing the menu.
    direction=popup.locator("[data-folder-sort-dir]")
    previous=await direction.get_attribute("aria-label")
    await direction.click()
    assert (await direction.get_attribute("aria-label"))!=previous
    assert await trigger.evaluate("(e)=>e.closest('details').open")
    assert [await host.geometry(region) for region in (focus_region,main_grid)]==before_content
    await direction.click()
    assert (await direction.get_attribute("aria-label"))==previous
    await host.screenshot(page,out/"project-markup-folder-popup.png")
    print("FOCUS PRIOR ESC", await page.evaluate("()=>document.activeElement.outerHTML.slice(0,350)"),flush=True)
    await page.keyboard.press("Escape")
    print("FOCUS AFTER ESC", await page.evaluate("()=>document.activeElement.outerHTML.slice(0,350)"),flush=True)
    assert not await trigger.evaluate("(e)=>e.closest('details').open")
    ok("folder path outside controls; actual popup opens, full tool controls are reachable, Escape closes; header unchanged",header=geom,focus=before_content[0],main=before_content[1])

    switch=tools.get_by_role("button",name="关联线",exact=True)
    if (await switch.get_attribute("aria-pressed"))=="false":
        await switch.click()
    await expect(canvas).to_have_attribute("data-relation-ports","on")
    edge=canvas.locator(".react-flow__edge").filter(has=page.locator("path"))
    await expect(edge.first).to_be_visible(timeout=6000)
    camera=canvas.locator(".react-flow__viewport")
    await page.wait_for_timeout(400)
    before=await camera.evaluate("(e)=>e.style.transform")
    nodes=lambda: canvas.locator(".react-flow__node").evaluate_all("(xs)=>xs.map(e=>[e.dataset.id,e.style.transform]).sort()")
    points=await nodes()
    handles=canvas.locator(".react-flow__handle, [data-wb-relation-port]")
    assert await handles.count()>0
    original=await handles.evaluate_all("(xs)=>xs.map(e=>{let r=e.getBoundingClientRect(),s=getComputedStyle(e);return [r.x,r.y,r.width,r.height,s.visibility,s.pointerEvents]})")
    await switch.click()
    await expect(canvas).to_have_attribute("data-relation-ports","off")
    await expect(edge).to_have_count(0)
    hidden=await handles.evaluate_all("(xs)=>xs.map(e=>{let r=e.getBoundingClientRect(),s=getComputedStyle(e);return [r.x,r.y,r.width,r.height,s.visibility,s.pointerEvents]})")
    assert len(hidden)==len(original) and all(row[4:]==["hidden","none"] for row in hidden),(original,hidden)
    assert [row[:4] for row in original]==[row[:4] for row in hidden]
    assert not await handles.evaluate_all("(xs)=>xs.some(e=>{let r=e.getBoundingClientRect();return r.width&&r.height&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e})")
    await host.screenshot(page,out/"project-markup-ports-off.png")
    await switch.click()
    await expect(canvas).to_have_attribute("data-relation-ports","on")
    await expect(edge.first).to_be_visible()
    restored=await handles.evaluate_all("(xs)=>xs.map(e=>{let r=e.getBoundingClientRect(),s=getComputedStyle(e);return [r.x,r.y,r.width,r.height,s.visibility,s.pointerEvents]})")
    assert original==restored,(original,restored)
    assert await camera.evaluate("(e)=>e.style.transform")==before
    assert await nodes()==points
    await status.get_by_role("button",name="保存",exact=True).click()
    await expect(status.locator(".fl-save-pill")).to_have_text("已保存至项目")
    after=await page.evaluate("(id)=>JSON.parse(localStorage.getItem('filelane:project-doc:v1:'+id))",project["id"])
    assert after["relations"]==saved["relations"]
    ok("existing edge and precise handle positions survive off/on; display/hit testing disabled while off; camera and nodes unchanged",handles=len(hidden),edges=len(after["relations"]))
    await host.screenshot(page,out/"project-markup-ports-on.png")
    # At 58% fixture zoom, verify the persistent ellipsis has an actual pointer hit.
    ellipsis=pane.locator('[data-workbench-actions="external-focus"]')
    await expect(ellipsis).to_be_visible()
    assert await ellipsis.evaluate("""e=>{let r=e.getBoundingClientRect(), hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),s=getComputedStyle(e);return e.contains(hit)&&s.pointerEvents!=='none'&&s.opacity!=='0'}""")
    await ellipsis.click()
    menu=page.locator('[data-workbench-menu="external-focus"]')
    await expect(menu.get_by_role("button",name="聚焦",exact=True)).to_be_visible()
    await page.keyboard.press("Escape")
    ok("58 percent zoom folder ellipsis remains visible, pointer-hit reachable and opens real partition action menu")

    await page.set_viewport_size({"width":960,"height":640})
    await expect(tab).to_be_visible()
    await expect(status.get_by_role("button",name="保存",exact=True)).to_be_visible()
    for name in ("保存","浏览"):
        control=status.get_by_role("button",name=name,exact=True)
        geometry=await host.geometry(control)
        container=await host.geometry(bar)
        assert geometry["right"]<=container["right"] and geometry["x"]>=container["x"],(name,geometry,container)
        assert await control.evaluate("""e=>{let r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"""),name
    await switch.scroll_into_view_if_needed()
    assert await switch.evaluate("""e=>{let r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}""")
    await switch.click()
    await expect(canvas).to_have_attribute("data-relation-ports","off")
    await switch.click()
    await expect(canvas).to_have_attribute("data-relation-ports","on")
    await page.wait_for_timeout(4200)
    await host.screenshot(page,out/"project-markup-narrow.png")
    ok("960x640 project page has reachable single-row toolbar controls and relation switch works")
    await page.set_viewport_size({"width":1440,"height":900})

    await status.get_by_role("button",name="浏览",exact=True).click()
    await expect(page.get_by_test_id("browser-workspace")).to_be_visible()
    await expect(page.get_by_test_id("browser-workspace")).to_have_attribute("data-browser-path",project["rootPath"])
    ok("status bar Browse action opens actual directory in browser workspace")


if __name__ == "__main__":
    host.fixture,host.exercise=fixture,exercise
    asyncio.run(host.browser_only())
