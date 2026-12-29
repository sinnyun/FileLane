"""Real isolated Windows acceptance for the FileLane folder workbench.
Run from repository root: python scripts/test-folder-workbench-isolated.py.
Uses the existing private launcher; no user project, settings, or active process.
"""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path

from playwright.async_api import expect

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("isolated_filelane", HERE / "test-folder-focus-isolated.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)

FIXTURE = {}
STAMP = "2026-01-01T00:00:00Z"
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c02"
    "0000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082"
)


def make_record(root, key, name, items):
    (root / ".filelane").mkdir(parents=True)
    document = dict(version=1, name=name, rootPath=str(root),
                    viewport=dict(x=0, y=0, zoom=1, width=1280, height=840,
                                  bounds=dict(minX=0, minY=0, maxX=1600, maxY=900)),
                    items=items, relations=([dict(id="fixture-relationship",sourceId="available-a",targetId="free-note",kind="reference",label="synthetic relation")] if key=="workbench-primary" else []), savedAt=STAMP)
    file = root / ".filelane/project.json"
    file.write_text(json.dumps(document), encoding="utf-8")
    return dict(id=key, name=name, rootPath=str(root), workspaceFilePath=str(file),
                createdAt=STAMP, lastOpenedAt=STAMP)


def asset(path, content=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(PNG if content is None else content.encode("utf-8"))


def folder_node(id_, name, path, x, y):
    return dict(id=id_, kind="folder", title=name, sourcePath=str(path),
                archiveSource=None, mimeType=None, position=dict(x=x, y=y),
                size=dict(width=240, height=200), rotation=0, zIndex=1,
                parentGroupId=None, displayUrl=None, loadedLod="lod0",
                metadata=dict(viewMode="grid", lazyDirectory=True,
                              sizePolicy="manual", collapsed=True))


def fixture(out):
    # Windows tempfile may emit an 8.3 user-directory alias; use the canonical
    # path as the project and folder identity to match native filesystem listings.
    out=out.resolve()
    first = out / "projects" / "first"
    other = out / "projects" / "other"
    a = first / "设计A"
    b = first / "制作B"
    c = other / "素材C"
    hist = a / "历史版本"
    deep = hist / "二级历史"
    backup = a / "修改备份"
    for p, content in [(a/"同名.txt", "A original"), (hist/"同名.txt", "history original"),
                       (deep/"同名.txt", "second-level original"),
                       (backup/"另稿.txt", "backup original"), (b/"制作.txt","B original"),
                       (c/"素材.txt","C original")]:
        asset(p, content)
    for i in range(94):
        asset(a / f"卡片{i:02}.txt", f"A{i}")
    for path in (a/"设计稿.png", hist/"设计稿.png", deep/"设计稿.png", c/"素材.png"):
        asset(path)
    first_items = [
        folder_node("available-a", "设计A", a, 1000, 50),
        folder_node("available-b", "制作B", b, 1000, 310),
        folder_node("available-c", "素材C", c, 1000, 570),
        dict(id="free-note", kind="note", title="独立自由节点", sourcePath=None, archiveSource=None,
             mimeType=None, position=dict(x=-260, y=120), size=dict(width=180,height=120),
             rotation=0, zIndex=2, parentGroupId=None, displayUrl=None, loadedLod="lod0",
             metadata=dict(content="Do not move this independent node.")),
    ]
    primary = make_record(first, "workbench-primary", "独立验收第一项目", first_items)
    secondary = make_record(other, "workbench-secondary", "独立验收第二项目",
                            [folder_node("available-c", "素材C", c, 700, 50)])
    FIXTURE.update(primary=primary, secondary=secondary, a=a, b=b,c=c,hist=hist,deep=deep,backup=backup,
                   free=first_items[-1])
    return primary, out / "projects"


def fingerprints(directory):
    return {p.relative_to(directory).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob("*") if p.is_file() and ".filelane" not in p.parts}


async def init(page):
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1', JSON.stringify(r))",
                        [FIXTURE["primary"], FIXTURE["secondary"]])
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_role("button", name="项目", exact=True).click(timeout=30000)
    await page.locator(".fl-project-home").get_by_text(FIXTURE["primary"]["name"], exact=True).first.click()
    await page.locator('.react-flow__node[data-id="free-note"]').wait_for(timeout=30000)


