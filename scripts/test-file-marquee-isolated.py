"""Windows real file marquee + browser blank double-click navigation acceptance.

Only an independent synthetic workspace/temporary profile is used. Uses the
same native app and real pointer actions; no original file is copied or moved.
"""
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import tempfile
import time

from playwright.async_api import expect

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent
RUN=None


def folder(id_,title,path,x,y,w,h):
    return dict(id=id_,kind="folder",title=title,sourcePath=str(path),archiveSource=None,
        mimeType=None,position=dict(x=x,y=y),size=dict(width=w,height=h),
        rotation=0,zIndex=1,parentGroupId=None,displayUrl=None,loadedLod="lod0",
        metadata=dict(viewMode="grid",lazyDirectory=True,sizePolicy="manual",
                      collapsed=True,folderGridTileSize=104,workingOpen=False))


def fixture(out):
    global RUN
    RUN=out.resolve()
    sources=RUN/"marquee-fixtures"
    root=sources/"项目"
    parent=root/"浏览测试"
    left=parent/"选择目录"
    right=root/"独立右侧"
    managed=root/"主容器文件夹"
    free=root/"自由文件夹"
    for p in (left,right,managed,free):
        p.mkdir(parents=True,exist_ok=True)
    for p in (left,managed,free):
        for n in range(1,7):
            (p/f"合成文件-{n:02}.txt").write_text(f"{p.name} synthetic {n}",encoding="utf8")
    (parent/"父目录标记.txt").write_text("synthetic parent",encoding="utf8")
    (right/"右栏标记.txt").write_text("synthetic right",encoding="utf8")
    (root/".filelane").mkdir()
    items=[folder("managed","主容器文件夹",managed,0,0,470,440),
           folder("free","自由文件夹",free,550,0,420,440)]
    doc=dict(version=1,name="合成框选验收",rootPath=str(root),
        viewport=dict(x=50,y=90,zoom=.65,width=754,height=668,
            bounds=dict(minX=-50/.65,minY=-90/.65,maxX=704/.65,maxY=578/.65)),
        items=items,relations=[],savedAt="2026-01-01T00:00:00Z",
        extensions={"feature-folder-workbench":dict(version=1,width=470,height=440,
            root=dict(kind="folder",id="managed",path=str(managed),view=dict(thumbnailSize=104,viewMode="grid")),
            closed={},returns={})})
    file=root/".filelane/project.json"
    file.write_text(json.dumps(doc,ensure_ascii=False),encoding="utf8")
    record=dict(id="synthetic-file-marquee",name=doc["name"],rootPath=str(root),workspaceFilePath=str(file),
        createdAt=doc["savedAt"],lastOpenedAt=doc["savedAt"])
    return dict(project=record,parent=parent,left=left,right=right,managed=managed,free=free),sources


def fingerprints(directory):
    return {str(p.relative_to(directory)):hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob("*.txt")
            if p.is_file() and ".filelane" not in p.relative_to(directory).parts}


