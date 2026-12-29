"""Real backend analysis + project-canvas version group display acceptance.

The grouping is discovered by the production project analysis from three real
synthetic PDFs in a Proposal folder. No pre-made fake groups or user files.
"""
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

from PIL import Image,ImageDraw
from playwright.async_api import expect

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent
RUN=None
VERSIONS=("合成1024-方案v1.0.pdf","合成1024-方案v2.0.pdf","合成1024-方案v3.0.pdf")


def fixture(out):
    global RUN
    RUN=out.resolve()
    sources=RUN/"version-fixtures"
    root=sources/"合成分析项目"
    proposal=root/"导图"
    proposal.mkdir(parents=True)
    for i,name in enumerate(VERSIONS,1):
        img=Image.new("RGB",(200,140),(235-i*7,210+i*5,155+i*5))
        draw=ImageDraw.Draw(img);draw.rectangle((20,20,180,110),outline=(60,80,100),width=3)
        draw.rectangle((35,90-i*5,75,106),fill=(100,i*40,180))
        img.save(proposal/name,"PDF",resolution=96.0)
        stamp=1767000000+i*3600
        os.utime(proposal/name,(stamp,stamp))
    (proposal/"独立文件.txt").write_text("not a version member",encoding="utf8")
    (root/".filelane").mkdir()
    folder=dict(id="versions",kind="folder",title="导图",sourcePath=str(proposal),archiveSource=None,
        mimeType=None,position=dict(x=0,y=0),size=dict(width=720,height=550),rotation=0,zIndex=1,
        parentGroupId=None,displayUrl=None,loadedLod="lod0",metadata=dict(viewMode="grid",lazyDirectory=True,
            collapsed=True,folderGridTileSize=104,sizePolicy="manual",workingOpen=False))
    note=dict(id="independent",kind="note",title="独立节点",sourcePath=None,mimeType=None,
        archiveSource=None,position=dict(x=-200,y=90),size=dict(width=160,height=110),rotation=0,zIndex=1,
        parentGroupId=None,displayUrl=None,loadedLod="lod0",metadata=dict(content="unchanged"))
    intelligence=dict(version=1,enabled=True,foldMode=True,expandedFoldKeys=[],separateMembers=[],
        folderRules=[],overrides=dict(confirmedEdges=[],rejectedEdges=[],materialAliases={},
        fileMaterials={},ignoredMaterials=[],dismissedBranches=[]),deliveries=[])
    doc=dict(version=1,name="合成真实版本组验收",rootPath=str(root),
        viewport=dict(x=100,y=90,zoom=.62,width=754,height=668,
          bounds=dict(minX=-100/.62,minY=-90/.62,maxX=654/.62,maxY=578/.62)),
        items=[folder,note],relations=[],intelligence=intelligence,savedAt="2026-01-01T00:00:00Z",
        extensions={"feature-folder-workbench":dict(version=1,width=720,height=550,
            root=dict(kind="folder",id="versions",path=str(proposal),view=dict(viewMode="grid",thumbnailSize=104)),
            returns={},closed={})})
    path=root/".filelane/project.json"
    path.write_text(json.dumps(doc,ensure_ascii=False),encoding="utf8")
    record=dict(id="version-frame-native",name=doc["name"],rootPath=str(root),workspaceFilePath=str(path),
        createdAt=doc["savedAt"],lastOpenedAt=doc["savedAt"])
    return dict(project=record,root=root,proposal=proposal),sources


def fingerprints(directory):
    return {str(p.relative_to(directory)):hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob("*") if p.is_file() and ".filelane" not in p.relative_to(directory).parts}


def document(record):
    p=Path(record["workspaceFilePath"]);v2=Path(str(p)+".v2")
    return json.loads((v2 if v2.exists() else p).read_text(encoding="utf8"))


def pose(d,id_):
    item=next(x for x in d["items"] if x["id"]==id_)
    return item["position"],item["size"]


async def camera(page):
    return await page.locator(".react-flow__viewport").evaluate("e=>getComputedStyle(e).transform")


async def saved(page,record,condition):
    for _ in range(130):
        try:
            d=document(record)
            if condition(d):return d
        except (OSError,json.JSONDecodeError):pass
        await page.wait_for_timeout(160)
    raise AssertionError("Expected version-display state was not saved")


async def project_open(page,p,initial=False):
    if initial:
        await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",p)
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_label("工作空间").get_by_role("button",name="项目",exact=True).click(timeout=30000)
    tab=page.locator(".fl-ws-tab-proj").filter(has_text=p["name"])
    if await tab.is_visible():await tab.click()
    else:
        await page.locator(".fl-project-home").get_by_text(p["name"],exact=True).first.click()
    await page.get_by_test_id("workbench-root").wait_for(timeout=30000)


