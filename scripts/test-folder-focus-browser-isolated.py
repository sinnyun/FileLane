"""Native folder focus browser and reverse canvas→browser linkage acceptance."""
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import tempfile
import time

from PIL import Image
from playwright.async_api import expect
from filelane_system_quicklook_acceptance import preview_action, quicklook_windows, builtin_target

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent
mq_spec=importlib.util.spec_from_file_location("native_marquee_helpers",HERE/"test-file-marquee-isolated.py")
mq=importlib.util.module_from_spec(mq_spec);mq_spec.loader.exec_module(mq)
RUN=None
FOCUS_TESTID="focused-folder-overlay"


def fixture(out):
    global RUN
    RUN=out.resolve()
    sources=RUN/"focus-fixtures"
    root=sources/"合成焦点项目"
    normal=root/"普通浏览保留"
    parent=sources/"外联父目录"
    linked=parent/"外联起点"
    child=linked/"内部子目录"
    for p in (normal,child):p.mkdir(parents=True)
    (normal/"原浏览标记.txt").write_text("ordinary browser stays",encoding="utf8")
    (parent/"父级标记.txt").write_text("external parent",encoding="utf8")
    (child/"子级标记.txt").write_text("external child",encoding="utf8")
    for n in range(1,7):
        (linked/f"聚焦-{n:02}.txt").write_text(f"focus file {n}",encoding="utf8")
    Image.new("RGB",(120,80),(20,130,245)).save(linked/"聚焦图片.png")
    (root/".filelane").mkdir()
    folder=dict(id="external-focus",kind="folder",title="外联聚焦",sourcePath=str(linked),
        archiveSource=None,mimeType=None,position=dict(x=0,y=0),size=dict(width=630,height=500),
        rotation=0,zIndex=1,parentGroupId=None,displayUrl=None,loadedLod="lod0",
        metadata=dict(isRef=True,lazyDirectory=True,viewMode="grid",sizePolicy="manual",
                      collapsed=True,folderGridTileSize=104,workingOpen=True,workingHeight=130))
    mark=linked/"聚焦-01.txt"
    folder["metadata"]["workingFiles"]=json.dumps([dict(id="manual-focus-mark",path=str(mark),name=mark.name,kind="file",
        size=mark.stat().st_size,mtimeMs=0,mimeType="text/plain")],ensure_ascii=False)
    group=dict(id="virtual-group",kind="group",title="普通虚拟组",sourcePath=None,
        archiveSource=None,mimeType=None,position=dict(x=710,y=10),size=dict(width=320,height=360),
        rotation=0,zIndex=1,parentGroupId=None,displayUrl=None,loadedLod="lod0",
        metadata=dict(viewMode="grid",sizePolicy="manual",collapsed=True))
    note=dict(id="group-note",kind="note",title="虚拟组成员",sourcePath=None,archiveSource=None,
        mimeType=None,position=dict(x=735,y=70),size=dict(width=170,height=95),rotation=0,zIndex=2,parentGroupId="virtual-group",
        displayUrl=None,loadedLod="lod0",metadata=dict(content="Old non-folder focus"))
    preview=dict(id="preview-image",kind="image",title="聚焦图片.png",sourcePath=str(linked/"聚焦图片.png"),
        archiveSource=None,mimeType="image/png",position=dict(x=715,y=420),size=dict(width=190,height=127),
        rotation=0,zIndex=1,parentGroupId=None,displayUrl=None,loadedLod="original",metadata=dict(sizePolicy="manual"))
    doc=dict(version=1,name="独立聚焦联动验收",rootPath=str(root),
        viewport=dict(x=70,y=95,zoom=.58,width=754,height=668,
                      bounds=dict(minX=-70/.58,minY=-95/.58,maxX=684/.58,maxY=573/.58)),
        items=[folder,group,note,preview],relations=[],savedAt="2026-01-01T00:00:00Z",
        extensions={"feature-folder-workbench":dict(version=1,width=630,height=500,
            root=dict(kind="folder",id="external-focus",path=str(linked),view=dict(viewMode="grid",thumbnailSize=104)),
            returns={},closed={})})
    path=root/".filelane/project.json";path.write_text(json.dumps(doc,ensure_ascii=False),encoding="utf8")
    project=dict(id="native-focus-linkage",name=doc["name"],rootPath=str(root),
                 workspaceFilePath=str(path),createdAt=doc["savedAt"],lastOpenedAt=doc["savedAt"])
    return dict(project=project,normal=normal,parent=parent,linked=linked,child=child),sources


