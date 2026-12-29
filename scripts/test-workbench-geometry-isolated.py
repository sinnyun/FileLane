"""Targeted Windows native workbench geometry and single-contour acceptance.

The synthetic layout has A/B side-by-side in a top row, C below that row and an
unrelated free node; A contains two levels of real directory tiles. C is an
external-reference folder. No source files are transferred or renamed.
"""
import asyncio
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import time

from playwright.async_api import expect

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
KEY = "feature-folder-workbench"
STAMP = "2026-01-01T00:00:00Z"
RUN = None


def pane(id_, path, thumb):
    return {"kind": "folder", "id": id_, "path": str(path),
            "view": {"viewMode": "grid", "thumbnailSize": thumb}}


def split(id_, axis, cut, first, second):
    return {"kind": "split", "id": id_, "axis": axis, "cut": cut, "gap": 16,
            "first": first, "second": second}


def folder(id_, title, path, x, y, w, h, thumb, external=False):
    meta = {"viewMode": "grid", "lazyDirectory": True, "sizePolicy": "manual",
            "collapsed": True, "folderGridTileSize": thumb}
    if external:
        meta["isRef"] = True
    return dict(id=id_, kind="folder", title=title, sourcePath=str(path), archiveSource=None,
                mimeType=None, position=dict(x=x, y=y), size=dict(width=w, height=h),
                rotation=0, zIndex=1, parentGroupId=None, displayUrl=None, loadedLod="lod0",
                metadata=meta)


def fixture(out):
    global RUN
    RUN = out.resolve()
    sources=RUN / "fixtures"
    root = sources / "workbench-project"
    a, b, c = root / "设计A", root / "制作B", sources / "outside-C"
    hist = a / "历史版本"
    deep = hist / "二级历史"
    for p in (a, b, c, hist, deep):
        p.mkdir(parents=True, exist_ok=True)
        (p / "原始材料.txt").write_text(p.name + ": synthetic original", encoding="utf8")
    for n in range(48):
        (a / f"原始材料-{n:02}.txt").write_text(f"synthetic wheel file {n}",encoding="utf8")
    (root / ".filelane").mkdir()
    tree = split("rows", "y", 330,
                 split("columns", "x", 560, pane("A", a, 88), pane("B", b, 112)),
                 pane("C", c, 72))
    items = [
        folder("A", "设计A", a, 0, 0, 560, 330, 88),
        folder("B", "制作B", b, 576, 0, 424, 330, 112),
        folder("C", "外联C", c, 0, 346, 1000, 274, 72, True),
        dict(id="free", kind="note", title="无关自由卡片", sourcePath=None,
             archiveSource=None, mimeType=None, position=dict(x=-240, y=100),
             size=dict(width=160, height=110), rotation=0, zIndex=2, parentGroupId=None,
             displayUrl=None, loadedLod="lod0", metadata=dict(content="Independent node")),
    ]
    mark=a/"原始材料.txt"
    items[0]["metadata"].update(workingOpen=False,workingHeight=150,
        workingFiles=json.dumps([dict(id="qa-mark",path=str(mark),name=mark.name,kind="file",
            size=mark.stat().st_size,mtimeMs=0,mimeType="text/plain")]))
    relation = dict(id="original-relation", sourceId="A", targetId="free",
                    kind="reference", label="测试关系")
    zoom = .48
    data = dict(version=1, name="合成布局验收", rootPath=str(root),
                viewport=dict(x=90, y=100, zoom=zoom, width=754, height=668,
                              bounds=dict(minX=-90/zoom, minY=-100/zoom,
                                          maxX=664/zoom, maxY=568/zoom)),
                items=items, relations=[relation], savedAt=STAMP,
                extensions={KEY: dict(version=1, width=1000, height=620,
                                      root=tree, closed={}, returns={})})
    file = root / ".filelane/project.json"
    file.write_text(json.dumps(data, ensure_ascii=False), encoding="utf8")
    record = dict(id="workbench-geometry-qa", name=data["name"], rootPath=str(root),
                  workspaceFilePath=str(file), createdAt=STAMP, lastOpenedAt=STAMP)
    return record, sources