async def analyzed(page,record):
    path=record["root"]/".filelane/intelligence-snapshot.json"
    last=None
    for _ in range(240):
        if path.exists():
            try:
                last=json.loads(path.read_text(encoding="utf8"))
                fold=next((x for x in last["folderFolds"] if x["folderRelPath"]=="导图"),None)
                if fold and fold["foldedGroups"]:
                    target={f"导图/{name}" for name in VERSIONS}
                    group=next((g for g in fold["foldedGroups"] if
                        {g["primaryRelPath"],*g["hiddenRelPaths"]}==target),None)
                    if group:
                        edges=[e for e in last["edges"] if e["kind"]=="version" and
                            e["sourceRelPath"] in target and e["targetRelPath"] in target]
                        assert len(edges)>=2,(group,edges)
                        print("REAL backend analysis version paths",group,"edges",len(edges),flush=True)
                        return group
            except (OSError,KeyError,json.JSONDecodeError):pass
        await page.wait_for_timeout(250)
    raise AssertionError(f"Real backend analysis did not group actual PDFs: {last and last.get('folderFolds')}")


async def frame_state(group,expected_sources):
    await expect(group).to_be_visible(timeout=15000)
    cards=group.locator("[data-grid-key]")
    await expect(cards).to_have_count(len(expected_sources))
    paths=set(await cards.evaluate_all("(els)=>els.map(e=>e.dataset.wbFilePath||e.dataset.gridKey)"))
    assert {Path(x).resolve() for x in paths}==expected_sources,paths
    assert await group.locator("[data-version-primary]").count()==1
    state=await group.evaluate("""e=>{const r=e.getBoundingClientRect(), s=getComputedStyle(e),
      cards=Array.from(e.querySelectorAll('[data-grid-key]')).map(c=>{const b=c.getBoundingClientRect();return [b.left,b.top,b.right,b.bottom]});
      return {bounds:[r.left,r.top,r.right,r.bottom],cards,
        border:s.borderTopWidth,style:s.borderTopStyle,outline:s.outlineStyle,shadow:s.boxShadow}}""")
    l,t,r,b=state["bounds"]
    assert all(x[0]>=l-2 and x[1]>=t-2 and x[2]<=r+2 and x[3]<=b+2 for x in state["cards"]),state
    assert (state["border"]!="0px" and state["style"]!="none") or state["outline"]!="none" or ('inset' in state['shadow'] and state['shadow']!='none'),state
    return paths,state


async def blank_canvas(page):
    c=await page.locator(".react-flow").bounding_box()
    r=await page.get_by_test_id("workbench-root").bounding_box()
    for x in (c["x"]+c["width"]*.5,c["x"]+c["width"]*.25,c["x"]+c["width"]*.75):
        for y in (c["y"]+65,r["y"]-20,r["y"]+r["height"]+25):
            if not c["y"]+8<y<c["y"]+c["height"]-8:continue
            if r["x"]<=x<=r["x"]+r["width"] and r["y"]<=y<=r["y"]+r["height"]:continue
            if await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.matches('.react-flow__pane,.react-flow__viewport,.react-flow__renderer')",[x,y]):
                return x,y
    raise AssertionError("No native blank canvas drop target")


