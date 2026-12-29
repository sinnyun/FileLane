"""Targeted native Windows acceptance: workbench relations, grid interaction, UX and hierarchy.

From FileLane root: python scripts/test-folder-workbench-expanded-isolated.py
Optional --case ui,relations,grid,hierarchy (comma-separated) for narrow reruns.
The launcher refuses an existing normal FileLane or Rust build; uses isolated Tauri,
WebView2, cache and two synthetic projects. Only the explicit test file transfers,
renames and moves in TEMP are permitted. Every other path/hash must stay unchanged.
"""
from __future__ import annotations
import argparse
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
sys.dont_write_bytecode = True

from playwright.async_api import expect

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("isolated_filelane", HERE/"test-folder-focus-isolated.py")
launcher=importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
FIXTURE={}
EXPECTED={}
KEY="feature-folder-workbench"
STAMP="2026-01-01T00:00:00Z"
PNG=bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082")
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("--case",default="ui,relations,grid,hierarchy",
                    help="Comma separated subset: ui,relations,grid,hierarchy,relation-panel,highlight,focus,gap,thumbs")
parser.add_argument("--private-target",type=Path,default=None,help="Explicit independent copied Cargo target prepared for a concurrent normal user app")
parser.add_argument("--resume-dir",type=Path,default=None,help="Resume a previous synthetic test run, using its private config/cache")
args=parser.parse_args()
CASES=set(args.case.split(","))
if not CASES or not CASES<={"ui","relations","grid","hierarchy","relation-panel","highlight","focus","gap","thumbs"}:
    parser.error("unknown case")

def source_rel(p):
    return Path(p).resolve().relative_to(FIXTURE["files"].resolve()).as_posix()

def fingerprints(directory):
    return {p.relative_to(directory).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob("*") if p.is_file() and ".filelane" not in p.parts}

def source_check(label):
    after=fingerprints(FIXTURE["files"])
    missing=set(EXPECTED)-set(after);added=set(after)-set(EXPECTED)
    changed={path for path in EXPECTED.keys()&after.keys() if EXPECTED[path]!=after[path]}
    assert not missing and not added and not changed, f"{label}: missing {missing}, added {added}, changed {changed}"
    print("FILE CHECK",label,len(after),"paths/hashes match exact expectation",flush=True)

def expected_transfer(src,dst,move=False):
    old,new=source_rel(src),source_rel(dst)
    assert old in EXPECTED and new not in EXPECTED
    EXPECTED[new]=EXPECTED[old]
    if move:del EXPECTED[old]

def expected_subtree_move(src,dst):
    old,new=source_rel(src).rstrip("/"),source_rel(dst).rstrip("/")
    paths=[p for p in EXPECTED if p==old or p.startswith(old+"/")]
    assert paths
    replacements={new+p[len(old):]:EXPECTED[p] for p in paths}
    assert not set(replacements)&set(EXPECTED)
    for p in paths:del EXPECTED[p]
    EXPECTED.update(replacements)

def verify_source_files(before,after):
    assert after==EXPECTED
    print("FINAL SOURCE CHECK",len(before),"initial /",len(after),"final; explicit test deltas only",flush=True)

def asset(path,content):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_bytes(content if isinstance(content,bytes) else content.encode("utf-8"))

def pane(id_,path):
    return dict(kind="folder",id=id_,path=str(path))

def split(id_,axis,cut,first,second):
    return dict(kind="split",id=id_,axis=axis,cut=cut,first=first,second=second)

def folder_node(id_,name,path,x,y,w,h):
    return dict(id=id_,kind="folder",title=name,sourcePath=str(path),archiveSource=None,mimeType=None,
                position=dict(x=x,y=y),size=dict(width=w,height=h),rotation=0,zIndex=1,parentGroupId=None,
                displayUrl=None,loadedLod="lod0",metadata=dict(viewMode="grid",lazyDirectory=True,sizePolicy="manual",collapsed=True))

def make_record(root,name,key,items,layout,relations):
    (root/".filelane").mkdir(parents=True)
    zoom=.44 if key=="expanded-primary" else .62
    d=dict(version=1,name=name,rootPath=str(root),
           viewport=dict(x=60,y=100,zoom=zoom,width=754,height=668,
                         bounds=dict(minX=-60/zoom,minY=-100/zoom,maxX=694/zoom,maxY=568/zoom)),
           items=items,relations=relations,savedAt=STAMP,
           extensions={KEY:layout})
    file=root/".filelane/project.json"
    file.write_text(json.dumps(d),encoding="utf-8")
    return dict(id=key,name=name,rootPath=str(root),workspaceFilePath=str(file),createdAt=STAMP,lastOpenedAt=STAMP)