def fingerprints(directory):
    return {str(p.relative_to(directory)):hashlib.sha256(p.read_bytes()).hexdigest()
        for p in directory.rglob("*") if p.is_file() and ".filelane" not in p.relative_to(directory).parts}


def doc(record):return mq.document(record["project"])


def snapshot(d):
    return {i["id"]:(i.get("sourcePath"),i["position"],i["size"],i.get("parentGroupId"))
            for i in d["items"]}


def target_item(d):return next(i for i in d["items"] if i["id"]=="external-focus")


async def stable_camera(page):
    last=None
    for _ in range(35):
        value=await mq.camera(page)
        await page.wait_for_timeout(160)
        if value==last:return value
        last=value
    raise AssertionError("Canvas transform not stable")


async def click_workspace(page,name):
    await page.get_by_label("工作空间").get_by_role("button",name=name,exact=True).click(timeout=30000)


async def open_project(page,record,seed=False):
    if seed:
        await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",record["project"])
        await page.reload(wait_until="domcontentloaded")
    await click_workspace(page,"项目")
    tab=page.locator(".fl-ws-tab-proj").filter(has_text=record["project"]["name"])
    if await tab.is_visible():await tab.click()
    else:await page.locator(".fl-project-home").get_by_text(record["project"]["name"],exact=True).first.click()
    await page.get_by_test_id("workbench-root").wait_for(timeout=30000)


async def quicklook(page,scope,record,out):
    item=scope.locator('.fl-fb-card[data-marquee-key$="聚焦图片.png"]')
    await item.click(button="right")
    menu=page.get_by_test_id("browser-context-menu")
    await expect(menu).to_be_visible(timeout=10000)
    await expect(menu.locator('[data-file-action="preview"]')).to_be_visible()
    await page.screenshot(path=out/"focus-04-real-context-menu.png")
    async def action():await menu.locator('[data-file-action="preview"]').click()
    result=await preview_action(page,record["linked"]/"聚焦图片.png",action,"focused-browser-context")
    print("FOCUS real system-preview route",result["status"],flush=True)


async def blank_canvas(page):
    rect=await page.locator(".react-flow").bounding_box()
    for fy in (.84,.16,.70):
        for fx in (.45,.25,.68):
            x,y=rect["x"]+rect["width"]*fx,rect["y"]+rect["height"]*fy
            if await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.matches('.react-flow__pane,.react-flow__viewport,.react-flow__renderer')",[x,y]):
                return x,y
    raise AssertionError("No native blank canvas point for Space pan")


async def preview_canvas_spaces(page,out,record):
    path=record["linked"]/"聚焦图片.png"
    node=page.locator('.react-flow__node[data-id="preview-image"]')
    await expect(node).to_be_visible()
    r=await node.bounding_box()
    click=None
    for fx,fy in ((.45,.5),(.3,.3),(.65,.65),(.5,.2),(.15,.5)):
        x,y=r["x"]+r["width"]*fx,r["y"]+r["height"]*fy
        target=await page.evaluate("""([x,y])=>{const e=document.elementFromPoint(x,y);
           return {id:e?.closest('.react-flow__node')?.dataset.id,control:!!e?.closest('button,input,select,textarea,a')}}""",[x,y])
        if target["id"]=="preview-image" and not target["control"]:
            click=(x,y);break
    assert click,"Cannot reach actual preview image node without a control overlay"
    await page.mouse.click(*click)
    await expect(node.locator(".fl-rf-node--selected")).to_be_visible(timeout=8000)
    async def space():await page.keyboard.press("Space")
    await preview_action(page,path,space,"selected-file-node-space")
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    tile=folder.locator('[data-grid-key]').filter(has=page.locator('.fl-middle-ellipsis[aria-label="聚焦图片.png"]')).first
    await expect(tile).to_be_visible(timeout=15000)
    await tile.locator(".fl-rf-folder-tile-thumb").first.click()
    await expect(tile).to_have_attribute("aria-selected","true")
    await preview_action(page,path,space,"folder-file-space")
    # No selected file: hold Space and move the actual blank canvas.
    xy=await blank_canvas(page)
    await page.mouse.click(*xy)
    cam=await stable_camera(page)
    assert not quicklook_windows() and not await builtin_target(page)
    await page.keyboard.down("Space")
    await page.mouse.move(*xy)
    await page.mouse.down()
    try:await page.mouse.move(xy[0]+48,xy[1]+28,steps=12)
    finally:
        await page.mouse.up()
        await page.keyboard.up("Space")
    assert await stable_camera(page)!=cam
    assert not quicklook_windows() and not await builtin_target(page)
    print("NATIVE no-selection Space canvas pan still works",flush=True)