async def stable_camera(page):
    # Avoid a race with initial project-fit or native background scanning.
    return await page.evaluate("""()=>new Promise((resolve,reject)=>{
      let last='',since=performance.now(),start=since;
      function frame(now){
        const el=document.querySelector('.react-flow__viewport');
        if (!el || now-start>20000) {reject(Error('canvas unavailable'));return}
        const t=getComputedStyle(el).transform;
        if(t!==last){last=t;since=now} if(now-since>600)resolve(t);else requestAnimationFrame(frame);
      }requestAnimationFrame(frame);
    })""")


async def box(locator):
    b=await locator.bounding_box()
    assert b, f"no physical box for {locator}"
    return b


async def point(locator, xf=.5, yf=.5):
    b=await box(locator)
    return b["x"]+b["width"]*xf,b["y"]+b["height"]*yf


async def gesture(page, a, b, cancel=False, during=None):
    await page.mouse.move(*a)
    await page.mouse.down()
    try:
        await page.mouse.move(*b,steps=12)
        if during: await during()
        if cancel: await page.keyboard.press("Escape")
    finally:
        await page.mouse.up()


async def exercise(page, out, record):
    await init(page)
    root=page.get_by_test_id("workbench-root")
    preview=page.get_by_test_id("workbench-preview")
    node=lambda id_:page.locator(f'.react-flow__node[data-id="{id_}"]')
    handle=lambda id_:page.locator(f'[data-workbench-handle="{id_}"]').first
    async def color(id_):
        return await page.locator(f'[data-workbench-pane="{id_}"]').evaluate("""el=>{
          const s=getComputedStyle(el),h=el.querySelector('.fl-rf-folder-header');
          return {family:el.dataset.workbenchFamily,depth:el.dataset.workbenchDepth,root:el.dataset.workbenchRoot,
            accent:s.getPropertyValue('--fl-wb-accent'),header:s.getPropertyValue('--fl-wb-header'),
            border:s.getPropertyValue('--fl-wb-border'),paint:h&&getComputedStyle(h).backgroundColor};
        }""")
    def doc(record=record):
        path=Path(record["workspaceFilePath"])
        newer=Path(str(path)+".v2")
        return json.loads((newer if newer.exists() else path).read_text(encoding="utf-8"))
    def layout(doc_): return (doc_.get("extensions") or {}).get("feature-folder-workbench")
    def entries(tree):
        if not tree: return []
        if tree.get("kind")=="split": return entries(tree["first"])+entries(tree["second"])
        if tree.get("kind")=="body": return []
        return [tree]+entries(tree.get("nested"))
    def tree_ids(snapshot):
        return [p["id"] for p in entries(snapshot["root"])] if snapshot else []
    def group_rects(doc_):
        result={}
        l=layout(doc_)
        def visit(tree,r):
            if not tree:return
            x,y,w,h=r
            if tree["kind"]=="folder":
                result[tree["id"]]=r
                visit(tree.get("nested"),r)
            elif tree["kind"]=="split":
                cut=tree["cut"]
                if tree["axis"]=="x": a,b=(x,y,cut,h),(x+cut,y,w-cut,h)
                else: a,b=(x,y,w,cut),(x,y+cut,w,h-cut)
                visit(tree["first"],a);visit(tree["second"],b)
        if l:visit(l["root"],(0,0,l["width"],l["height"]))
        return result
    def positions(doc_):
        return {i["id"]:(i["position"],i["size"]) for i in doc_["items"]}
    def poses(snapshot, subset):
        return {key:positions(snapshot)[key] for key in subset}
    async def persisted(condition, owner=record, timeout=12):
        deadline=asyncio.get_running_loop().time()+timeout
        last=None
        while asyncio.get_running_loop().time()<deadline:
            try:
                last=doc(owner)
                if condition(last): return last
            except (FileNotFoundError,json.JSONDecodeError):
                pass
            await page.wait_for_timeout(180)
        raise AssertionError(f"persisted state not observed for {owner['name']}: {last}")
    async def move(id_,target,cancel=False):
        start=await point(handle(id_))
        detail=await page.evaluate("""([sx,sy,tx,ty])=>{
           const source=document.elementFromPoint(sx,sy),target=document.elementFromPoint(tx,ty);
           return {source:source?.outerHTML.slice(0,240),target:target?.outerHTML.slice(0,240),
                   sourceNode:source?.closest('[data-id]')?.getAttribute('data-id'),
                   viewport:{width:innerWidth,height:innerHeight}};
        }""",[start[0],start[1],target[0],target[1]])
        print("Gesture",id_,"from",start,"to",target,"hit",detail,flush=True)
        await gesture(page,start,target,cancel=cancel,during=lambda:expect(preview).to_be_visible(timeout=5000))
        await expect(preview).to_have_count(0,timeout=5000)
    async def dbl_card(folder_id,title):
        tile=node(folder_id).locator(".fl-rf-folder-tile").filter(has=page.get_by_text(title,exact=True)).first
        # The fixed-size thumbnail is the intended click/drag hit surface. Log the
        # actual hit rather than inferring that clicking a transformed text label
        # necessarily reached the folder card.
        thumb=tile.locator(".fl-rf-folder-tile-thumb").first
        await expect(thumb).to_be_visible()
        x,y=await point(thumb)
        hit=await page.evaluate("""([x,y])=>{
          const e=document.elementFromPoint(x,y);
          const card=e?.closest('.fl-rf-folder-tile');
          const n=e?.closest('[data-id]');
          return {card:card?.innerText,id:n?.getAttribute('data-id'),target:e?.outerHTML.slice(0,200)};
        }""",[x,y])
        print("Double-click actual hit",folder_id,title,x,y,hit,flush=True)
        assert hit.get("id")==folder_id and title in (hit.get("card") or ""), f"not the intended card: {hit}"
        before=await stable_camera(page)
        await page.mouse.dblclick(x,y,delay=65)
        after=await stable_camera(page)
        assert before==after, f"file/folder double-click moved camera {before} -> {after}"
    async def ensure_root():
        if not await root.count():
            await page.get_by_role("button",name="主容器",exact=True).click()
        await expect(root).to_be_visible()
    async def expose(locator, button_label=None):
        canvas=page.locator(".react-flow")
        for _ in range(10):
            x,y=await point(locator)
            bb=await box(canvas)
            in_canvas=bb["x"]+12<x<bb["x"]+bb["width"]-12 and bb["y"]+12<y<bb["y"]+bb["height"]-12
            if in_canvas:
                if button_label is None:return
                hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('button')?.getAttribute('aria-label')",[x,y])
                print("Expose actual hit",hit,x,y,flush=True)
                if hit==button_label:return
            await page.locator(".react-flow__controls-zoomout").click()
            await stable_camera(page)
        raise AssertionError("Target not reachable by normal zoom-out: "+str(await point(locator)))
    # Ordinary graph fit brings the preexisting A/B/C candidates into view.
    await page.locator(".react-flow__controls-fitview").click()
    # Dismiss the optional, existing relation legend if it intercepts folder title handles;
    # this is a visual switch only, and the original relation is checked after each commit.
    legend=page.locator(".fl-rf-legend-title").first
    edge_toggle=page.get_by_role("button",name="关联线",exact=True)
    if await legend.is_visible() and await edge_toggle.count():
        await edge_toggle.click()
    await stable_camera(page)
    await ensure_root()
    assert not (tree_ids(layout(doc()))), "fixture must start with no panes"
    free=positions(doc())["free-note"]
    relation=doc()["relations"]
    await move("available-a",await point(root))
    a1=await persisted(lambda d: "available-a" in tree_ids(layout(d)))
    assert tree_ids(layout(a1))==["available-a"]
    assert positions(a1)["available-a"][0]==dict(x=0,y=0)
    assert positions(a1)["free-note"]==free
    await page.screenshot(path=out/"1-container-a.png")
    print("A added at world origin",flush=True)
    # Cancel a real pointer drag to the edge. Committed model and visible geometry must stay unchanged.
    before_box=await box(node("available-a"))
    await move("available-b",await point(node("available-a"),.89,.5),cancel=True)
    await page.wait_for_timeout(1400)
    assert layout(doc())==layout(a1)
    assert await box(node("available-a"))==before_box
    print("B drop preview canceled; model unchanged",flush=True)
    # Repeating without cancellation creates a genuine split.
    await move("available-b",await point(node("available-a"),.89,.5))
    ab=await persisted(lambda d:set(tree_ids(layout(d)))=={"available-a","available-b"})
    assert positions(ab)["free-note"]==free
    assert ab["relations"]==relation
    await page.screenshot(path=out/"2-split-ab.png")
    print("B split applied without moving free note",flush=True)
    # Outer expansion adds C without moving or resizing existing areas.
    edge=await point(root,.999,.55)
    await move("available-c",edge)
    abc=await persisted(lambda d:set(tree_ids(layout(d)))=={"available-a","available-b","available-c"})
    assert layout(abc)["width"]>layout(ab)["width"]
    assert poses(abc,["available-a","available-b","free-note"])==poses(ab,["available-a","available-b","free-note"])
    assert abc["relations"]==relation
    await page.screenshot(path=out/"3-outer-c.png")
    print("C right extension preserved A/B bounds",flush=True)
    # Undo restores the previous layout and free candidate; reinsert on the BOTTOM then
    # undo and restore the right extension for downstream deterministic test geometry.
    await page.keyboard.press("Control+z")
    undo_ab=await persisted(lambda d:tree_ids(layout(d))==tree_ids(layout(ab)))
    assert layout(undo_ab)==layout(ab)
    await move("available-c",await point(root,.55,.999))
    bottom=await persisted(lambda d:len(tree_ids(layout(d)))==3)
    assert layout(bottom)["height"]>layout(ab)["height"]
    assert poses(bottom,["available-a","available-b","free-note"])==poses(ab,["available-a","available-b","free-note"])
    await page.screenshot(path=out/"3b-outer-c-bottom.png")
    await page.keyboard.press("Control+z")
    await persisted(lambda d:layout(d)==layout(ab))
    await move("available-c",await point(root,.999,.55))
    abc=await persisted(lambda d:layout(d)["width"]>layout(ab)["width"] and len(tree_ids(layout(d)))==3)
    divider=page.locator("[data-testid^=workbench-divider-]").first
    db=await box(divider)
    x,y=db["x"]+db["width"]/2,db["y"]+db["height"]/2
    await gesture(page,(x,y),(x+25,y) if db["height"]>db["width"] else (x,y+25))
    adjusted=await persisted(lambda d:layout(d)!=layout(abc))
    assert layout(adjusted)["width"]==layout(abc)["width"]
    assert layout(adjusted)["height"]==layout(abc)["height"]
    assert poses(adjusted,["free-note"])==poses(ab,["free-note"])
    abc=adjusted
    # User-facing resize handles; viewport is kept separate from the container's size.
    camera=await stable_camera(page)
    resize=page.get_by_test_id("workbench-resize-corner")
    x,y=await point(resize)
    await gesture(page,(x,y),(x+38,y+27))
    grown=await persisted(lambda d:layout(d)["width"]>layout(abc)["width"] and layout(d)["height"]>layout(abc)["height"])
    assert positions(grown)["free-note"]==free
    assert group_rects(grown)["available-a"][:2]==(0,0)
    assert await stable_camera(page)==camera
    assert grown["relations"]==relation
    await page.screenshot(path=out/"4-grow.png")
    colors={id_:await color(id_) for id_ in ("available-a","available-b","available-c")}
    assert len({v["family"] for v in colors.values()})==3
    assert len({v["accent"] for v in colors.values()})==3
    assert all(v["depth"]=="0" and v["root"]==k and v["accent"].strip() for k,v in colors.items())
    # Explicit locate fits the anchored workbench, unlike passive resizing.
    locate=page.get_by_role("button",name="定位主工作台",exact=True)
    camera_before_locate=await stable_camera(page)
    await locate.click()
    located_camera=await stable_camera(page)
    assert located_camera!=camera_before_locate
    assert positions(doc())==positions(grown) and layout(doc())==layout(grown)
    frame=await box(root); canvas=await box(page.locator(".react-flow"))
    assert frame["x"]>=canvas["x"]-2 and frame["y"]>=canvas["y"]-2
    assert frame["x"]+frame["width"]<=canvas["x"]+canvas["width"]+2
    assert frame["y"]+frame["height"]<=canvas["y"]+canvas["height"]+2
    await page.screenshot(path=out/"4b-locate-and-colors.png")
    print("LOCATE AND TOP-LEVEL COLORS PASS",located_camera,colors,flush=True)
    print("STAGE 1 PASS (A, preview/cancel, B, C right/bottom growth, divider, resize, graph and camera)",flush=True)
    # Expand real child folder by double-click, retaining the parent's body and the unrelated free node.
    await dbl_card("available-a","历史版本")
    nested_doc=await persisted(lambda d:len(tree_ids(layout(d)))==4)
    assert any(Path(item["path"]).name=="历史版本" for item in entries(layout(nested_doc)["root"]))
    assert positions(nested_doc)["free-note"]==free
    assert nested_doc["relations"]==relation
    hist_id=next(item["id"] for item in entries(layout(nested_doc)["root"]) if Path(item["path"]).name=="历史版本")
    await expect(node("available-a").get_by_text("历史版本",exact=True)).to_be_visible()
    await dbl_card(hist_id,"二级历史")
    deep_doc=await persisted(lambda d:len(tree_ids(layout(d)))==5)
    deep_id=next(item["id"] for item in entries(layout(deep_doc)["root"]) if Path(item["path"]).name=="二级历史")
    assert positions(deep_doc)["free-note"]==free
    depth_colors={id_:await color(id_) for id_ in ("available-a",hist_id,deep_id)}
    assert len({v["family"] for v in depth_colors.values()})==1
    assert [depth_colors[id_]["depth"] for id_ in ("available-a",hist_id,deep_id)]==["0","1","2"]
    assert all(v["root"]=="available-a" for v in depth_colors.values())
    assert len({v["header"] for v in depth_colors.values()})==3
    assert len({v["paint"] for v in depth_colors.values()})==3
    await page.screenshot(path=out/"5-nested.png")
    print("NESTED FAMILY COLOR PASS",depth_colors,flush=True)
    # The same-named historical file is independently available to the ordinary preview action.
    await dbl_card(hist_id,"同名.txt")
    lightbox=page.get_by_test_id("rf-lightbox")
    await expect(lightbox).to_be_visible()
    await expect(lightbox.get_by_label("文本预览")).to_contain_text("history original")
    preview_text=await lightbox.inner_text()
    assert "同名.txt" in preview_text and "历史版本" in preview_text
    await page.screenshot(path=out/"5a-history-text-preview.png")
    await lightbox.get_by_text("Esc 关闭",exact=False).click()
    await expect(lightbox).to_have_count(0)
    await dbl_card(deep_id,"同名.txt")
    await expect(lightbox.get_by_label("文本预览")).to_contain_text("second-level original")
    await page.screenshot(path=out/"5b-deep-text-preview.png")
    await lightbox.get_by_text("Esc 关闭",exact=False).click()
    await expect(lightbox).to_have_count(0)
    await dbl_card(hist_id,"设计稿.png")
    picture=lightbox.get_by_role("img",name="设计稿.png",exact=True)
    await expect(picture).to_be_visible()
    await page.wait_for_function("()=>{const i=document.querySelector('[data-testid=rf-lightbox] img');return i?.complete&&i.naturalWidth>0}",timeout=10000)
    await page.screenshot(path=out/"5c-history-image-preview.png")
    await lightbox.get_by_text("Esc 关闭",exact=False).click()
    await expect(lightbox).to_have_count(0)
    assert positions(doc())==positions(deep_doc) and doc()["relations"]==relation
    print("ACTUAL SAME-NAME TEXT + IMAGE PREVIEW PASS, no canvas nodes created",flush=True)
    # Close only the historical branch, then reopen it and its child using their original IDs.
    await page.get_by_role("button",name="移出主容器 历史版本",exact=True).click()
    closed=await persisted(lambda d:set(tree_ids(layout(d)))=={"available-a","available-b","available-c"})
    await expect(node(hist_id)).to_have_count(0)
    await expect(node(deep_id)).to_have_count(0)
    assert closed["relations"]==relation and positions(closed)["free-note"]==free
    await dbl_card("available-a","历史版本")
    await persisted(lambda d:hist_id in tree_ids(layout(d)))
    await dbl_card(hist_id,"二级历史")
    deep_doc=await persisted(lambda d:deep_id in tree_ids(layout(d)))
    assert set(tree_ids(layout(deep_doc)))=={"available-a","available-b","available-c",hist_id,deep_id}
    # Existing pane swaps at target CENTER; no source changes or relation edits.
    await move("available-a",await point(node("available-b")))
    swapped=await persisted(lambda d:layout(d)!=layout(deep_doc))
    assert set(tree_ids(layout(swapped)))==set(tree_ids(layout(deep_doc)))
    assert positions(swapped)["free-note"]==free
    assert swapped["relations"]==relation
    assert group_rects(swapped)["available-a"]==group_rects(deep_doc)["available-b"]
    assert group_rects(swapped)["available-b"]==group_rects(deep_doc)["available-a"]
    pane_a=next(e for e in entries(layout(swapped)["root"]) if e["id"]=="available-a")
    assert hist_id in [e["id"] for e in entries(pane_a.get("nested"))]
    assert deep_id in [e["id"] for e in entries(pane_a.get("nested"))]
    for id_,before in {**colors,**depth_colors}.items():
        after=await color(id_)
        assert after==before, f"folder color identity changed on swap: {id_}: {before} -> {after}"
    await page.screenshot(path=out/"6-swap.png")
    # Scroll A's virtualized main grid using the actual wheel and verify serialized view state.
    grid=node("available-a").locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
    await expect(grid).to_be_visible()
    await page.mouse.move(*(await point(grid)))
    await page.mouse.wheel(0,780)
    await page.wait_for_timeout(300)
    scroll=await grid.evaluate("(el)=>el.scrollTop")
    assert scroll>0, "fixture grid must scroll"
    def scroll_value(d,pane_id="available-a"):
        item=next((e for e in entries(layout(d)["root"]) if e["id"]==pane_id),{})
        return (item.get("view") or {}).get("scrollTop",0)
    swapped=await persisted(lambda d:scroll_value(d)>0)
    assert abs(scroll_value(swapped)-scroll)<=1
    await page.screenshot(path=out/"6b-scroll.png")
    print("STAGE 2 PASS (two-level expansion, parent stays, swap with subtree)",flush=True)
    swapped_camera=await stable_camera(page)
    # Project isolation: same external C path used independently in both projects.
    await page.get_by_text("项目主页",exact=True).first.click()
    await page.locator(".fl-project-home").get_by_text(FIXTURE["secondary"]["name"],exact=True).first.click()
    await node("available-c").wait_for()
    await ensure_root()
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    await expose(root)
    await move("available-c",await point(root))
    second=await persisted(lambda d:tree_ids(layout(d))==["available-c"],FIXTURE["secondary"])
    assert Path(entries(layout(second)["root"])[0]["path"]).resolve()==FIXTURE["c"].resolve()
    second_bounds=layout(second)
    second_resize=page.get_by_test_id("workbench-resize-right")
    await expose(second_resize,"调整主容器 right")
    x,y=await point(second_resize)
    await gesture(page,(x,y),(x+35,y))
    second=await persisted(lambda d:layout(d)!=second_bounds,FIXTURE["secondary"])
    # Back to first tab, then force native-backed document reload.
    await page.locator(".fl-ws-tab-proj").filter(has_text=FIXTURE["primary"]["name"]).click()
    await expect(node("available-a")).to_be_visible(timeout=30000)
    assert layout(doc())==layout(swapped)
    await expect(grid).to_be_visible()
    await page.wait_for_function("([s,id])=>Math.abs(document.querySelector('[data-id=\\\"'+id+'\\\"] .fl-rf-folder-body .fl-rf-folder-grid--virtual')?.scrollTop-s)<=1",arg=[scroll,"available-a"],timeout=10000)
    assert layout(doc(FIXTURE["secondary"]))==layout(second)
    assert await stable_camera(page)==swapped_camera
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_role("button",name="项目",exact=True).click()
    if not await node("available-a").is_visible():
        await page.locator(".fl-project-home").get_by_text(FIXTURE["primary"]["name"],exact=True).first.click()
    await expect(root).to_be_visible(timeout=30000)
    await expect(node(hist_id)).to_be_visible()
    assert layout(doc())==layout(swapped)
    await expect(grid).to_be_visible()
    assert await stable_camera(page)==swapped_camera
    for id_,before in {**colors,**depth_colors}.items():
        assert await color(id_)==before
    await page.wait_for_function("([s,id])=>Math.abs(document.querySelector('[data-id=\\\"'+id+'\\\"] .fl-rf-folder-body .fl-rf-folder-grid--virtual')?.scrollTop-s)<=1",arg=[scroll,"available-a"],timeout=5000)
    # Removing C from this workbench must retain its source and the other project's C.
    remove_c=page.get_by_role("button",name="移出主容器 素材C",exact=True)
    await expose(remove_c,"移出主容器 素材C")
    await remove_c.click()
    removed=await persisted(lambda d:"available-c" not in tree_ids(layout(d)))
    assert layout(doc(FIXTURE["secondary"]))==layout(second)
    assert Path(entries(layout(second)["root"])[0]["path"]).resolve()==FIXTURE["c"].resolve() and FIXTURE["c"].is_dir()
    assert removed["relations"]==relation
    await page.screenshot(path=out/"7-restored-and-removed.png")
    print("STAGE 3 PASS (project-specific same-folder layout, reopen, remove reference)",flush=True)
    # Optional focus plugin is independent from the main container.
    await page.get_by_role("button",name="设置",exact=True).click()
    await page.get_by_role("button",name="插件管理",exact=True).click()
    checkbox=page.locator(".fl-plugin-row").filter(has=page.get_by_text("文件夹焦点区（修改中）",exact=True)).get_by_role("checkbox")
    if await checkbox.is_checked(): await checkbox.set_checked(False)
    await page.get_by_role("button",name="关闭设置",exact=True).click()
    await expect(root).to_be_visible()
    await expect(node("available-a")).to_be_visible()
    await expect(node(hist_id)).to_be_visible()
    await expect(node(deep_id)).to_be_visible()
    await expect(node("available-a").locator("[data-working-folder]")).to_have_count(0)
    # Disabling the rail widens the virtual grid, so scrollTop may be clamped.
    # Compare the structural layout and actual node geometry, not raw scroll pixels.
    assert group_rects(doc())==group_rects(removed)
    assert {k:positions(doc())[k] for k in tree_ids(layout(removed))}=={k:positions(removed)[k] for k in tree_ids(layout(removed))}
    assert doc()["relations"]==relation
    await page.screenshot(path=out/"8-focus-disabled.png")
    print("STAGE 4 PASS (optional focus disabled; layout and stored relation unchanged)",flush=True)


if __name__ == "__main__":
    launcher.fixture = fixture
    launcher.fingerprints = fingerprints
    launcher.exercise = exercise
    launcher.PASS_MESSAGE = "PASS: workbench acceptance stages and all synthetic source file hashes"
    asyncio.run(launcher.main())