def fingerprints(directory):
    return {
        str(p.relative_to(directory)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in directory.rglob("原始材料*.txt")
        if p.is_file() and ".filelane" not in p.relative_to(directory).parts
    }


def document(record):
    path = Path(record["workspaceFilePath"])
    v2 = Path(str(path) + ".v2")
    return json.loads((v2 if v2.exists() else path).read_text(encoding="utf8"))


def layout(doc): return doc["extensions"][KEY]


def panes(tree):
    if not tree:
        return []
    if tree["kind"] == "folder":
        return [tree] + panes(tree.get("nested"))
    if tree["kind"] == "split":
        return panes(tree["first"]) + panes(tree["second"])
    return []


def ids(doc): return {p["id"] for p in panes(layout(doc)["root"])}


def pose(doc, id_):
    i = next(v for v in doc["items"] if v["id"] == id_)
    return i["position"]["x"], i["position"]["y"], i["size"]["width"], i["size"]["height"]


def pane_id(doc, title):
    return next(p["id"] for p in panes(layout(doc)["root"]) if Path(p["path"]).name == title)


def thumb_values(doc):
    return {p["id"]: p.get("view", {}).get("thumbnailSize") for p in panes(layout(doc)["root"])
            if p["id"] in ("A", "B", "C")}


def eq_pose(a, b, tolerance=.01):
    assert all(abs(x-y)<=tolerance for x,y in zip(a,b)), (a,b)


async def saved(page, record, condition, seconds=20):
    deadline = time.monotonic() + seconds
    latest = None
    while time.monotonic() < deadline:
        try:
            latest = document(record)
            if condition(latest):
                return latest
        except (OSError, json.JSONDecodeError):
            pass
        await page.wait_for_timeout(150)
    raise AssertionError(f"Expected persisted workbench state missing: {latest and layout(latest)}")


async def camera(page):
    return await page.evaluate("""()=>new Promise((resolve,reject)=>{
      let last='',since=performance.now(),start=since;
      function tick(now){const el=document.querySelector('.react-flow__viewport');
        if(!el||now-start>15000){reject(Error('canvas unavailable'));return}
        const t=getComputedStyle(el).transform;
        if(t!==last){last=t;since=now}if(now-since>350)resolve(t);else requestAnimationFrame(tick)}
      requestAnimationFrame(tick)})""")


def node(page, id_):
    return page.locator(f'.react-flow__node[data-id="{id_}"]')


async def tile_double_click(page, id_, title):
    tile = node(page,id_).locator(".fl-rf-folder-tile").filter(has=page.get_by_text(title,exact=True)).first
    thumb = tile.locator(".fl-rf-folder-tile-thumb").first
    await expect(thumb).to_be_visible(timeout=20000)
    r = await thumb.bounding_box()
    x,y = r["x"]+r["width"]/2,r["y"]+r["height"]/2
    hit = await page.evaluate("""([x,y])=>{const e=document.elementFromPoint(x,y);
      return {id:e?.closest('[data-id]')?.dataset.id,card:e?.closest('.fl-rf-folder-tile')?.innerText}}""",[x,y])
    assert hit.get("id") == id_ and title in (hit.get("card") or ""), hit
    await page.mouse.dblclick(x,y,delay=80)


async def remove_child(page,id_,title):
    await node(page,id_).locator(f'[data-workbench-actions="{id_}"]').click(timeout=15000)
    await page.get_by_role("button",name="移出主容器 "+title,exact=True).click(timeout=15000)


async def managed_border(page,id_,expected_style):
    base = node(page,id_).locator(".fl-rf-node.fl-rf-workbench-pane")
    await expect(base).to_be_visible(timeout=20000)
    value = await base.evaluate("""e=>{
      const b=getComputedStyle(e), n=e.querySelector('.fl-rf-folder-split[data-workbench-pane]'),
        i=getComputedStyle(n), a=getComputedStyle(n,'::after');
      return {styles:[b.borderTopStyle,b.borderRightStyle,b.borderBottomStyle,b.borderLeftStyle],
        widths:[b.borderTopWidth,b.borderRightWidth,b.borderBottomWidth,b.borderLeftWidth],
        color:b.borderColor,shadow:b.boxShadow,outline:b.outlineStyle,
        innerWidths:[i.borderTopWidth,i.borderRightWidth,i.borderBottomWidth,i.borderLeftWidth],
        innerOutline:i.outlineStyle,after:a.content, family:n.dataset.workbenchFamily||e.closest('[data-workbench-family]')?.dataset.workbenchFamily}
      }""")
    assert value["styles"]==[expected_style]*4, value
    # Chromium snaps a 1 CSS pixel border to the device pixel grid (e.g. 0.666667 at DPR 1.5).
    widths=[float(v.removesuffix("px")) for v in value["widths"]]
    assert all(0.5<=v<=1.01 for v in widths) and max(widths)-min(widths)<.01, value
    assert value["shadow"]=="none" and value["outline"]=="none", value
    assert value["innerWidths"]==["0px"]*4 and value["innerOutline"]=="none",value
    assert value["after"] in ("none","normal"), value
    assert value["color"] not in ("transparent","rgba(0, 0, 0, 0)"),value
    return value


async def resize(page,edge,dx,dy):
    loc=page.get_by_test_id("workbench-resize-"+edge)
    r=await loc.bounding_box()
    x,y=r["x"]+r["width"]/2,r["y"]+r["height"]/2
    hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-testid]')?.dataset.testid",[x,y])
    assert hit=="workbench-resize-"+edge,(edge,hit,x,y)
    await page.mouse.move(x,y)
    await page.mouse.down()
    try:
        await page.mouse.move(x+dx,y+dy,steps=14)
    finally:
        await page.mouse.up()