def fixture(out):
    out=out.resolve()
    files=out/"projects"
    if args.resume_dir is not None:
        def existing(root,key):
            path=root/".filelane/project.json"
            data=json.loads(path.read_text(encoding="utf8"))
            if data["name"] not in ("合成跨区项目","合成独立项目"):
                raise RuntimeError("Refusing non-synthetic project")
            return dict(id=key,name=data["name"],rootPath=str(root),workspaceFilePath=str(path),createdAt=STAMP,lastOpenedAt=STAMP)
        first=files/"first";second=files/"other"
        a=first/"设计A";b=first/"制作B";c=second/"素材C"
        primary=existing(first,"expanded-primary");secondary=existing(second,"expanded-secondary")
        FIXTURE.update(files=files,a=a,b=b,c=c,hist=a/"历史版本",deep=a/"历史版本/二级历史",backup=a/"修改备份",primary=primary,secondary=secondary)
        expected_path=out/"source-current.json"
        EXPECTED.update(json.loads((expected_path if expected_path.exists() else out/"source-baseline.json").read_text(encoding="utf8")))
        if fingerprints(files)!=EXPECTED:raise RuntimeError("Refusing to resume inconsistent synthetic file state")
        return primary,files
    first=files/"first"
    second=files/"other"
    a=first/"设计A";b=first/"制作B";c=second/"素材C"
    hist=a/"历史版本";deep=hist/"二级历史";backup=a/"修改备份"
    for i in range(1,7):asset(a/f"{i:02}-choice.txt",f"choice {i}")
    for name,value in {"10-copy-a.txt":"copy A","11-copy-b.txt":"copy B","12-move-a.txt":"move A",
                       "13-move-b.txt":"move B","14-cancel.txt":"cancel source","关系源.txt":"A relation source","同名.txt":"A original"}.items():
        asset(a/name,value)
    asset(hist/"历史关联.txt","historical relation source")
    asset(hist/"同名.txt","history original")
    asset(deep/"同名.txt","second-level original")
    asset(backup/"备份.txt","backup")
    asset(b/"00-target.txt","B relation target")
    for i in range(1,88):asset(b/f"{i:02}-filler.txt",f"B filler {i}")
    asset(b/"zz-late-target.txt","virtualized B target")
    asset(c/"00-external-target.txt","C external target")
    asset(c/"同名.txt","external same name")
    for p in (a/"设计稿.png",hist/"设计稿.png",deep/"设计稿.png",c/"素材.png"):asset(p,PNG)
    ap=pane("A",a);hp=pane("H",hist)
    hp["nested"]=split("history-divider","x",310,{"kind":"body"},pane("D",deep))
    ap["nested"]=split("a-history-divider","y",380,{"kind":"body"},hp)
    tree=split("root-divider","x",620,ap,split("bc-divider","x",450,pane("B",b),pane("C",c)))
    items=[folder_node("A","设计A",a,0,0,620,380),
           folder_node("H","历史版本",hist,0,380,310,380),
           folder_node("D","二级历史",deep,310,380,310,380),
           folder_node("B","制作B",b,620,0,450,760),
           folder_node("C","素材C",c,1070,0,530,760)]
    note=dict(id="free",kind="note",title="独立自由节点",sourcePath=None,archiveSource=None,mimeType=None,
              position=dict(x=-230,y=120),size=dict(width=180,height=120),rotation=0,zIndex=2,parentGroupId=None,
              displayUrl=None,loadedLod="lod0",metadata=dict(content="Preserve this unrelated node."))
    items.append(note)
    rel=dict(id="original-canvas-relation",sourceId="A",targetId="free",kind="reference",label="existing canvas relation")
    l=dict(version=1,width=1600,height=760,root=tree,closed={},returns={})
    l2=dict(version=1,width=960,height=640,root=pane("C",c),closed={},returns={})
    primary=make_record(first,"合成跨区项目","expanded-primary",items,l,[rel])
    secondary=make_record(second,"合成独立项目","expanded-secondary",
                          [folder_node("C","素材C",c,0,0,960,640)],l2,[])
    FIXTURE.update(files=files,a=a,b=b,c=c,hist=hist,deep=deep,backup=backup,primary=primary,secondary=secondary)
    EXPECTED.update(fingerprints(files))
    (out/"source-baseline.json").write_text(json.dumps(EXPECTED,ensure_ascii=False,indent=2),encoding="utf-8")
    return primary,files

def document(record=None):
    record=record or FIXTURE["primary"]
    old=Path(record["workspaceFilePath"])
    v2=Path(str(old)+".v2")
    return json.loads((v2 if v2.exists() else old).read_text(encoding="utf-8"))

def layout(doc):return doc["extensions"][KEY]
def folders(tree):
    if not tree:return []
    if tree["kind"]=="folder":return [tree]+folders(tree.get("nested"))
    if tree["kind"]=="split":return folders(tree["first"])+folders(tree["second"])
    return []
def pane_info(doc,id_):
    return next((p for p in folders(layout(doc)["root"]) if p["id"]==id_),None)
def positions(doc):
    return {item["id"]:(item["position"],item["size"]) for item in doc["items"]}
def graph(doc):
    return doc.get("objectGraph") or {"paths":{},"links":[]}
def canonical(p):
    return str(Path(p).resolve()).replace("\\","/").lower()
def edges(doc):
    g=graph(doc)
    return [(canonical(g["paths"][e["from"]]),canonical(g["paths"][e["to"]]),e["type"]) for e in g["links"]]

async def stable_camera(page):
    return await page.evaluate("""()=>new Promise((resolve,reject)=>{
      let last='',since=performance.now(),start=since;
      function frame(now){const el=document.querySelector('.react-flow__viewport');
        if(!el||now-start>20000){reject(Error('canvas unavailable'));return}
        const t=getComputedStyle(el).transform;
        if(t!==last){last=t;since=now}if(now-since>500)resolve(t);else requestAnimationFrame(frame)
      }requestAnimationFrame(frame)
    })""")