async def exercise(page,out,record):
    await click_workspace(page,"浏览")
    normal=page.get_by_test_id("browser-workspace")
    await normal.get_by_role("button",name="单栏",exact=True).click()
    n=normal.locator(".fl-bw-pane").first
    await mq.navigate(page,n,record["normal"],"原浏览标记.txt")
    normal_tabs=set(await n.get_by_role("tab").all_text_contents())
    await open_project(page,record,True)
    cam=await stable_camera(page)
    await page.wait_for_timeout(700)
    canvas_before=doc(record)
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    await expect(folder.locator(".fl-working")).to_be_visible()
    mark=target_item(canvas_before)["metadata"]["workingFiles"]
    await folder.locator('[data-workbench-actions="external-focus"]').click()
    await page.locator('[data-workbench-menu="external-focus"]').get_by_role("button",name="聚焦",exact=True).click()
    overlay=page.get_by_test_id(FOCUS_TESTID)
    await expect(overlay).to_be_visible(timeout=20000)
    await expect(overlay.get_by_test_id("focused-folder-browser")).to_be_visible()
    assert Path(await overlay.get_attribute('data-folder-path')).resolve()==record['linked'].resolve()
    pane=overlay.locator(".fl-bw-pane").first
    await expect(pane).to_be_visible()
    await expect(mq.full_marker(pane,"聚焦-01.txt")).to_be_visible(timeout=15000)
    await expect(pane.get_by_role("button",name="网格",exact=True)).to_be_visible()
    await expect(pane.get_by_role("button",name="详情",exact=True)).to_be_visible()
    view=pane.locator(".fl-fb-scroll")
    await pane.get_by_role("button",name="网格",exact=True).click()
    sel=".fl-fb-card[data-marquee-key]"
    file=view.locator(f'[data-marquee-key$="聚焦-02.txt"]')
    assert Path(await file.get_attribute("data-marquee-key")).resolve()==(record["linked"]/"聚焦-02.txt").resolve()
    await overlay.screenshot(path=out/"focus-01-real-browser-pane.png")
    plan=await mq.plan_drag(view,sel,2)
    await mq.gesture(page,plan,screenshot=out/"focus-02-marquee.png",capture=overlay)
    await mq.wait_selected(view,sel,"browser",plan["keys"])
    await page.wait_for_timeout(600)
    blank=await mq.blank_point(view,sel)
    await page.mouse.dblclick(*blank,delay=90)
    await expect(mq.full_marker(pane,"父级标记.txt")).to_be_visible(timeout=15000)
    assert Path(await overlay.get_attribute('data-folder-path')).resolve()==record['parent'].resolve()
    await pane.locator('.fl-fb-card[data-marquee-key$="外联起点"]').dblclick()
    await expect(mq.full_marker(pane,"聚焦-02.txt")).to_be_visible(timeout=15000)
    await pane.get_by_role("button",name="详情",exact=True).click()
    await expect(pane.locator('.fl-fb-row[data-marquee-key$="聚焦-02.txt"]')).to_be_visible()
    await overlay.screenshot(path=out/"focus-03-up-and-details.png")
    await pane.get_by_role("button",name="网格",exact=True).click()
    await quicklook(page,pane,record,out)
    await overlay.get_by_role("button",name="关闭聚焦文件浏览器",exact=True).click()
    await expect(overlay).to_have_count(0)
    await expect(folder).to_be_visible()
    assert snapshot(doc(record))==snapshot(canvas_before),(snapshot(canvas_before),snapshot(doc(record)))
    assert target_item(doc(record))["metadata"]["workingFiles"]==mark,"manual focus changed"
    assert await stable_camera(page)==cam,"canvas camera changed"
    await page.screenshot(path=out/"focus-06-return-unchanged.png")

    # Focus navigation was private; confirm the normal browser remains as before.
    await click_workspace(page,"浏览")
    ordinary=page.get_by_test_id("browser-workspace").locator(".fl-bw-pane").first
    await expect(mq.full_marker(ordinary,"原浏览标记.txt")).to_be_visible(timeout=15000)
    assert set(await ordinary.get_by_role("tab").all_text_contents())==normal_tabs
    await open_project(page,record)
    assert await stable_camera(page)==cam,"canvas camera changed"
    # Reverse linkage is different: this opens the MAIN browser in a new tab
    # without mutating the source folder or the old tab.
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    await folder.locator(".fl-rf-folder-header .fl-rf-folder-title").first.click()
    await page.get_by_test_id("open-folder-in-browser").click(timeout=15000)
    ordinary=page.get_by_test_id("browser-workspace").locator(".fl-bw-pane").first
    await expect(mq.full_marker(ordinary,"聚焦-02.txt")).to_be_visible(timeout=15000)
    assert Path(await ordinary.locator('[data-marquee-key$="聚焦-02.txt"]').get_attribute("data-marquee-key")).resolve()==(record["linked"]/"聚焦-02.txt").resolve()
    tabs=ordinary.get_by_role("tab")
    assert await tabs.count()>=len(normal_tabs)+1
    await ordinary.locator('.fl-bw-pane-tabs').screenshot(path=out/"focus-07-reverse-real-new-tab.png")
    # Browser selection Space uses the same system entry; typing a space in
    # its actual search input must remain text editing, not a second preview.
    await ordinary.get_by_role("button",name="网格",exact=True).click()
    image=ordinary.locator('.fl-fb-card[data-marquee-key$="聚焦图片.png"]')
    await image.click()
    async def space():await page.keyboard.press("Space")
    await preview_action(page,record["linked"]/"聚焦图片.png",space,"normal-browser-space")
    search=ordinary.locator("input.fl-fb-search")
    if await search.is_visible():
        await search.fill("聚焦")
        await search.focus();await page.keyboard.press("Space")
        assert " " in (await search.input_value())
        assert not quicklook_windows() and not await builtin_target(page)
        await search.fill("")

    await tabs.filter(has_text="普通浏览保留").click()
    await expect(mq.full_marker(ordinary,"原浏览标记.txt")).to_be_visible(timeout=15000)
    await open_project(page,record)
    assert snapshot(doc(record))==snapshot(canvas_before),(snapshot(canvas_before),snapshot(doc(record)))
    assert await stable_camera(page)==cam,"canvas camera changed"
    # Use the original canvas focus route for a virtual group with no filesystem path.
    group=page.locator('.react-flow__node[data-id="virtual-group"]')
    await group.get_by_role("button",name="聚焦",exact=True).focus()
    await page.keyboard.press("Enter")
    await expect(page.locator(".fl-rf-focus-banner")).to_be_visible(timeout=15000)
    await expect(overlay).to_have_count(0)
    await page.locator(".fl-rf-focus-banner").get_by_role("button",name="退出聚焦 (Esc)",exact=True).click()
    await expect(page.locator(".fl-rf-focus-banner")).to_have_count(0)
    await preview_canvas_spaces(page,out,record)
    print("NATIVE folder focus: real central BrowserPane with overlay path, marquee/up/modes/context/QuickLook, close retains viewport/items/manual focus; main browser original tab intact; reverse new real tab; virtual group old focus preserved",flush=True)