def preserve_invariants(doc,initial):
    eq_pose(pose(doc,"free"),pose(initial,"free"))
    assert doc["relations"]==initial["relations"]
    assert thumb_values(doc)==thumb_values(initial)


async def exercise(page,out,record):
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",record)
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
    await page.locator(".fl-project-home").get_by_text(record["name"],exact=True).first.click()
    await page.get_by_test_id("workbench-root").wait_for(timeout=30000)
    initial=await saved(page,record,lambda d: ids(d)=={"A","B","C"})
    original_camera=await camera(page)
    a,b,c=[pose(initial,i) for i in ("A","B","C")]
    eq_pose(a,(0,0,560,330));eq_pose(b,(576,0,424,330));eq_pose(c,(0,346,1000,274))
    assert b[0]-(a[0]+a[2])==16 and c[1]-(a[1]+a[3])==16
    ab=await managed_border(page,"A","solid")
    bb=await managed_border(page,"B","solid")
    cb=await managed_border(page,"C","dashed")
    assert ab["color"]!=bb["color"]
    await expect(node(page,"C").locator("[data-folder-reference-marker]").filter(has_text="外联")).to_be_visible()
    root_outline=await page.get_by_test_id("workbench-root").evaluate("e=>getComputedStyle(e).borderColor")
    assert root_outline in ("transparent","rgba(0, 0, 0, 0)"),root_outline
    await page.screenshot(path=out/"workbench-01-single-contour-baseline.png")

    await tile_double_click(page,"A","历史版本")
    expanded=await saved(page,record,lambda d: len(ids(d))==4)
    h=pane_id(expanded,"历史版本")
    assert layout(expanded)["width"]==layout(initial)["width"]+320
    eq_pose(pose(expanded,"A"),a)
    eq_pose(pose(expanded,"B"),(b[0]+320,*b[1:]))
    eq_pose(pose(expanded,"C"),c)
    eh=pose(expanded,h)
    assert eh[0]==a[0]+a[2] and eh[2]==320,eh
    assert await camera(page)==original_camera
    preserve_invariants(expanded,initial)
    hb=await managed_border(page,h,"dotted")
    assert hb["family"]==ab["family"],hb
    await page.get_by_test_id("workbench-root").locator(".fl-wb-parent-frame").first.wait_for()
    parent=page.get_by_test_id("workbench-root").locator(".fl-wb-parent-frame").first
    assert await parent.evaluate("""e=>{let p=getComputedStyle(e);
      return p.borderTopWidth==='0px'&&['none','normal'].includes(getComputedStyle(e,'::before').content)&&['none','normal'].includes(getComputedStyle(e,'::after').content)}""")
    await page.screenshot(path=out/"workbench-02-expanded-preserves-parent.png")

    await tile_double_click(page,h,"二级历史")
    deeper=await saved(page,record,lambda d: len(ids(d))==5)
    deep_id=pane_id(deeper,"二级历史")
    eq_pose(pose(deeper,"A"),a);eq_pose(pose(deeper,h),eh)
    eq_pose(pose(deeper,"B"),(b[0]+640,*b[1:]));eq_pose(pose(deeper,"C"),c)
    assert layout(deeper)["width"]==layout(initial)["width"]+640
    assert await camera(page)==original_camera
    preserve_invariants(deeper,initial)
    await page.screenshot(path=out/"workbench-03-grandchild-neighbor-shift.png")
    await remove_child(page,h,"历史版本")
    closed=await saved(page,record,lambda d: ids(d)=={"A","B","C"})
    for i,old in (("A",a),("B",b),("C",c)):eq_pose(pose(closed,i),old)
    assert layout(closed)["width"]==1000 and layout(closed)["height"]==620
    assert await camera(page)==original_camera
    preserve_invariants(closed,initial)
    await tile_double_click(page,"A","历史版本")
    await saved(page,record,lambda d:h in ids(d))
    await tile_double_click(page,h,"二级历史")
    reopened=await saved(page,record,lambda d:deep_id in ids(d))
    assert ids(reopened)=={"A","B","C",h,deep_id}
    await remove_child(page,h,"历史版本")
    collapsed=await saved(page,record,lambda d: ids(d)=={"A","B","C"})
    for i,old in (("A",a),("B",b),("C",c)):eq_pose(pose(collapsed,i),old)
    assert await camera(page)==original_camera
    preserve_invariants(collapsed,initial)
    await page.screenshot(path=out/"workbench-04-collapse-restored.png")
    print("NATIVE expansion/collapse: parent and non-axis neighbor unchanged, same-axis neighbor +320/+640, stable IDs and camera",flush=True)

    # Resize true outer right/bottom edges before testing corner, so both right
    # branches initially reach the same boundary.
    await resize(page,"right",40,0)
    right=await saved(page,record,lambda d:layout(d)["width"]>layout(collapsed)["width"])
    dx=layout(right)["width"]-layout(collapsed)["width"]
    eq_pose(pose(right,"A"),a)
    eq_pose(pose(right,"B"),(b[0],b[1],b[2]+dx,b[3]))
    eq_pose(pose(right,"C"),(c[0],c[1],c[2]+dx,c[3]))
    assert await camera(page)==original_camera
    preserve_invariants(right,initial)
    await page.screenshot(path=out/"workbench-05-right-edge.png")

    await resize(page,"bottom",0,30)
    bottom=await saved(page,record,lambda d:layout(d)["height"]>layout(right)["height"])
    dy=layout(bottom)["height"]-layout(right)["height"]
    for id_ in ("A","B"):eq_pose(pose(bottom,id_),pose(right,id_))
    old=pose(right,"C")
    eq_pose(pose(bottom,"C"),(old[0],old[1],old[2],old[3]+dy))
    assert await camera(page)==original_camera
    preserve_invariants(bottom,initial)
    await page.screenshot(path=out/"workbench-06-bottom-edge.png")

    await resize(page,"corner",38,25)
    scaled=await saved(page,record,lambda d:layout(d)["width"]>layout(bottom)["width"] and layout(d)["height"]>layout(bottom)["height"])
    ratios=[pose(scaled,i)[k]/pose(bottom,i)[k] for i in ("A","B","C") for k in (2,3)]
    assert min(ratios)>1.01 and max(ratios)-min(ratios)<.015,ratios
    sa,sb,sc=[pose(scaled,i) for i in ("A","B","C")]
    assert abs(sb[0]-(sa[0]+sa[2])-16)<.1
    assert abs(sc[1]-(sa[1]+sa[3])-16)<.1
    preserve_invariants(scaled,initial)
    assert await camera(page)==original_camera
    await page.screenshot(path=out/"workbench-07-uniform-corner.png")
    print("NATIVE resize: right",dx,"bottom",dy,"corner size ratios",ratios,"fixed gap 16, thumbnail/camera unchanged",flush=True)
    await wheel_case(page,out)