async def plan_drag(view,item_selector,need,exclude=None):
    """Pick a real blank screen point and a rectangle intersecting exactly N
    actual rendered cards; never fake a React handler or assume fixed DPI."""
    plan=await view.evaluate("""(e,{sel,need,exclude})=>{
      const v=e.getBoundingClientRect();
      const items=Array.from(e.querySelectorAll(sel)).map(el=>{const r=el.getBoundingClientRect();
        return {key:el.dataset.marqueeKey||el.dataset.gridKey||'',l:r.left,t:r.top,r:r.right,b:r.bottom}}).
        filter(r=>r.key&&r.r>v.left&&r.l<v.right&&r.b>v.top&&r.t<v.bottom&&r.r-r.l>10&&r.b-r.t>10);
      const blank=(x,y)=>{const hit=document.elementFromPoint(x,y);
        return hit&&e.contains(hit)&&!hit.closest(sel+',button,input,textarea,select,a,[role="button"],[role="separator"],[role="slider"]')};
      const starts=[];
      for(let y=v.top+8;y<v.bottom-15;y+=7)
        for(let x=v.left+8;x<v.right-15;x+=7)if(blank(x,y))starts.push([x,y]);
      const ends=items.flatMap(r=>[[r.l+(r.r-r.l)*.25,r.t+(r.b-r.t)*.25],
        [r.l+(r.r-r.l)*.75,r.t+(r.b-r.t)*.25],
        [r.l+(r.r-r.l)*.25,r.t+(r.b-r.t)*.75],
        [r.l+(r.r-r.l)*.75,r.t+(r.b-r.t)*.75]]);
      for(const [sx,sy] of starts)for(const [tx,ty] of ends){
        if(Math.abs(tx-sx)<12||Math.abs(ty-sy)<12||tx<v.left+8||tx>v.right-15||ty<v.top+8||ty>v.bottom-15)continue;
        const l=Math.min(sx,tx),r=Math.max(sx,tx),t=Math.min(sy,ty),b=Math.max(sy,ty);
        const hit=items.filter(i=>Math.min(i.r,r)>Math.max(i.l,l)&&Math.min(i.b,b)>Math.max(i.t,t));
        if(hit.length===need&&hit.every(i=>!exclude.includes(i.key))&&
           hit.every(i=>(Math.min(i.r,r)-Math.max(i.l,l))*(Math.min(i.b,b)-Math.max(i.t,t))>40))
          return {start:[sx,sy],end:[tx,ty],keys:hit.map(i=>i.key)};
      } return null;
    }""",{"sel":item_selector,"need":need,"exclude":list(exclude or [])})
    assert plan,f"could not locate real user-selectable blank/rectangle for {view}"
    return plan


async def blank_point(view,item_selector):
    point=await view.evaluate("""(e,sel)=>{const r=e.getBoundingClientRect();
      for(let y=r.bottom-18;y>r.top+10;y-=10)for(let x=r.left+12;x<r.right-18;x+=10){
        const h=document.elementFromPoint(x,y);
        if(h&&e.contains(h)&&!h.closest(sel+',button,input,textarea,select,a,[role="button"],[role="separator"]'))return [x,y];
      }return null}""",item_selector)
    assert point,"no actual blank surface"
    return point


async def browser_content_screenshot(page,browser,path):
    center=await browser.locator(".fl-bw-center").first.bounding_box()
    toolbar=await browser.locator(".fl-fb-toolbar").first.bounding_box()
    if not center or not toolbar:raise AssertionError("No central browser content to capture")
    top=max(center["y"],toolbar["y"])
    # Crop actual screenshot below the path/address row and outside all sidebars.
    await page.screenshot(path=path,clip={"x":center["x"],"y":top,
        "width":center["width"],"height":center["y"]+center["height"]-top})


async def gesture(page,plan,modifier=None,cancel=False,screenshot=None,capture=None):
    if modifier:await page.keyboard.down(modifier)
    await page.mouse.move(*plan["start"])
    await page.mouse.down()
    try:
        await page.mouse.move(*plan["end"],steps=12)
        await expect(page.locator('[data-marquee-overlay="true"]')).to_be_visible(timeout=3000)
        if screenshot:
            if callable(capture):await capture(screenshot)
            else:await (capture if capture is not None else page).screenshot(path=screenshot)
        if cancel:await page.keyboard.press("Escape")
    finally:
        await page.mouse.up()
        if modifier:await page.keyboard.up(modifier)
    await expect(page.locator('[data-marquee-overlay="true"]')).to_have_count(0)


async def selected(view,selector,state):
    return set(await view.locator(selector).evaluate_all("""(els,state)=>els.filter(e=>
       state==='browser'?e.classList.contains('is-selected'):e.getAttribute('aria-selected')==='true')
       .map(e=>e.dataset.marqueeKey||e.dataset.gridKey)""",state))