async def exercise(page,out,record):
    p=record["project"]
    await project_open(page,p,True)
    backend=await analyzed(page,record)
    node=page.locator('.react-flow__node[data-id="versions"]')
    selector=node.get_by_role("combobox",name="版本显示")
    await expect(selector).to_be_visible(timeout=20000)
    await expect(selector).to_have_value("folded")
    await expect(selector).to_be_enabled()
    expected_sources={(record["proposal"]/name).resolve() for name in VERSIONS}
    version_cards=node.locator("[data-grid-key]").filter(has=page.locator('.fl-middle-ellipsis[aria-label$=".pdf"]'))
    await expect(version_cards).to_have_count(1,timeout=20000)
    init=document(p);cam=await camera(page)
    await page.screenshot(path=out/"version-01-real-folded.png")
    await selector.select_option("framed")
    grouped=node.locator("[data-folder-version-group]").first
    paths,state=await frame_state(grouped,expected_sources)
    expanded=await saved(page,p,lambda d:next(x for x in d["items"] if x["id"]=="versions")["metadata"].get("folderVersionDisplay")=="framed")
    assert pose(expanded,"versions")==pose(init,"versions") and pose(expanded,"independent")==pose(init,"independent")
    assert await camera(page)==cam and expanded["relations"]==init["relations"]
    await page.screenshot(path=out/"version-02-real-framed.png")
    slider=node.get_by_role("slider",name="导图 缩略图大小")
    await slider.focus();await page.keyboard.press("End");await page.wait_for_timeout(600)
    paths2,larger=await frame_state(grouped,expected_sources)
    assert paths2==paths
    await page.screenshot(path=out/"version-03-frame-after-size.png")
    await saved(page,p,lambda d:next(x for x in d["items"] if x["id"]=="versions")["metadata"].get("folderGridTileSize",104)>104)
    await project_open(page,p)
    node=page.locator('.react-flow__node[data-id="versions"]')
    selector=node.get_by_role("combobox",name="版本显示")
    await expect(selector).to_have_value("framed",timeout=15000)
    grouped=node.locator("[data-folder-version-group]").first
    await frame_state(grouped,expected_sources)
    await page.screenshot(path=out/"version-04-persisted-reopen.png")
    # Verify independent real file-card selection and drag out, not a fake stack thumbnail.
    # Return to a compact thumbnail size so each of the three files is actually visible.
    slider=node.get_by_role("slider",name="导图 缩略图大小")
    await slider.focus();await page.keyboard.press("Home")
    for _ in range(12):await page.keyboard.press("ArrowRight")
    await page.wait_for_timeout(500)
    await frame_state(grouped,expected_sources)
    tile=grouped.locator(f'[data-wb-file-path$="{VERSIONS[0]}"]')
    await expect(tile).to_be_visible()
    thumb=tile.locator(".fl-rf-folder-tile-thumb").first
    await thumb.click()
    await expect(tile).to_have_attribute("aria-selected","true")
    second=grouped.locator(f'[data-wb-file-path$="{VERSIONS[1]}"]')
    await page.keyboard.down("Control")
    try:await second.locator(".fl-rf-folder-tile-thumb").first.click()
    finally:await page.keyboard.up("Control")
    await expect(second).to_have_attribute("aria-selected","true")
    await expect(tile).to_have_attribute("aria-selected","true")
    await page.screenshot(path=out/"version-05-independent-selected.png")
    # Toggle the second card off. Drag only the first real member to blank canvas.
    await page.keyboard.down("Control")
    try:await second.locator(".fl-rf-folder-tile-thumb").first.click()
    finally:await page.keyboard.up("Control")
    await expect(second).to_have_attribute("aria-selected","false")
    target=await blank_canvas(page)
    r=await thumb.bounding_box();x,y=r["x"]+r["width"]/2,r["y"]+r["height"]/2
    before=document(p);cam=await camera(page)
    await page.mouse.move(x,y);await page.mouse.down()
    try:await page.mouse.move(*target,steps=18)
    finally:await page.mouse.up()
    expected=(record["proposal"]/VERSIONS[0]).resolve()
    after=await saved(page,p,lambda d:any(i["id"] not in ("versions","independent") and
        i.get("sourcePath") and Path(i["sourcePath"]).resolve()==expected for i in d["items"]))
    assert pose(after,"versions")==pose(before,"versions") and pose(after,"independent")==pose(before,"independent")
    assert await camera(page)==cam
    assert expected.is_file()
    await page.screenshot(path=out/"version-06-member-drag-reference.png")
    print("NATIVE version group: real backend folded 3 PDFs, framed independent 3 real cards with enclosure, size/reopen persistence, individual selection and drag creates reference",flush=True)


def save_evidence(run):
    dest=HERE.parent/"docs"/"version-group-evidence";dest.mkdir(exist_ok=True)
    for path in run.glob("version-*.png"):shutil.copy2(path,dest/path.name)


def main():
    spec=importlib.util.spec_from_file_location("isolated_launcher",HERE/"test-folder-focus-isolated.py")
    launch=importlib.util.module_from_spec(spec);spec.loader.exec_module(launch)
    launch.fixture=fixture;launch.fingerprints=fingerprints;launch.exercise=exercise
    launch.PASS_MESSAGE="PASS native real analysis version group and reference drag, unchanged source paths/hashes"
    asyncio.run(launch.main())
    if RUN:
        save_evidence(RUN)
        if RUN.parent!=Path(tempfile.gettempdir()).resolve() or not RUN.name.startswith("filelane-focus-acceptance-"):
            raise RuntimeError("Refusing cleanup outside unique fixture")
        for _ in range(30):
            try:shutil.rmtree(RUN);break
            except PermissionError:time.sleep(.5)
        else:print("Private version fixture retained:",RUN,flush=True)


if __name__=="__main__":main()