async def wheel_state(loc):
    return await loc.evaluate("e=>({top:e.scrollTop,max:Math.max(0,e.scrollHeight-e.clientHeight)})")


async def zoom_value(page):
    return await page.locator(".react-flow__viewport").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).a")


async def wheel_at(page,loc,focus,delta,ctrl=False):
    r=await loc.bounding_box()
    for fx,fy in ((.45,.5),(.3,.3),(.6,.7),(.5,.25)):
        x,y=r["x"]+r["width"]*fx,r["y"]+r["height"]*fy
        hit=await page.evaluate("""([x,y])=>{let e=document.elementFromPoint(x,y);
           return {id:e?.closest('.react-flow__node')?.dataset.id,focus:!!e?.closest('.fl-working'),
                   grid:!!e?.closest('.fl-rf-folder-grid--virtual')}}""",[x,y])
        if hit["id"]=="A" and hit["focus"]==focus and hit["grid"]:
            await page.mouse.move(x,y)
            if ctrl:await page.keyboard.down("Control")
            try:await page.mouse.wheel(0,delta)
            finally:
                if ctrl:await page.keyboard.up("Control")
            await page.wait_for_timeout(350)
            return await wheel_state(loc)
    raise AssertionError("Native wheel pointer did not reach the intended main/focus viewport")