async def rect(locator):
    r=await locator.bounding_box()
    assert r,f"no native geometry for {locator}"
    return r
async def point(locator,fx=.5,fy=.5):
    r=await rect(locator);return r["x"]+r["width"]*fx,r["y"]+r["height"]*fy
async def drag(page,source,target,cancel=False,during=None):
    source=await point(source) if hasattr(source,"bounding_box") else source
    target=await point(target) if hasattr(target,"bounding_box") else target
    await page.mouse.move(*source);await page.mouse.down()
    try:
        await page.mouse.move(*target,steps=14)
        if during:await during()
        if cancel:await page.keyboard.press("Escape")
    finally:await page.mouse.up()
async def persisted(page,condition,record=None,seconds=15):
    deadline=asyncio.get_running_loop().time()+seconds
    last=None
    while asyncio.get_running_loop().time()<deadline:
        try:
            last=document(record)
            if condition(last):return last
        except (FileNotFoundError,json.JSONDecodeError):pass
        await page.wait_for_timeout(160)
    raise AssertionError(f"project state did not persist: {last and { 'name':last['name'],'version':last['version'],'layout':last.get('extensions'),'graph':last.get('objectGraph')}}")

async def open_record(page,record,initial=False):
    if initial:
        await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify(r))",[FIXTURE["primary"],FIXTURE["secondary"]])
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
    tab=page.locator(".fl-ws-tab-proj").filter(has_text=record["name"])
    if await tab.is_visible():await tab.click()
    else:
        home=page.locator(".fl-ws-tab-home")
        if await home.is_visible():await home.click()
        await page.locator(".fl-project-home").get_by_text(record["name"],exact=True).first.click()
    await page.get_by_test_id("workbench-root").wait_for(timeout=30000)
    await stable_camera(page)

async def expose(page,locator,label=None):
    canvas=page.locator(".react-flow")
    for _ in range(9):
        x,y=await point(locator);r=await rect(canvas)
        if r["x"]+12<x<r["x"]+r["width"]-12 and r["y"]+12<y<r["y"]+r["height"]-12:
            hit=await page.evaluate("([x,y])=>{const el=document.elementFromPoint(x,y);const b=el?.closest('button');return {button:b?.getAttribute('aria-label')||b?.innerText.trim(),html:el?.outerHTML.slice(0,200)}}",[x,y])
            if label is None or hit.get("button")==label:
                return x,y
            print("Expose different hit",hit,flush=True)
        await page.locator(".react-flow__controls-zoomout").click();await stable_camera(page)
    raise AssertionError(f"native target remains obscured: {locator}")

async def reveal_tile(page,pane_id,name):
    node=page.locator(f'.react-flow__node[data-id="{pane_id}"]')
    tile=node.locator("[data-wb-file-path]").filter(has_text=re.compile(re.escape(name))).first
    if not await tile.count():
        tile=node.locator(".fl-rf-folder-tile,.fl-rf-folder-list-row").filter(has_text=re.compile(re.escape(name))).first
    grid=node.locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual,.fl-rf-folder-body .fl-rf-folder-list--virtual").first
    for i in range(42):
        if await tile.count():
            # virtual overscan mounts offscreen rows; verify the tile center really lies inside the grid.
            r=await rect(grid);x,y=await point(tile)
            if r["y"]+2<y<r["y"]+r["height"]-2:return tile
        if (await grid.count()==0 or await grid.bounding_box() is None):
            await page.wait_for_timeout(350);continue
        await page.mouse.move(*(await point(grid)));await page.mouse.wheel(0,-9999 if i==0 else 260);await page.wait_for_timeout(180)
    raise AssertionError(f"real virtual grid cannot reveal {pane_id}/{name}")

async def ui_case(page,out):
    root=page.get_by_test_id("workbench-root")
    vp=page.locator(".react-flow__viewport")
    menu=page.locator('[data-workbench-actions="B"]')
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    overview=await vp.get_attribute("data-workbench-detail")
    if overview!="overview":
        for _ in range(7):
            await page.locator(".react-flow__controls-zoomout").click();await stable_camera(page)
            if await vp.get_attribute("data-workbench-detail")=="overview":break
    assert await vp.get_attribute("data-workbench-detail")=="overview"
    low=await vp.evaluate("""v=>{const p=v.querySelector('[data-workbench-pane="B"] .fl-rf-folder-title');
        const m=new DOMMatrix(getComputedStyle(v).transform);const f=parseFloat(getComputedStyle(p).fontSize);
        return {zoom:m.a,logical:f,screen:f*m.a,comp:getComputedStyle(v).getPropertyValue('--fl-wb-ui')}}
    """)
    print("LOW ZOOM title actual CSS",low,flush=True)
    assert low["screen"]>=10
    await page.screenshot(path=out/"01-ui-overview.png")
    before=document()
    await expose(page,menu,"分区操作 制作B");camera=await stable_camera(page);await menu.click()
    opened=page.locator('[data-workbench-menu="B"]')
    await expect(opened).to_be_visible()
    await expect(opened.get_by_role("button",name="移出主容器 制作B",exact=True)).to_be_visible()
    await page.screenshot(path=out/"02-ui-overview-menu.png")
    await page.keyboard.press("Escape")
    await expect(opened).to_have_count(0)
    assert layout(document())==layout(before)
    assert await stable_camera(page)==camera
    # Native keyboard action on the actual divider; changing a split does not zoom or reorder.
    divider=page.get_by_test_id("workbench-divider-root-divider")
    # A vertical/horizontal crossing can obscure the exact midpoint; keyboard test focuses the separator itself.
    await divider.focus()
    camera=await stable_camera(page)
    original=layout(document())["root"]["cut"]
    await page.keyboard.press("ArrowRight")
    grown=await persisted(page,lambda d:layout(d)["root"]["cut"]!=original)
    assert abs(layout(grown)["root"]["cut"]-original-16)<.001
    assert await stable_camera(page)==camera
    await divider.focus()
    await page.keyboard.press("ArrowLeft")
    restored=await persisted(page,lambda d:abs(layout(d)["root"]["cut"]-original)<.001)
    await page.screenshot(path=out/"03-ui-keyboard-divider.png")
    # Explicit user zoom to regular detail; no model changes from passive presentation.
    for _ in range(10):
        if await vp.get_attribute("data-workbench-detail")=="regular":break
        await page.locator(".react-flow__controls-zoomin").click();await stable_camera(page)
    assert await vp.get_attribute("data-workbench-detail")=="regular"
    assert layout(document())==layout(restored)
    await page.screenshot(path=out/"04-ui-regular.png")
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    assert positions(document())["free"]==positions(before)["free"]
    print("UI PASS: actual overview/regular, enlarged low-zoom title, popup Escape, divider keyboard and unchanged camera",flush=True)