async def wait_selected(view,selector,state,want):
    for _ in range(40):
        got=await selected(view,selector,state)
        if got==set(want):return
        await asyncio.sleep(.075)
    raise AssertionError(f"real selection mismatch: {got} vs {set(want)}")


def full_marker(pane,name):
    # Accessible full filename is stable even when the visible label is width-fitted.
    return pane.locator(f'[aria-label="{name}"]').or_(pane.get_by_text(name,exact=True)).first


async def navigate(page,pane,path,marker):
    await pane.locator(".fl-fb-scroll").focus()
    await page.keyboard.press("Control+l")
    address=pane.get_by_label("地址栏路径")
    if not await address.is_visible():
        crumb=pane.locator(".fl-fb-crumb-box").first
        r=await crumb.bounding_box()
        await crumb.click(position={"x":r["width"]-6,"y":r["height"]/2})
    await expect(address).to_be_visible(timeout=8000)
    await address.fill(str(path));await address.press("Enter")
    await pane.get_by_role("button",name="网格",exact=True).click()
    await expect(full_marker(pane,marker)).to_be_visible(timeout=20000)


async def browser_case(page,out,record):
    await page.get_by_role("button",name="浏览",exact=True).first.click(timeout=30000)
    browser=page.get_by_test_id("browser-workspace")
    await expect(browser).to_be_visible()
    await browser.get_by_role("button",name="双栏",exact=True).click()
    panes=browser.locator(".fl-bw-pane")
    await expect(panes).to_have_count(2)
    left,right=panes.nth(0),panes.nth(1)
    await navigate(page,left,record["left"],"合成文件-01.txt")
    await navigate(page,right,record["right"],"右栏标记.txt")
    lview=left.locator(".fl-fb-scroll")
    rview=right.locator(".fl-fb-scroll")
    sel=".fl-fb-card[data-marquee-key]"
    plan=await plan_drag(lview,sel,2)
    await gesture(page,plan,screenshot=out/"marquee-01-browser-drag.png",capture=lambda p:browser_content_screenshot(page,browser,p))
    await wait_selected(lview,sel,"browser",plan["keys"])
    assert not await selected(rview,sel,"browser")
    await expect(full_marker(left,"合成文件-01.txt")).to_be_visible()
    add=await plan_drag(lview,sel,1,exclude=plan["keys"])
    await gesture(page,add,modifier="Control")
    union=set(plan["keys"])|set(add["keys"])
    await wait_selected(lview,sel,"browser",union)
    replace=await plan_drag(lview,sel,1,exclude=union)
    await gesture(page,replace,cancel=True)
    await wait_selected(lview,sel,"browser",union)
    await browser_content_screenshot(page,browser,out/"marquee-02-browser-selection-sibling.png")

    # Real empty-space double click moves only this pane to its actual parent.
    await page.wait_for_timeout(600)
    blank=await blank_point(lview,sel)
    await page.mouse.dblclick(*blank,delay=90)
    await expect(full_marker(left,"父目录标记.txt")).to_be_visible(timeout=15000)
    await expect(full_marker(right,"右栏标记.txt")).to_be_visible()
    await expect(full_marker(left,"合成文件-01.txt")).to_have_count(0)
    await browser_content_screenshot(page,browser,out/"marquee-03-browser-parent-other-unchanged.png")
    # An ordinary directory-item double click must still activate the item.
    await left.locator('.fl-fb-card[data-marquee-key$="选择目录"]').dblclick()
    await expect(full_marker(left,"合成文件-01.txt")).to_be_visible(timeout=15000)
    await expect(full_marker(right,"右栏标记.txt")).to_be_visible()
    print("NATIVE browser marquee: actual two files, Ctrl-add, Escape-cancel, blank dblclick parent, item dblclick child, independent right pane",flush=True)


def document(record):
    p=Path(record["workspaceFilePath"])
    v2=Path(str(p)+".v2")
    return json.loads((v2 if v2.exists() else p).read_text(encoding="utf8"))