async def wheel_case(page,out):
    await node(page,"A").get_by_role("button",name="展开焦点区",exact=True).click(timeout=15000)
    main=node(page,"A").locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
    focus=node(page,"A").locator(".fl-working .fl-rf-folder-grid--virtual").first
    await expect(main).to_be_visible()
    await expect(focus).to_be_visible()
    ms,fs=await wheel_state(main),await wheel_state(focus)
    assert ms["max"]>40 and fs["max"]<1,(ms,fs)
    cam=await camera(page)
    first=await wheel_at(page,main,False,120)
    assert first["top"]>ms["top"] and await camera(page)==cam
    await wheel_at(page,main,False,5000)
    at_bottom=await wheel_state(main)
    assert abs(at_bottom["top"]-at_bottom["max"])<2,at_bottom
    extra_bottom=await wheel_at(page,main,False,120)
    assert abs(extra_bottom["top"]-at_bottom["top"])<1 and await camera(page)==cam
    await page.screenshot(path=out/"workbench-08-wheel-bottom-no-zoom.png")
    await wheel_at(page,main,False,-5000)
    top=await wheel_state(main)
    assert top["top"]<1
    extra_top=await wheel_at(page,main,False,-120)
    assert extra_top["top"]<1 and await camera(page)==cam
    assert (await wheel_state(focus))["top"]==fs["top"]
    await page.screenshot(path=out/"workbench-09-wheel-top-no-zoom.png")
    z=await zoom_value(page)
    await wheel_at(page,focus,True,-120)
    await camera(page)
    assert await zoom_value(page)>z and (await wheel_state(main))["top"]<1
    z=await zoom_value(page)
    await wheel_at(page,main,False,120,ctrl=True)
    await camera(page)
    assert await zoom_value(page)<z and (await wheel_state(main))["top"]<1
    await page.screenshot(path=out/"workbench-10-wheel-sibling-and-ctrl-zoom.png")
    print("NATIVE wheel: overflow at both boundaries owns ordinary scroll, sparse sibling and explicit Ctrl zoom",flush=True)


def save_evidence(run):
    dest=HERE.parent/"docs"/"workbench-geometry-evidence"
    dest.mkdir(exist_ok=True)
    for path in run.glob("workbench-*.png"):
        shutil.copy2(path,dest/path.name)


def main():
    spec=importlib.util.spec_from_file_location("private_filelane_launcher",HERE/"test-folder-focus-isolated.py")
    launcher=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)
    launcher.fixture=fixture
    launcher.fingerprints=fingerprints
    launcher.exercise=exercise
    with_marquee="--with-marquee" in sys.argv[1:]
    marquee=None
    if with_marquee:
        mar_spec=importlib.util.spec_from_file_location("private_file_marquee_test",HERE/"test-file-marquee-isolated.py")
        marquee=importlib.util.module_from_spec(mar_spec)
        mar_spec.loader.exec_module(marquee)
        def combined_fixture(out):
            wb_record,_=fixture(out)
            mq_record,_=marquee.fixture(out)
            return {"workbench":wb_record,"marquee":mq_record},out.resolve()
        def combined_fingerprints(root):
            return {"workbench":fingerprints(root/"fixtures"),
                    "marquee":marquee.fingerprints(root/"marquee-fixtures")}
        async def combined_exercise(page,out,record):
            failures=[]
            for label,exercise_fn in (("workbench",exercise),("marquee",marquee.exercise)):
                try:
                    await exercise_fn(page,out,record[label])
                except Exception as exc:
                    print("NATIVE CASE FAILED",label,repr(exc),flush=True)
                    await page.screenshot(path=out/f"{label}-diagnostic.png")
                    failures.append(f"{label}: {exc!r}")
            if failures:
                raise AssertionError("; ".join(failures))
        launcher.fixture=combined_fixture
        launcher.fingerprints=combined_fingerprints
        launcher.exercise=combined_exercise
    launcher.PASS_MESSAGE="PASS native geometry; synthetic original path/hash integrity"
    asyncio.run(launcher.main())
    if RUN is not None:
        save_evidence(RUN)
        if marquee is not None:marquee.save_evidence(RUN)
        if RUN.parent!=Path(tempfile.gettempdir()).resolve() or not RUN.name.startswith("filelane-focus-acceptance-"):
            raise RuntimeError("Refusing cleanup outside private TEMP fixture")
        for _ in range(30):
            try:
                shutil.rmtree(RUN)
                print("Private fixture removed",flush=True)
                break
            except PermissionError:
                time.sleep(.5)
        else:
            print("Private fixture retained:",RUN,flush=True)


if __name__=="__main__":
    main()