async def relations_case(page,out):
    toggle=page.get_by_test_id("workbench-relations-toggle")
    panel=page.get_by_test_id("workbench-relations-panel")
    before=document();original_nodes=positions(before);original_relation=before["relations"]
    a=FIXTURE["a"]/"关系源.txt";b=FIXTURE["b"]/"zz-late-target.txt"
    h=FIXTURE["hist"]/"历史关联.txt";c=FIXTURE["c"]/"00-external-target.txt"
    await toggle.click();await expect(panel).to_be_visible()
    kind=panel.get_by_label("跨区关系类型")
    async def click_card(pane_id,name):
        tile=await reveal_tile(page,pane_id,name)
        hit_target=tile.locator(".fl-rf-folder-tile-thumb,.fl-rf-folder-list-thumb").first
        if not await hit_target.count():hit_target=tile
        x,y=await point(hit_target)
        hit=await page.evaluate("""([x,y])=>{const el=document.elementFromPoint(x,y);
          const t=el?.closest('[data-wb-file-path]');
          return {path:t?.getAttribute('data-wb-file-path'),pane:t?.getAttribute('data-wb-file-pane')}}
        """,[x,y])
        print("RELATION card hit",pane_id,name,hit,flush=True)
        assert hit.get("pane")==pane_id and name in (hit.get("path") or "")
        await page.mouse.click(x,y)
        return tile
    async def reset():
        button=panel.get_by_role("button",name="取消选择",exact=True)
        if await button.is_visible() and await button.is_enabled():await button.click()
    async def create_by_click(src_pane,src_name,dst_pane,dst_name,type_):
        await reset()
        await click_card(src_pane,src_name);await click_card(dst_pane,dst_name)
        await kind.select_option(type_)
        button=panel.get_by_role("button",name="建立关系",exact=True)
        if await button.is_enabled():await button.click()
    if edges(before)==[(canonical(b),canonical(a),"spec")]:
        edge_id=graph(before)["links"][0]["id"]
        print("RESUME previously proved relation create/duplicate/edit and lazy locate",flush=True)
    elif not graph(before)["links"]:
        await create_by_click("A",a.name,"B",b.name,"uses")
        one=await persisted(page,lambda d:len(graph(d)["links"])==1)
        assert edges(one)==[(canonical(a),canonical(b),"uses")]
        assert positions(one)==original_nodes and one["relations"]==original_relation
        edge=graph(one)["links"][0];edge_id=edge["id"]
        assert len(graph(one)["paths"])==2
        await expect(page.locator("[data-wb-relation-edge]").first).to_be_visible(timeout=10000)
        await page.screenshot(path=out/"05-relations-visible.png")
        # A second identical attempt must keep both IDs and the one semantic record.
        await create_by_click("A",a.name,"B",b.name,"uses")
        await page.wait_for_timeout(1300)
        duplicate=document()
        assert len(graph(duplicate)["links"])==1 and graph(duplicate)["links"][0]["id"]==edge_id
        assert len(graph(duplicate)["paths"])==2
        await panel.locator("[data-wb-relation-id]").first.click()
        await kind.select_option("spec")
        await panel.get_by_label("关系备注").fill("合成编辑备注")
        await panel.get_by_role("button",name="交换起终点",exact=True).click()
        await panel.get_by_role("button",name="保存关系",exact=True).click()
        edited=await persisted(page,lambda d:edges(d)==[(canonical(b),canonical(a),"spec")])
        assert graph(edited)["links"][0]["id"]==edge_id
        assert graph(edited)["links"][0]["label"]=="合成编辑备注"
        # The B endpoint is scrolled offscreen. Locate must actually bring the lazy
        # target into the original pane, not create a standalone file node.
        bgrid=page.locator('.react-flow__node[data-id="B"] .fl-rf-folder-body .fl-rf-folder-grid--virtual')
        await page.mouse.move(*(await point(bgrid)));await page.mouse.wheel(0,-9999)
        await page.wait_for_timeout(300)
        assert await bgrid.evaluate("(el)=>el.scrollTop")<100
        await panel.get_by_role("button",name="定位起点",exact=True).click()
        located=page.locator('[data-wb-file-pane="B"]').filter(has_text=b.name).first
        await expect(located).to_be_visible(timeout=15000)
        rr=await rect(bgrid);x,y=await point(located)
        assert rr["y"]<=y<=rr["y"]+rr["height"],"locate must scroll to the real target"
        assert len(document()["items"])==len(before["items"])
        await page.screenshot(path=out/"06-relations-located-lazy.png")
    else:
        raise AssertionError(f"Unexpected resume graph: {edges(before)}")
    # Select relation mode's port and drag it to another pane, then explicitly establish.
    await reset()
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    ht=await reveal_tile(page,"H",h.name)
    target=FIXTURE["b"]/"00-target.txt"
    ct=await reveal_tile(page,"B",target.name)
    await ht.hover()
    port=page.get_by_role("button",name="关联端口 "+h.name,exact=True)
    await expect(port).to_be_visible(timeout=5000)
    x,y=await point(ct)
    hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-wb-file-pane]')?.dataset.wbFilePane",[x,y])
    print("PORT target hit",hit,x,y,flush=True)
    assert hit=="B"
    await drag(page,port,ct)
    await kind.select_option("uses")
    await panel.get_by_role("button",name="建立关系",exact=True).click(timeout=6000)
    port_doc=await persisted(page,lambda d:len(graph(d)["links"])==2)
    assert (canonical(h),canonical(target),"uses") in edges(port_doc)
    await page.screenshot(path=out/"06b-relations-port.png")
    port_edge=next(e for e in graph(port_doc)["links"] if e["id"]!=edge_id)["id"]
    # Select H and pan to unocclude C from the fixed relation overlay.
    await reset();await click_card("H",h.name)
    canvas=await rect(page.locator(".react-flow"))
    for x in (canvas["x"]+canvas["width"]*.43,canvas["x"]+canvas["width"]*.38,canvas["x"]+canvas["width"]*.5):
        y=canvas["y"]+45
        hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.className",[x,y])
        if isinstance(hit,str) and "react-flow__pane" in hit:
            await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-210,y,steps=12);await page.mouse.up();break
    await stable_camera(page)
    await click_card("C",c.name)
    await kind.select_option("uses")
    await panel.get_by_role("button",name="建立关系",exact=True).click(timeout=6000)
    two=await persisted(page,lambda d:len(graph(d)["links"])==3)
    assert (canonical(h),canonical(c),"uses") in edges(two)
    assert len({canonical(p) for p in graph(two)["paths"].values()})==len(graph(two)["paths"])
    assert positions(two)==original_nodes and two["relations"]==original_relation
    keep=next(e["id"] for e in graph(two)["links"] if e["id"] not in (edge_id,port_edge))
    FIXTURE["remaining_edge_id"]=keep
    # Delete only the edited relation, preserve the other stable edge.
    for deleted in (edge_id,port_edge):
        row=panel.locator(f'[data-wb-relation-id="object-link:{deleted}"]')
        await row.click(timeout=6000)
        await panel.get_by_role("button",name="删除关系",exact=True).click()
        confirm=page.get_by_role("button",name="确认删除",exact=True)
        if await confirm.is_visible():await confirm.click()
        await persisted(page,lambda d:all(e["id"]!=deleted for e in graph(d)["links"]))
    remaining=await persisted(page,lambda d:len(graph(d)["links"])==1)
    assert graph(remaining)["links"][0]["id"]==keep
    assert edges(remaining)==[(canonical(h),canonical(c),"uses")]
    await page.screenshot(path=out/"07-relations-cross-external.png")
    if await panel.is_visible():await toggle.click()
    await open_record(page,FIXTURE["secondary"])
    assert graph(document(FIXTURE["secondary"]))["links"]==[]
    await open_record(page,FIXTURE["primary"])
    assert graph(document())["links"]==graph(remaining)["links"]
    assert document()["relations"]==original_relation and positions(document())==original_nodes
    if await panel.is_visible():await toggle.click()
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    print("RELATIONS PASS: actual create/de-duplicate/edit/reverse/locate virtual/port drag/delete/project isolation, no added nodes",flush=True)
async def grid_case(page,out):
    original=document()
    a,b=FIXTURE["a"],FIXTURE["b"]
    node=lambda id_:page.locator(f'.react-flow__node[data-id="{id_}"]')
    async def chosen(pane_id):
        return await node(pane_id).locator('[data-grid-selected="true"][data-wb-file-path]').evaluate_all("""xs=>xs.map(x=>x.dataset.wbFilePath.replaceAll('\\\\','/').split('/').at(-1)).sort()""")
    async def card(pane_id,name):
        return await reveal_tile(page,pane_id,name)
    async def click(name,modifier=None):
        tile=await card("A",name)
        thumb=tile.locator(".fl-rf-folder-tile-thumb,.fl-rf-folder-list-thumb").first
        if not await thumb.count():thumb=tile
        x,y=await point(thumb)
        if modifier:await page.keyboard.down(modifier)
        try:await page.mouse.click(x,y)
        finally:
            if modifier:await page.keyboard.up(modifier)
        await page.wait_for_timeout(100)
        return tile
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    if (b/"12-move-a.txt").exists() and not (a/"12-move-a.txt").exists():
        print("RESUME previously proved selection/reorder/references/cancel/copy/move",flush=True)
        await page.locator(".react-flow__pane").click(position={"x":260,"y":70})
        source_check("post-transfer saved paths")
        await page.wait_for_timeout(1000)
        await expect(await card("B","12-move-a.txt")).to_be_visible(timeout=12000)
        await page.screenshot(path=out/"13-grid-after-transfer.png")
        return
    await click("01-choice.txt")
    assert await chosen("A")==["01-choice.txt"]
    await click("03-choice.txt","Control")
    assert await chosen("A")==["01-choice.txt","03-choice.txt"]
    await click("05-choice.txt","Shift")
    assert await chosen("A")==["03-choice.txt","04-choice.txt","05-choice.txt"]
    await expect(node("A").get_by_text("已选 3 项",exact=True)).to_be_visible()
    await page.screenshot(path=out/"08-grid-ctrl-shift.png")
    await click("02-choice.txt")
    single=node("A").get_by_role("button",name="拖出原文件",exact=True)
    await expect(single).to_be_visible()
    assert await single.get_attribute("draggable")=="true"
    # Do not actually modify the user's global OS clipboard or begin an OLE drag.
    # The independent native export affordance is observed; external receiving
    # app delivery is covered by the command-level tests, not claimed here.
    await drag(page,await card("A","02-choice.txt"),await card("A","06-choice.txt"))
    def order(doc):
        item=next(i for i in doc["items"] if i["id"]=="A")
        return json.loads(item["metadata"].get("gridItemOrder","[]"))
    reordered=await persisted(page,lambda d:bool(order(d)))
    paths=order(reordered)
    f=lambda name:canonical(a/name)
    assert paths.index(f("02-choice.txt"))+1==paths.index(f("06-choice.txt"))
    assert positions(reordered)==positions(original)
    source_check("in-pane reorder")
    await page.screenshot(path=out/"09-grid-order.png")
    # Selected batch dragged to true canvas blank creates references only.
    await click("03-choice.txt");await click("05-choice.txt","Control")
    assert await chosen("A")==["03-choice.txt","05-choice.txt"]
    canvas=await rect(page.locator(".react-flow"));root=await rect(page.get_by_test_id("workbench-root"))
    target=None
    for x in (canvas["x"]+canvas["width"]*.5,canvas["x"]+canvas["width"]*.25):
        for y in (canvas["y"]+75,root["y"]-24,root["y"]+root["height"]+25):
            if not(canvas["y"]+8<y<canvas["y"]+canvas["height"]-8):continue
            if root["x"]<=x<=root["x"]+root["width"] and root["y"]<=y<=root["y"]+root["height"]:continue
            hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.matches('.react-flow__pane,.react-flow__viewport,.react-flow__renderer')",[x,y])
            if hit:target=(x,y);break
        if target:break
    assert target,"no unobscured canvas blank"
    count=len(document()["items"])
    await drag(page,await card("A","03-choice.txt"),target)
    refs=await persisted(page,lambda d:len(d["items"])==count+2)
    new=[i for i in refs["items"] if i["id"] not in positions(reordered)]
    assert len(new)==2 and {canonical(i["sourcePath"]) for i in new}=={f("03-choice.txt"),f("05-choice.txt")}
    assert all(i["metadata"].get("isRef") is True for i in new)
    assert len({i["id"] for i in refs["items"]})==len(refs["items"])
    assert graph(refs)==graph(reordered)
    source_check("drag canvas only references")
    await page.screenshot(path=out/"10-grid-batch-references.png")
    # The target grid does not move/copy on pointer-up. Explicit choice only.
    modal=page.get_by_role("dialog",name="跨分区文件操作")
    async def select_and_drop(names):
        await click(names[0])
        for name in names[1:]:await click(name,"Control")
        assert await chosen("A")==sorted(names)
        await page.get_by_role("button",name="定位主工作台",exact=True).click()
        await stable_camera(page)
        target=node("B").locator("[data-grid-drop-folder]").locator(".fl-rf-folder-content").first
        tx,ty=await point(target)
        hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-grid-drop-folder]')?.dataset.gridDropFolder",[tx,ty])
        print("GRID transfer actual target",hit,tx,ty,flush=True)
        assert hit=="B"
        await drag(page,await card("A",names[0]),(tx,ty))
        await expect(modal).to_be_visible()
        assert f"{len(names)} 个文件" in await modal.inner_text()
        source_check("before explicit transfer confirmation")
    async def wait_disk(label):
        deadline=asyncio.get_running_loop().time()+25
        while asyncio.get_running_loop().time()<deadline:
            if fingerprints(FIXTURE["files"])==EXPECTED:break
            await page.wait_for_timeout(250)
        source_check(label)
    await select_and_drop(["14-cancel.txt"])
    await modal.get_by_role("button",name="取消",exact=True).click()
    await expect(modal).to_have_count(0)
    source_check("cancel")
    await select_and_drop(["10-copy-a.txt","11-copy-b.txt"])
    await page.screenshot(path=out/"11-grid-copy-confirm.png")
    await modal.get_by_role("button",name="复制到此处",exact=True).click()
    await expect(modal).to_have_count(0)
    for name in ("10-copy-a.txt","11-copy-b.txt"):expected_transfer(a/name,b/name)
    await wait_disk("two native copies")
    await select_and_drop(["12-move-a.txt","13-move-b.txt"])
    await page.screenshot(path=out/"12-grid-move-confirm.png")
    await modal.get_by_role("button",name="移动到此处",exact=True).click()
    await expect(modal).to_have_count(0)
    for name in ("12-move-a.txt","13-move-b.txt"):expected_transfer(a/name,b/name,True)
    await wait_disk("two native moves")
    await expect(await card("B","12-move-a.txt")).to_be_visible()
    assert not (a/"12-move-a.txt").exists()
    await page.screenshot(path=out/"13-grid-after-transfer.png")
    print("GRID PASS: click/Ctrl/Shift, reorder, batch references, Cancel and explicit two real copies/moves; native drag-out affordance visible",flush=True)