def pose(doc,id_):
    i=next(v for v in doc["items"] if v["id"]==id_)
    return (i["position"],i["size"])


async def camera(page):
    return await page.locator(".react-flow__viewport").evaluate("e=>getComputedStyle(e).transform")


async def canvas_case(page,out,record):
    p=record["project"]
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",p)
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_label("工作空间").get_by_role("button",name="项目",exact=True).click(timeout=30000)
    await page.locator(".fl-project-home").get_by_text(p["name"],exact=True).first.click()
    await page.get_by_test_id("workbench-root").wait_for(timeout=30000)
    await page.wait_for_timeout(500)
    before=document(p)
    cam=await camera(page)
    sel="[data-grid-key]"
    for id_ in ("managed","free"):
        node=page.locator(f'.react-flow__node[data-id="{id_}"]')
        view=node.locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
        await expect(view).to_be_visible(timeout=15000)
        plan=await plan_drag(view,sel,2)
        await gesture(page,plan,screenshot=out/f"marquee-04-{id_}-drag.png")
        await wait_selected(view,sel,"folder",plan["keys"])
        await page.wait_for_timeout(450)
        current=document(p)
        assert pose(current,"managed")==pose(before,"managed") and pose(current,"free")==pose(before,"free")
        assert await camera(page)==cam
        await page.screenshot(path=out/f"marquee-05-{id_}-selected.png")
    # The old blank-node move is intentionally replaced, but dragging the
    # independent ordinary folder header still moves the canvas node.
    free_node=page.locator('.react-flow__node[data-id="free"]')
    hdr=free_node.locator(".fl-rf-folder-header .fl-rf-folder-title").first
    r=await hdr.bounding_box()
    sx,sy=r["x"]+r["width"]/2,r["y"]+r["height"]/2
    hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('.react-flow__node')?.dataset.id",[sx,sy])
    assert hit=="free",hit
    await page.mouse.move(sx,sy)
    await page.mouse.down()
    try:await page.mouse.move(sx,sy+45,steps=12)
    finally:await page.mouse.up()
    for _ in range(60):
        after=document(p)
        if pose(after,"free")[0]!=pose(before,"free")[0]:break
        await page.wait_for_timeout(150)
    assert pose(after,"free")[0]!=pose(before,"free")[0] and pose(after,"free")[1]==pose(before,"free")[1]
    assert pose(after,"managed")==pose(before,"managed") and await camera(page)==cam
    await page.screenshot(path=out/"marquee-06-header-moves-node.png")
    print("NATIVE canvas marquee: managed and ordinary FolderNode real blank rectangle, files selected, no node movement or camera changes; header move retained",flush=True)


async def exercise(page,out,record):
    if "--canvas-only" not in sys.argv[1:]:
        await browser_case(page,out,record)
    await canvas_case(page,out,record)


def save_evidence(run):
    dest=HERE.parent/"docs"/"file-marquee-evidence"
    dest.mkdir(exist_ok=True)
    for p in run.glob("marquee-*.png"):shutil.copy2(p,dest/p.name)


def main():
    spec=importlib.util.spec_from_file_location("private_filelane_launcher",HERE/"test-folder-focus-isolated.py")
    launcher=importlib.util.module_from_spec(spec);spec.loader.exec_module(launcher)
    launcher.fixture=fixture;launcher.fingerprints=fingerprints;launcher.exercise=exercise
    launcher.PASS_MESSAGE="PASS native browser/folder marquee and independent navigation; exact synthetic file hashes"
    asyncio.run(launcher.main())
    if RUN is not None:
        save_evidence(RUN)
        if RUN.parent!=Path(tempfile.gettempdir()).resolve() or not RUN.name.startswith("filelane-focus-acceptance-"):
            raise RuntimeError("Refusing cleanup outside unique fixture")
        for _ in range(30):
            try:shutil.rmtree(RUN);break
            except PermissionError:time.sleep(.5)
        else:print("Private fixture retained:",RUN,flush=True)


if __name__=="__main__": main()