async def space_only(page,out,record):
    """Only the remaining reverse tab switch and real Space preview routes."""
    await click_workspace(page,"浏览")
    normal=page.get_by_test_id("browser-workspace")
    await normal.get_by_role("button",name="单栏",exact=True).click()
    pane=normal.locator(".fl-bw-pane").first
    await mq.navigate(page,pane,record["normal"],"原浏览标记.txt")
    count=await pane.get_by_role("tab").count()
    await open_project(page,record,True)
    cam=await stable_camera(page)
    await page.wait_for_timeout(700)
    before=doc(record)
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    # Capture the same already-verified real overlay and return state without
    # repeating navigation or external context-menu preview.
    await folder.locator('[data-workbench-actions="external-focus"]').click()
    await page.locator('[data-workbench-menu="external-focus"]').get_by_role("button",name="聚焦",exact=True).click()
    overlay=page.get_by_test_id(FOCUS_TESTID)
    await expect(overlay).to_be_visible(timeout=15000)
    await expect(mq.full_marker(overlay,"聚焦-02.txt")).to_be_visible(timeout=15000)
    await overlay.screenshot(path=out/"focus-01-real-browser-pane.png")
    await overlay.get_by_role("button",name="关闭聚焦文件浏览器",exact=True).click()
    await expect(overlay).to_have_count(0)
    assert await stable_camera(page)==cam
    await page.screenshot(path=out/"focus-06-return-unchanged.png")

    await folder.locator(".fl-rf-folder-header .fl-rf-folder-title").first.click()
    await page.get_by_test_id("open-folder-in-browser").click(timeout=15000)
    ordinary=page.get_by_test_id("browser-workspace").locator(".fl-bw-pane").first
    await expect(mq.full_marker(ordinary,"聚焦-02.txt")).to_be_visible(timeout=15000)
    tabs=ordinary.get_by_role("tab")
    assert await tabs.count()==count+1
    await ordinary.locator(".fl-bw-pane-tabs").screenshot(path=out/"focus-07-reverse-real-new-tab.png")
    await ordinary.get_by_role("button",name="网格",exact=True).click()
    image=ordinary.locator('.fl-fb-card[data-marquee-key$="聚焦图片.png"]')
    await image.click(timeout=15000)
    async def space():await page.keyboard.press("Space")
    await preview_action(page,record["linked"]/"聚焦图片.png",space,"normal-browser-space")
    search=ordinary.locator("input.fl-fb-search")
    if await search.is_visible():
        await search.fill("聚焦")
        await search.focus();await page.keyboard.press("Space")
        assert " " in (await search.input_value())
        assert not quicklook_windows() and not await builtin_target(page)
        await search.fill("")
    await tabs.filter(has_text="普通浏览保留").click()
    await expect(mq.full_marker(ordinary,"原浏览标记.txt")).to_be_visible(timeout=15000)
    await open_project(page,record)
    assert snapshot(doc(record))==snapshot(before)
    assert await stable_camera(page)==cam,"camera changed on reverse"
    print("NATIVE reverse original tab preserved and original canvas camera/items restored",flush=True)
    group=page.locator('.react-flow__node[data-id="virtual-group"]')
    await group.get_by_role("button",name="聚焦",exact=True).focus()
    await page.keyboard.press("Enter")
    await expect(page.locator(".fl-rf-focus-banner")).to_be_visible(timeout=15000)
    await expect(page.get_by_test_id(FOCUS_TESTID)).to_have_count(0)
    await page.locator(".fl-rf-focus-banner").get_by_role("button",name="退出聚焦 (Esc)",exact=True).click()
    await expect(page.locator(".fl-rf-focus-banner")).to_have_count(0)
    print("NATIVE real old non-folder canvas focus preserved",flush=True)
    await preview_canvas_spaces(page,out,record)