async def hierarchy_case(page,out):
    node=lambda id_:page.locator(f'.react-flow__node[data-id="{id_}"]')
    original=document()
    original_ids=set(positions(original));original_relation=original["relations"]
    initial_graph=graph(original)
    if initial_graph["links"] and "remaining_edge_id" not in FIXTURE:
        for e in initial_graph["links"]:
            if canonical(initial_graph["paths"][e["from"]])==canonical(Path(pane_info(original,"H")["path"])/"历史关联.txt"):
                FIXTURE["remaining_edge_id"]=e["id"]
    h=FIXTURE["hist"];d=FIXTURE["deep"];b=FIXTURE["b"]
    def parent_of(tree,id_,owner=None):
        if not tree:return None
        if tree["kind"]=="folder":
            if tree["id"]==id_:return owner
            return parent_of(tree.get("nested"),id_,tree["id"])
        if tree["kind"]=="split":
            for child in (tree["first"],tree["second"]):
                if any(p["id"]==id_ for p in folders(child)):return parent_of(child,id_,owner)
        return None
    async def wait_disk(label):
        deadline=asyncio.get_running_loop().time()+30
        while asyncio.get_running_loop().time()<deadline:
            if fingerprints(FIXTURE["files"])==EXPECTED:break
            await page.wait_for_timeout(250)
        source_check(label)
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    # Create a known canvas history entry before actual disk operations.
    divider=page.get_by_test_id("workbench-divider-root-divider")
    if await divider.count():
        await divider.focus();await page.keyboard.press("ArrowRight")
        await persisted(page,lambda doc:layout(doc)["root"]["cut"]!=layout(original)["root"]["cut"])
    target_name="历史版本-已改名"
    renamed=h.with_name(target_name)
    # Real canvas-node rename dialog with its explicit disk checkbox, never plain metadata rename.
    if renamed.exists() and not h.exists():
        print("RESUME previously proved native rename",flush=True)
        after_rename=document()
    else:
        header=node("H").locator(".fl-rf-folder-header").first
        await expose(page,header)
        x,y=await point(header)
        await page.mouse.click(x,y,button="right")
        menu=page.locator(".fl-context-menu")
        await expect(menu).to_be_visible()
        await menu.get_by_role("menuitem",name=re.compile("重命名")).click()
        dialog=page.get_by_role("dialog",name="重命名节点",exact=True)
        await expect(dialog).to_be_visible()
        await dialog.get_by_label("节点名称").fill(target_name)
        await dialog.get_by_role("checkbox",name="同时重命名磁盘文件").set_checked(True)
        await dialog.get_by_role("button",name="确定",exact=True).click()
        await expect(dialog).to_have_count(0,timeout=15000)
        expected_subtree_move(h,renamed)
        await wait_disk("native folder rename")
        after_rename=await persisted(page,lambda doc:canonical(pane_info(doc,"H")["path"])==canonical(renamed))
    assert canonical(pane_info(after_rename,"D")["path"])==canonical(renamed/"二级历史")
    assert parent_of(layout(after_rename)["root"],"H")=="A"
    assert parent_of(layout(after_rename)["root"],"D")=="H"
    assert set(positions(after_rename))==original_ids and after_rename["relations"]==original_relation
    if initial_graph["links"]:
        keep=FIXTURE.get("remaining_edge_id")
        edge=next(e for e in graph(after_rename)["links"] if e["id"]==keep)
        assert canonical(graph(after_rename)["paths"][edge["from"]])==canonical(renamed/"历史关联.txt")
    await page.screenshot(path=out/"14-hierarchy-renamed.png")
    # Real dual-pane browser move into the already shown B directory. No OS clipboard is used.
    await page.get_by_role("button",name="浏览",exact=True).first.click()
    browser=page.get_by_test_id("browser-workspace")
    await expect(browser).to_be_visible()
    await browser.get_by_role("button",name="双栏",exact=True).click()
    panes=browser.locator(".fl-bw-pane")
    await expect(panes).to_have_count(2)
    left,right=panes.nth(0),panes.nth(1)
    async def navigate(pane,path):
        crumb=pane.locator(".fl-fb-crumb-box").first
        await crumb.click()
        address=pane.get_by_label("地址栏路径")
        await address.fill(str(path));await address.press("Enter")
        await page.wait_for_timeout(220)
    await navigate(left,FIXTURE["a"]);await navigate(right,b)
    await left.get_by_role("button",name="网格",exact=True).click(timeout=6000)
    await left.get_by_text(target_name,exact=True).first.click(timeout=10000)
    await browser.locator("summary").filter(has_text="双栏操作").click()
    await browser.get_by_title("移动到对侧栏",exact=True).click(timeout=6000)
    moved_path=b/target_name
    expected_subtree_move(renamed,moved_path)
    await wait_disk("native dual-pane folder move")
    await page.get_by_role("button",name="项目",exact=True).click()
    moved=await persisted(page,lambda doc:canonical(pane_info(doc,"H")["path"])==canonical(moved_path))
    assert canonical(pane_info(moved,"D")["path"])==canonical(moved_path/"二级历史")
    assert parent_of(layout(moved)["root"],"H")=="B"
    assert parent_of(layout(moved)["root"],"D")=="H"
    assert set(positions(moved))==original_ids and moved["relations"]==original_relation
    if initial_graph["links"]:
        edge=next(e for e in graph(moved)["links"] if e["id"]==FIXTURE["remaining_edge_id"])
        assert canonical(graph(moved)["paths"][edge["from"]])==canonical(moved_path/"历史关联.txt")
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    await page.screenshot(path=out/"15-hierarchy-moved.png")
    # Canvas Undo/Redo must not roll physical disk paths backward or break stable identities.
    undo=page.get_by_role("button",name="撤销",exact=True)
    redo=page.get_by_role("button",name="重做",exact=True)
    if await undo.is_enabled():
        await undo.click();await page.wait_for_timeout(1500)
        undone=document()
        assert canonical(pane_info(undone,"H")["path"])==canonical(moved_path)
        assert canonical(pane_info(undone,"D")["path"])==canonical(moved_path/"二级历史")
        source_check("canvas undo no disk rollback")
        if await redo.is_enabled():
            await redo.click();await page.wait_for_timeout(1500)
            redone=document()
            assert canonical(pane_info(redone,"H")["path"])==canonical(moved_path)
            source_check("canvas redo no disk rollback")
    # An external disappearance has no trustworthy old→new mapping. Keep old C
    # reference and layout, do not guess the sibling name; restore the original
    # path in finally even if the native UI assertion fails.
    c=FIXTURE["c"];offline=c.with_name("素材C-外部暂移")
    source_rel(c);source_rel(offline)
    saved=document();c_before=positions(saved)["C"]
    assert c.is_dir() and not offline.exists()
    c.rename(offline);expected_subtree_move(c,offline)
    try:
        source_check("simulated external temporarily missing")
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_role("button",name="项目",exact=True).click()
        await open_record(page,FIXTURE["primary"])
        missing=node("C").locator("[data-workbench-path-status]")
        await expect(missing).to_be_visible(timeout=30000)
        assert positions(document())["C"]==c_before
        assert canonical(pane_info(document(),"C")["path"])==canonical(c)
        retry=missing.get_by_role("button",name="重新检查路径",exact=True)
        await expose(page,retry,"重新检查路径");await retry.click()
        await expect(missing).to_be_visible(timeout=10000)
        assert canonical(pane_info(document(),"C")["path"])==canonical(c)
        assert all(canonical(path)!=canonical(offline) and not canonical(path).startswith(canonical(offline)+"/") for path in graph(document())["paths"].values())
        await page.screenshot(path=out/"16-hierarchy-external-missing.png")
    finally:
        if offline.is_dir() and not c.exists():
            offline.rename(c);expected_subtree_move(offline,c)
        source_check("external directory restored")
    missing=node("C").locator("[data-workbench-path-status]")
    retry=missing.get_by_role("button",name="重新检查路径",exact=True)
    await expose(page,retry,"重新检查路径");await retry.click()
    await expect(missing).to_have_count(0,timeout=15000)
    await expect(node("C").get_by_text("00-external-target.txt",exact=True)).to_be_visible(timeout=15000)
    assert positions(document())["C"]==c_before
    assert canonical(pane_info(document(),"C")["path"])==canonical(c)
    assert document()["relations"]==original_relation
    await page.screenshot(path=out/"17-hierarchy-retried.png")
    print("HIERARCHY PASS: actual disk rename/move, stable nested IDs/paths, Undo not disk undo, conservative missing and exact retry",flush=True)

async def exercise(page,out,record):
    await open_record(page,record,initial=True)
    root=page.get_by_test_id("workbench-root")
    await expect(root).to_be_visible(timeout=30000)
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await stable_camera(page)
    from filelane_workbench_round2 import create_cases
    round2=create_cases(sys.modules[__name__])
    all_cases={"ui":ui_case,"relations":relations_case,"grid":grid_case,"hierarchy":hierarchy_case,**round2}
    for key in ("ui","relations","grid","relation-panel","hierarchy","gap","highlight","focus","thumbs"):
        case=all_cases[key]
        if key in CASES:
            await case(page,out)
            source_check(key)
            (out/"source-current.json").write_text(json.dumps(EXPECTED,ensure_ascii=False,indent=2),encoding="utf8")
    print("Native expanded cases passed",sorted(CASES),flush=True)

if __name__=="__main__":
    launcher.fixture=fixture
    launcher.fingerprints=fingerprints
    launcher.verify_source_files=verify_source_files
    launcher.exercise=exercise
    launcher.PASS_MESSAGE="PASS: expanded workbench isolated actions and exact synthetic source deltas"
    asyncio.run(launcher.main(args.private_target,args.resume_dir))