async def canvas_space_only(page,out,record):
    await open_project(page,record,True)
    await preview_canvas_spaces(page,out,record)

def save_evidence(run):
    dest=HERE.parent/"docs"/"folder-focus-browser-evidence";dest.mkdir(exist_ok=True)
    for path in run.glob("focus-*.png"):shutil.copy2(path,dest/path.name)


def main():
    spec=importlib.util.spec_from_file_location("isolated_launcher",HERE/"test-folder-focus-isolated.py")
    launch=importlib.util.module_from_spec(spec);spec.loader.exec_module(launch)
    launch.fixture=fixture;launch.fingerprints=fingerprints;launch.exercise=canvas_space_only if "--canvas-space-only" in sys.argv[1:] else space_only if "--space-only" in sys.argv[1:] else exercise
    launch.PASS_MESSAGE="PASS native folder focus/reverse linkage and unchanged synthetic source files"
    asyncio.run(launch.main())
    if RUN:
        save_evidence(RUN)
        if RUN.parent!=Path(tempfile.gettempdir()).resolve() or not RUN.name.startswith("filelane-focus-acceptance-"):
            raise RuntimeError("Refusing cleanup outside unique fixture")
        for _ in range(30):
            try:shutil.rmtree(RUN);break
            except PermissionError:time.sleep(.5)
        else:print("Private focus fixture retained:",RUN,flush=True)


if __name__=="__main__":main()
