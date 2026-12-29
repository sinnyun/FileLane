"""Reference a real synthetic browser directory onto the open FileLane canvas.
Runs only in a private Tauri identity, profile, endpoint and optional Cargo target.
No real project, user clipboard, or normal instance is used.
"""
import argparse
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys

from playwright.async_api import expect
sys.dont_write_bytecode = True
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("private_filelane_launcher",HERE/"test-folder-focus-isolated.py")
launcher=importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("--private-target",type=Path,default=None)
parser.add_argument("--resume-dir",type=Path,default=None)
parser.add_argument("--reopen-only",action="store_true",help="Require a prior verified saved fixture; second fresh native process on same profile")
parser.add_argument("--edge-routes",action="store_true",help="Also verify per-project native edge routing and dash controls")
parser.add_argument("--wheel",action="store_true",help="Also verify native wheel routing at small folders, internal overflow, scroll bounds and blank canvas")
parser.add_argument("--edge-only",action="store_true",help="Resume a prior verified synthetic fixture for the native edge test only")
parser.add_argument("--wheel-only",action="store_true",help="Resume a prior verified synthetic fixture for the native wheel test only")
parser.add_argument("--blank-drag",action="store_true",help="Also test file marquee and explicit folder-title dragging")
parser.add_argument("--drag-only",action="store_true",help="Resume a prior verified synthetic fixture for blank-area dragging only")
parser.add_argument("--external-badge",action="store_true",help="Also verify new external-folder distinct visuals, joining workbench, and cold reload")
parser.add_argument("--badge-only",action="store_true",help="Resume the synthetic fixture for external-folder badge verification only")
parser.add_argument("--transparent-divider",action="store_true",help="Also verify transparent but interactive top-level divider hot areas")
parser.add_argument("--divider-only",action="store_true",help="Resume the isolated fixture for transparent divider checks only")
args=parser.parse_args()
if (args.reopen_only or args.edge_only or args.wheel_only or args.drag_only or args.badge_only or args.divider_only) and args.resume_dir is None:parser.error("resume-only modes require --resume-dir")
STAMP="2026-01-01T00:00:00Z"
FIXTURE={}
PNG=bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364000000020001e221bc330000000049454e44ae426082")

def asset(path,content):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_bytes(content if isinstance(content,bytes) else content.encode("utf8"))

def fingerprints(root):
    return {p.relative_to(root).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
            for p in root.rglob("*") if p.is_file() and ".filelane" not in p.parts}

def directory_snapshot(root):
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*")
                  if p.is_dir() and ".filelane" not in p.parts)

def make_project(root,key,title):
    file=root/".filelane/project.json"
    file.parent.mkdir(parents=True,exist_ok=True)
    note=dict(id=key+"-note",kind="note",title=title+" 原有节点",sourcePath=None,
              archiveSource=None,mimeType=None,position=dict(x=40,y=50),
              size=dict(width=180,height=112),rotation=0,zIndex=1,parentGroupId=None,
              displayUrl=None,loadedLod="lod0",metadata=dict(content="Keep this original node."))
    doc=dict(version=1,name=title,rootPath=str(root),
              viewport=dict(x=100,y=100,zoom=.85,width=754,height=668,
                            bounds=dict(minX=-100,minY=-100,maxX=800,maxY=660)),
              items=[note],relations=[],savedAt=STAMP)
    file.write_text(json.dumps(doc,ensure_ascii=False),encoding="utf8")
    return dict(id=key,name=title,rootPath=str(root),workspaceFilePath=str(file),
                createdAt=STAMP,lastOpenedAt=STAMP)

def fixture(out):
    out=out.resolve();root=out/"fixtures"
    ar=root/"project-A";br=root/"project-B";gr=root/"gap-check";external=root/"outside/真实外联B"
    selected=external/"选中子目录"
    existing_free=root/"outside/既有普通外链"
    existing_managed=root/"outside/既有工作台外链"
    existing_managed2=root/"outside/既有工作台外链二"
    internal_folder=ar/"普通内部文件夹"
    wheel_path=root/"outside/滚动测试目录"
    mix_upper=root/"outside/上少下多"
    mix_lower=root/"outside/上多下少"
    if args.resume_dir is None:
        a=make_project(ar,"qa-ref-A","合成目标A")
        b=make_project(br,"qa-ref-B","合成另一项目B")
        g=make_project(gr,"qa-gap-C","合成分隔热区")
        asset(ar/"A-original.txt","A original")
        asset(internal_folder/"ordinary-internal.txt","Ordinary internal project file")
        asset(br/"B-original.txt","B original")
        asset(external/"source-01.txt","Synthetic current directory source one")
        asset(external/"source-02.txt","Synthetic current directory source two")
        asset(external/"image.png",PNG)
        asset(selected/"selected-file.txt","Synthetic explicitly selected child source")
        asset(external/"不选目录/untouched.txt","Synthetic never-selected source")
        asset(existing_free/"old-free-source.txt","Existing free external reference")
        asset(existing_managed/"old-managed-source.txt","Existing workbench external reference")
        for n in range(5):asset(existing_managed2/f"filler-{n}.txt",f"Synthetic related pane filler {n}")
        asset(existing_managed2/"zz-managed-target.txt","Existing cross-pane relation target")
        wheel_marks=[]
        for prefix,count in (("wheel-focus",28),("wheel-main",40)):
            for n in range(count):
                path=wheel_path/f"{prefix}-{n:02}.txt"
                asset(path,f"Synthetic wheel {prefix}-{n:02}")
                if prefix=="wheel-focus":
                    wheel_marks.append(dict(id=f"wheel-mark-{n:02}",path=str(path),name=path.name,
                                            kind="file",size=path.stat().st_size,mtimeMs=0,mimeType="text/plain"))
        def mixed_files(path,marked,normal):
            marks=[]
            for prefix,count in (("mix-mark",marked),("mix-main",normal)):
                for n in range(count):
                    f=path/f"{prefix}-{n:02}.txt";asset(f,f"Synthetic mixed wheel {prefix}-{n:02}")
                    if prefix=="mix-mark":
                        marks.append(dict(id=f"mixed-{path.name}-{n}",path=str(f),name=f.name,
                                          kind="file",size=f.stat().st_size,mtimeMs=0,mimeType="text/plain"))
            return marks
        upper_marks=mixed_files(mix_upper,1,40)
        lower_marks=mixed_files(mix_lower,28,1)
        data=document(a)
        gap_doc=document(g);gap_doc["items"][0]["position"]=dict(x=-230,y=120)
        gap_paths={"GTop":gr/"上层","GChild":gr/"上层/子层","GRight":gr/"右区"}
        for id_,p in gap_paths.items():asset(p/"gap-source.txt",f"Synthetic {id_}")
        def pane_node(id_,x,y,w,h):
            p=gap_paths[id_]
            return dict(id=id_,kind="folder",title=id_,sourcePath=str(p),archiveSource=None,mimeType=None,
                        position=dict(x=x,y=y),size=dict(width=w,height=h),rotation=0,zIndex=1,parentGroupId=None,
                        displayUrl=None,loadedLod="lod0",metadata=dict(viewMode="grid",lazyDirectory=True,collapsed=True,sizePolicy="manual"))
        gap_doc["items"].extend([pane_node("GTop",0,0,480,300),pane_node("GChild",0,300,480,300),pane_node("GRight",496,0,464,600)])
        gap_doc["extensions"]={"feature-folder-workbench":dict(version=1,width=960,height=600,closed={},returns={},
            root=dict(kind="split",id="topHot",axis="x",cut=480,gap=16,
            first=dict(kind="folder",id="GTop",path=str(gap_paths["GTop"]),nested=dict(kind="split",id="nestedHot",axis="y",cut=300,
                      first=dict(kind="body"),second=dict(kind="folder",id="GChild",path=str(gap_paths["GChild"])))),
            second=dict(kind="folder",id="GRight",path=str(gap_paths["GRight"]))))}
        Path(g["workspaceFilePath"]).write_text(json.dumps(gap_doc,ensure_ascii=False),encoding="utf8")
        data["items"][0]["position"]=dict(x=-240,y=60)
        def old_ref(id_,title,path,x,y,w,h):
            return dict(id=id_,kind="folder",title=title,sourcePath=str(path),
                        archiveSource=None,mimeType=None,position=dict(x=x,y=y),size=dict(width=w,height=h),
                        rotation=0,zIndex=2,parentGroupId=None,displayUrl=None,loadedLod="lod0",
                        metadata=dict(isRef=True,lazyDirectory=True,viewMode="grid",sizePolicy="manual",collapsed=True))
        data["items"].extend([old_ref("existing-free-ref",existing_free.name,existing_free,790,30,320,280),
                              old_ref("existing-managed-ref",existing_managed.name,existing_managed,0,0,360,300),
                              old_ref("existing-managed-ref-2",existing_managed2.name,existing_managed2,376,0,360,300)])
        internal=old_ref("ordinary-internal-folder",internal_folder.name,internal_folder,930,390,300,280)
        internal["metadata"].pop("isRef",None)
        data["items"].append(internal)
        wheel=old_ref("wheel-focus-folder",wheel_path.name,wheel_path,450,360,400,490)
        wheel["metadata"].update(workingFiles=json.dumps(wheel_marks),workingOpen=True,workingHeight=170,
                                 collapsed=False,externalFolderReference=True)
        data["items"].append(wheel)
        for id_,path,marks,x,y in (("wheel-mix-upper",mix_upper,upper_marks,-210,370),
                                  ("wheel-mix-lower",mix_lower,lower_marks,-210,880)):
            mixed=old_ref(id_,path.name,path,x,y,400,490)
            mixed["metadata"].update(workingFiles=json.dumps(marks),workingOpen=True,workingHeight=170,
                                    collapsed=False,externalFolderReference=True)
            data["items"].append(mixed)
        data["extensions"]={"feature-folder-workbench":dict(version=1,width=736,height=300,
                               root=dict(kind="split",id="existing-workbench-split",axis="x",cut=360,gap=16,
                               first=dict(kind="folder",id="existing-managed-ref",path=str(existing_managed)),
                               second=dict(kind="folder",id="existing-managed-ref-2",path=str(existing_managed2))),closed={},returns={})}
        data["objectGraph"]=dict(paths={"qa-cross-source":str(existing_managed/"old-managed-source.txt"),
                                       "qa-cross-target":str(existing_managed2/"zz-managed-target.txt")},
                                 links=[dict(id="qa-workbench-edge",source="manual",type="uses",from_="qa-cross-source",to="qa-cross-target")])
        data["objectGraph"]["links"][0]["from"]=data["objectGraph"]["links"][0].pop("from_")
        def add_relation_fixture(record,d):
            # Off-axis endpoints make straight, cornered and curved routes distinguishable.
            source=next(i for i in d["items"] if i["id"]==record["id"]+"-note")
            source["position"]=dict(x=-250,y=-100)
            dst=dict(source)
            dst["id"]=record["id"]+"-edge-target";dst["title"]="合成连线终点"
            dst["position"]=dict(x=300,y=-270);dst["metadata"]=dict(content="Synthetic edge target.")
            d["items"].append(dst)
            d["relations"].append(dict(id=record["id"]+"-edge",sourceId=source["id"],targetId=dst["id"],kind="link",label="合成连线"))
        add_relation_fixture(a,data)
        other_doc=document(b);add_relation_fixture(b,other_doc)
        Path(b["workspaceFilePath"]).write_text(json.dumps(other_doc,ensure_ascii=False),encoding="utf8")
        # ObjectGraph is valid only in a version-2 workspace copy, whose
        # baseSavedAt must match the unchanged original v1 document.
        graph=data.pop("objectGraph")
        pth=Path(a["workspaceFilePath"]);pth.write_text(json.dumps(data,ensure_ascii=False),encoding="utf8")
        upgraded={**data,"version":2,"baseSavedAt":data["savedAt"],"objectGraph":graph}
        Path(str(pth)+".v2").write_text(json.dumps(upgraded,ensure_ascii=False),encoding="utf8")
        (out/"source-before.json").write_text(json.dumps(fingerprints(root),ensure_ascii=False),encoding="utf8")
        (out/"dirs-before.json").write_text(json.dumps(directory_snapshot(root),ensure_ascii=False),encoding="utf8")
    else:
        def existing(r,key,title):
            file=r/".filelane/project.json"
            d=json.loads(file.read_text(encoding="utf8"));assert d["name"]==title
            return dict(id=key,name=title,rootPath=str(r),workspaceFilePath=str(file),
                        createdAt=STAMP,lastOpenedAt=STAMP)
        a=existing(ar,"qa-ref-A","合成目标A")
        b=existing(br,"qa-ref-B","合成另一项目B")
        g=existing(gr,"qa-gap-C","合成分隔热区")
    assert fingerprints(root)==json.loads((out/"source-before.json").read_text(encoding="utf8"))
    assert directory_snapshot(root)==json.loads((out/"dirs-before.json").read_text(encoding="utf8"))
    FIXTURE.update(out=out,root=root,a=a,b=b,g=g,external=external,selected=selected,existing_free=existing_free,existing_managed=existing_managed,existing_managed2=existing_managed2,internal_folder=internal_folder,wheel_path=wheel_path,mix_upper=mix_upper,mix_lower=mix_lower)
    return a,root

def document(rec):
    old=Path(rec["workspaceFilePath"]);v2=Path(str(old)+".v2")
    return json.loads((v2 if v2.exists() else old).read_text(encoding="utf8"))
def canonical(p):return str(Path(p).resolve()).replace("\\","/").casefold()
def refs(doc,path):
    return [i for i in doc["items"] if i["kind"]=="folder" and i.get("sourcePath") and canonical(i["sourcePath"])==canonical(path)]
def original(doc,rec):
    return next(i for i in doc["items"] if i["id"]==rec["id"]+"-note")
def overlaps(a,b):
    ap,az,bp,bz=a["position"],a["size"],b["position"],b["size"]
    return (ap["x"]<bp["x"]+bz["width"] and bp["x"]<ap["x"]+az["width"] and
            ap["y"]<bp["y"]+bz["height"] and bp["y"]<ap["y"]+az["height"])
def verify_source_files(before,after):
    assert before==after
    root=FIXTURE["root"];out=FIXTURE["out"]
    assert directory_snapshot(root)==json.loads((out/"dirs-before.json").read_text(encoding="utf8"))
    assert not (FIXTURE["external"]/".filelane").exists()
    assert not (FIXTURE["selected"]/".filelane").exists()
    assert not (FIXTURE["existing_free"]/".filelane").exists() and not (FIXTURE["existing_managed"]/".filelane").exists()
    assert not (FIXTURE["existing_managed2"]/".filelane").exists()
    print("FILE CHECK",len(after),"source paths + SHA256 unchanged, no new folders/projects outside authorized fixture",flush=True)

async def persist(page,rec,condition,seconds=15):
    deadline=asyncio.get_running_loop().time()+seconds
    while asyncio.get_running_loop().time()<deadline:
        try:
            d=document(rec)
            if condition(d):return d
        except (FileNotFoundError,json.JSONDecodeError):pass
        await page.wait_for_timeout(150)
    raise AssertionError(f"Expected document state absent in {rec['name']}")

async def stable_camera(page):
    return await page.evaluate("""()=>new Promise((resolve,reject)=>{
      let last='',since=performance.now(),start=since;
      function frame(now){const p=document.querySelector('.react-flow__viewport');
        if(!p||now-start>20000){reject(Error('canvas unavailable'));return}
        const next=getComputedStyle(p).transform;
        if(next!==last){last=next;since=now}if(now-since>450)resolve(next);else requestAnimationFrame(frame)
      }requestAnimationFrame(frame)
    })""")

async def browse(page,path):
    await page.get_by_role("button",name="浏览",exact=True).first.click(timeout=12000)
    browser=page.get_by_test_id("browser-workspace")
    await expect(browser).to_be_visible(timeout=10000)
    await browser.get_by_role("button",name="单栏",exact=True).click()
    pane=browser.locator(".fl-bw-pane").first
    recent=browser.locator(".fl-bw-nav-item").and_(browser.get_by_title(str(path),exact=True))
    if await recent.count():
        await recent.first.click(timeout=8000)
    else:
        # Ctrl+L bubbles from the actual tab-focusable file scroll area.
        await pane.locator(".fl-fb-scroll").focus()
        await page.keyboard.press("Control+l")
        address=pane.get_by_label("地址栏路径")
        if not await address.is_visible():
            crumb=pane.locator(".fl-fb-crumb-box").first
            rr=await crumb.bounding_box();assert rr
            await crumb.click(position={"x":rr["width"]-6,"y":rr["height"]/2})
        await expect(address).to_be_visible(timeout=7000)
        await address.fill(str(path));await address.press("Enter")
    await pane.get_by_role("button",name="网格",exact=True).click()
    await expect(pane.get_by_text("source-01.txt",exact=True)).to_be_visible(timeout=20000)
    await pane.locator(".fl-fb-scroll").focus()
    await page.keyboard.press("Escape")
    await expect(pane.locator('.fl-fb-card[aria-pressed="true"]')).to_have_count(0)
    return browser,pane

def add_button(browser):
    return browser.get_by_test_id("browser-add-folder-reference")

async def open_project(page,rec,fit=True):
    await page.get_by_role("button",name="项目",exact=True).first.click(timeout=15000)
    tab=page.locator(".fl-ws-tab-proj").filter(has_text=rec["name"])
    if await tab.is_visible():await tab.click()
    else:
        home=page.locator(".fl-ws-tab-home")
        if await home.is_visible():await home.click()
        await page.locator(".fl-project-home").get_by_text(rec["name"],exact=True).first.click(timeout=15000)
    await expect(page.locator(".fl-rf-stage")).to_be_visible(timeout=30000)
    if fit:await page.locator(".react-flow__controls-fitview").click()
    await expect(page.locator(f'.react-flow__node[data-id="{rec["id"]}-note"]')).to_be_visible(timeout=30000)
    await stable_camera(page)

async def show_node(page,record,expected,content):
    node=page.locator(f'.react-flow__node[data-id="{expected["id"]}"]')
    fit=page.locator(".react-flow__controls-fitview")
    await fit.click();await stable_camera(page)
    await expect(node).to_be_visible(timeout=20000)
    file=node.get_by_text(content,exact=True).first
    await expect(file).to_be_visible(timeout=20000)
    await file.scroll_into_view_if_needed(timeout=8000)
    visible=await file.evaluate("""e=>{const r=e.getBoundingClientRect(),grid=e.closest('.fl-rf-folder-grid--virtual,.fl-rf-folder-list--virtual');
      if(!grid)return r.width>0&&r.height>0;const g=grid.getBoundingClientRect();
      return r.x+r.width/2>=g.x&&r.x+r.width/2<=g.right&&r.y+r.height/2>=g.y&&r.y+r.height/2<=g.bottom}""")
    assert visible,"External file is virtualized but outside its actual visible scroll region"
    assert expected["kind"]=="folder" and expected["metadata"].get("isRef") is True
    assert expected["metadata"].get("lazyDirectory") is True
    assert canonical(document(record)["rootPath"])==canonical(record["rootPath"])
    return node

def saved_identity(item):
    return dict(id=item["id"],path=canonical(item["sourcePath"]),position=item["position"],
                isRef=item["metadata"].get("isRef"),lazyDirectory=item["metadata"].get("lazyDirectory"),
                externalFolderReference=item["metadata"].get("externalFolderReference"),
                folderGridTileSize=item["metadata"].get("folderGridTileSize"))

async def reopen_only(page,out):
    expected=json.loads((out/"expected-references.json").read_text(encoding="utf8"))
    a,b=FIXTURE["a"],FIXTURE["b"]
    # Same private profile, a *new process*. No seeding or re-registering on reopen.
    actual_records=await page.evaluate("JSON.parse(localStorage.getItem('filelane:projects:v1')||'[]')")
    assert {entry["id"] for entry in actual_records}=={a["id"],b["id"],FIXTURE["g"]["id"]}
    for record in (a,b):
        await open_project(page,record)
        d=document(record)
        for saved in expected[record["id"]]:
            current=next(i for i in d["items"] if i["id"]==saved["id"])
            assert saved_identity(current)==saved
            relative={
                canonical(FIXTURE["external"]):"source-01.txt",
                canonical(FIXTURE["selected"]):"selected-file.txt",
                canonical(FIXTURE["existing_free"]):"old-free-source.txt",
                canonical(FIXTURE["existing_managed"]):"old-managed-source.txt",
                canonical(FIXTURE["existing_managed2"]):"zz-managed-target.txt",
                canonical(FIXTURE["wheel_path"]):"wheel-main-00.txt",
                canonical(FIXTURE["mix_upper"]):"mix-main-00.txt",
                canonical(FIXTURE["mix_lower"]):"mix-main-00.txt",
            }[saved["path"]]
            await show_node(page,record,current,relative)
        await page.screenshot(path=out/("07-reference-cold-reopen-A.png" if record==a else "08-reference-cold-reopen-B.png"))
        expected_appearance=out/"expected-edge-style.json"
        if expected_appearance.exists():
            appearance=json.loads(expected_appearance.read_text(encoding="utf8"))[record["id"]]
            assert route_appearance(document(record))==appearance
            await expect(page.get_by_test_id("canvas-edge-route")).to_have_value(appearance["route"])
            await expect(page.get_by_test_id("canvas-edge-dash")).to_have_attribute("aria-pressed",str(appearance["dashed"]).lower())
            rendered,_,_=await edge_render(page,record)
            assert path_matches(rendered["d"],appearance["route"]) and (rendered["dash"]!="none")==appearance["dashed"]
            await page.screenshot(path=out/("20-edge-cold-A.png" if record==a else "21-edge-cold-B.png"))
    if (out/"expected-badges.json").exists():
        from filelane_external_folder_badge_acceptance import cold
        await cold(page,out,sys.modules[__name__])
    verify_source_files(json.loads((out/"source-before.json").read_text(encoding="utf8")),fingerprints(FIXTURE["root"]))
    print("COLD REOPEN PASS: new verified private process, same saved external paths/IDs/positions/flags, prior ordinary/workbench external refs present, source hashes unchanged",flush=True)

def route_appearance(doc):
    return doc.get("extensions",{}).get("canvasEdgeAppearance") or dict(version=1,route="default",dashed=False)

async def edge_render(page,record,cross=False):
    if cross:
        hit=page.locator('[data-wb-relation-edge="object-link:qa-workbench-edge"]')
        visual=page.locator('[data-wb-relation-visible-edge="object-link:qa-workbench-edge"]')
    else:
        group=page.locator(f'.react-flow__edge[data-id="{record["id"]}-edge"]')
        visual=group.locator(".react-flow__edge-path")
        hit=group.locator(".react-flow__edge-interaction")
    await expect(visual).to_be_visible(timeout=12000)
    await expect(hit).to_be_visible(timeout=12000)
    value=await visual.evaluate("e=>({d:e.getAttribute('d'),dash:getComputedStyle(e).strokeDasharray,stroke:getComputedStyle(e).stroke})")
    shape=await hit.get_attribute("d")
    assert value["d"] and value["d"]==shape
    return value,visual,hit

def path_matches(d,mode):
    commands=re.findall(r"[MLHVCSQTAZmlhvcsqtaz]",d)
    up=[x.upper() for x in commands]
    if mode=="straight":return up.count("L")==1 and len(up)==2
    if mode=="curve":return any(x in up for x in ("C","Q"))
    if mode in ("polyline","rounded"):
        # XYFlow radius=0 can emit degenerate Q corner commands. Detect real
        # corner rounding by its unequal control/end rather than letter alone.
        numbers=r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?"
        quads=[]
        for raw in re.findall(r"[Qq]([^MLHVCSQTAZmlhvcsqtaz]*)",d):
            vals=[float(n) for n in re.findall(numbers,raw)]
            if len(vals)>=4:quads.append(abs(vals[0]-vals[2])+abs(vals[1]-vals[3])>1e-4)
        curved=any(quads) or "C" in up
        return len(up)>=3 and (not curved if mode=="polyline" else curved)
    return True

async def edge_style_case(page,out):
    a,b=FIXTURE["a"],FIXTURE["b"]
    await open_project(page,a)
    route=page.get_by_test_id("canvas-edge-route")
    dash=page.get_by_test_id("canvas-edge-dash")
    before_a,before_b=document(a),document(b)
    assert route_appearance(before_a)["route"]=="default" and route_appearance(before_b)["route"]=="default"
    await expect(route).to_have_value("default");await expect(dash).to_have_attribute("aria-pressed","false")
    baseline,_,_=await edge_render(page,a)
    camera=await stable_camera(page)
    # Reveal actual cross-workbench file edge, then fold the relation panel.
    relationship=page.get_by_test_id("workbench-relations-toggle")
    await relationship.click()
    await page.get_by_test_id("workbench-relations-panel-toggle").click()
    await expect(page.get_by_test_id("workbench-relations-panel")).to_have_count(0)
    cross_baseline,_,_=await edge_render(page,a,True)
    styles={}
    for mode in ("polyline","rounded","curve","straight"):
        await route.select_option(mode)
        await expect(page.locator(".fl-rf-legend-toggle")).to_be_disabled()
        saved=await persist(page,a,lambda d:route_appearance(d)["route"]==mode)
        assert not route_appearance(saved)["dashed"]
        normal,_,_=await edge_render(page,a)
        cross,_,_=await edge_render(page,a,True)
        print("EDGE route",mode,"ordinary",normal["d"],"cross",cross["d"],flush=True)
        assert path_matches(normal["d"],mode) and path_matches(cross["d"],mode)
        assert normal["stroke"]==baseline["stroke"] and cross["stroke"]==cross_baseline["stroke"]
        assert await stable_camera(page)==camera
        assert saved["relations"]==before_a["relations"]
        assert saved.get("objectGraph",{}).get("paths")==before_a.get("objectGraph",{}).get("paths") and saved.get("objectGraph",{}).get("links")==before_a.get("objectGraph",{}).get("links")
        assert {i["id"]:(i["position"],i["size"]) for i in saved["items"]}=={i["id"]:(i["position"],i["size"]) for i in before_a["items"]}
        styles[mode]=(normal["d"],cross["d"])
        await page.screenshot(path=out/f"09-edge-{mode}.png")
    assert len({n for n,c in styles.values()})==4
    # Restore original per-kind default geometry (not a new approximate route).
    await route.select_option("default");await persist(page,a,lambda d:route_appearance(d)["route"]=="default")
    await expect(page.locator(".fl-rf-legend-toggle")).to_be_enabled()
    restored,_,_=await edge_render(page,a);cross_restored,_,_=await edge_render(page,a,True)
    assert restored["d"]==baseline["d"] and cross_restored["d"]==cross_baseline["d"]
    await route.select_option("straight");await persist(page,a,lambda d:route_appearance(d)["route"]=="straight")
    # Existing manual cross-pane relationship and usual edge use independent
    # dash toggle with the same geometry. No new relation or semantic change.
    await dash.click();await expect(dash).to_have_attribute("aria-pressed","true")
    await persist(page,a,lambda d:route_appearance(d)["dashed"] is True)
    normal,visible,hit=await edge_render(page,a)
    cross,_,_=await edge_render(page,a,True)
    assert normal["d"]==styles["straight"][0] and cross["d"]==styles["straight"][1]
    assert normal["dash"]!="none" and cross["dash"]!="none"
    assert await stable_camera(page)==camera
    await page.screenshot(path=out/"10-edge-dashed.png")
    # Actual SVG hit-test under native rendering is identical to the visible path.
    chosen=None
    for fraction in (.24,.38,.5,.62,.76):
        xy=await visible.evaluate("""(p,f)=>{const v=p.getPointAtLength(p.getTotalLength()*f).matrixTransform(p.getScreenCTM());return [v.x,v.y]}""",fraction)
        which=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('.react-flow__edge')?.dataset.id",xy)
        if which==a["id"]+"-edge":chosen=xy;break
    assert chosen is not None,"No unobstructed real SVG edge hit point"
    await page.mouse.click(*chosen)
    await expect(page.locator(f'.react-flow__edge[data-id="{a["id"]}-edge"].selected')).to_have_count(1,timeout=8000)
    await expect(page.locator(".fl-rf-edge-toolbar")).to_be_visible()
    await page.screenshot(path=out/"11-edge-selected.png")
    cross_value,cross_visual,cross_hit=await edge_render(page,a,True)
    chosen=None
    for fraction in (.22,.38,.5,.62,.78):
        xy=await cross_visual.evaluate("""(p,f)=>{const v=p.getPointAtLength(p.getTotalLength()*f).matrixTransform(p.getScreenCTM());return [v.x,v.y]}""",fraction)
        which=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-wb-relation-edge]')?.dataset.wbRelationEdge",xy)
        if which=="object-link:qa-workbench-edge":chosen=xy;break
    assert chosen is not None,"No unobstructed cross-pane edge hit point"
    await page.mouse.click(*chosen)
    await expect(page.locator(".fl-wb-rel-edge-label")).to_be_visible(timeout=8000)
    await page.screenshot(path=out/"11b-cross-edge-selected.png")
    # Native low-zoom fallback for connected graphs must keep route and dash.
    for _ in range(8):
        z=await page.locator(".react-flow__viewport").evaluate("p=>new DOMMatrix(getComputedStyle(p).transform).a")
        if z<.20:break
        await page.locator(".react-flow__controls-zoomout").click()
    await stable_camera(page)
    z=await page.locator(".react-flow__viewport").evaluate("p=>new DOMMatrix(getComputedStyle(p).transform).a")
    assert z<.20
    low,_,_=await edge_render(page,a)
    assert path_matches(low["d"],"straight") and low["dash"]!="none"
    await route.select_option("curve");await persist(page,a,lambda d:route_appearance(d)["route"]=="curve")
    low_curve,_,_=await edge_render(page,a)
    assert path_matches(low_curve["d"],"curve") and low_curve["dash"]!="none"
    await page.screenshot(path=out/"12-edge-low-zoom.png")
    await relationship.click()
    # B keeps its old per-relationship default until explicitly modified.
    await open_project(page,b)
    await expect(route).to_have_value("default");await expect(dash).to_have_attribute("aria-pressed","false")
    old_b,_,_=await edge_render(page,b)
    await route.select_option("straight")
    await persist(page,b,lambda d:route_appearance(d)["route"]=="straight")
    plain,_,_=await edge_render(page,b)
    assert path_matches(plain["d"],"straight") and plain["dash"]==old_b["dash"]
    assert not route_appearance(document(b))["dashed"]
    await page.screenshot(path=out/"13-edge-other-project.png")
    await open_project(page,a)
    await expect(route).to_have_value("curve");await expect(dash).to_have_attribute("aria-pressed","true")
    final,_,_=await edge_render(page,a)
    assert path_matches(final["d"],"curve") and final["dash"]!="none"
    assert document(a)["relations"]==before_a["relations"] and document(b)["relations"]==before_b["relations"]
    (out/"expected-edge-style.json").write_text(json.dumps({a["id"]:route_appearance(document(a)),b["id"]:route_appearance(document(b))}),encoding="utf8")
    await page.screenshot(path=out/"14-edge-project-style-reopen.png")
    print("EDGE PASS: all four ordinary/cross styles, dash independent, physical SVG selection, low zoom, project styles independent and graph/positions/camera unchanged",flush=True)

async def wheel_case(page,out):
    a=FIXTURE["a"]
    await open_project(page,a)
    stage=page.locator(".fl-rf-stage")
    canvas=page.locator(".react-flow")
    node=lambda id_:page.locator(f'.react-flow__node[data-id="{id_}"]')
    small=node("existing-free-ref").locator(".fl-rf-folder-grid--virtual").first
    large=node("wheel-focus-folder")
    main=large.locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
    focus=large.locator(".fl-working .fl-rf-folder-grid--virtual").first
    await expect(small).to_be_visible(timeout=15000)
    await expect(main).to_be_visible(timeout=15000)
    await expect(focus).to_be_visible(timeout=15000)
    before=document(a)
    async def zoom():return await page.locator(".react-flow__viewport").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).a")
    async def state(loc):
        return await loc.evaluate("e=>({top:e.scrollTop,max:Math.max(0,e.scrollHeight-e.clientHeight),height:e.clientHeight})")
    async def point(loc,which):
        bounds=await loc.bounding_box()
        assert bounds
        for fx,fy in ((.45,.5),(.2,.3),(.65,.7),(.5,.25),(.7,.2)):
            x=bounds["x"]+bounds["width"]*fx;y=bounds["y"]+bounds["height"]*fy
            hit=await page.evaluate("""([x,y])=>{const e=document.elementFromPoint(x,y);
              const n=e?.closest('.react-flow__node');return {id:n?.dataset.id,focus:!!e?.closest('.fl-working'),
              main:!!e?.closest('.fl-rf-folder-body'),grid:!!e?.closest('.fl-rf-folder-grid--virtual')}}""",[x,y])
            want={"small":"existing-free-ref","main":"wheel-focus-folder","focus":"wheel-focus-folder",
                  "mix-upper-focus":"wheel-mix-upper","mix-upper-main":"wheel-mix-upper",
                  "mix-lower-focus":"wheel-mix-lower","mix-lower-main":"wheel-mix-lower"}[which]
            wants_focus=which=="focus" or which.endswith("-focus")
            if hit.get("id")==want and hit.get("grid") and hit.get("focus")==wants_focus:
                return (x,y)
        raise AssertionError(f"Native wheel target {which} remains obscured")
    async def wheel(loc,which,delta):
        xy=await point(loc,which)
        await page.mouse.move(*xy);await page.mouse.wheel(0,delta)
        await page.wait_for_timeout(400)
        return await state(loc)
    little=await state(small)
    assert little["max"]<1,"Synthetic small grid should be non-overflowing"
    z0=await zoom()
    new=await wheel(small,"small",-120)
    await stable_camera(page)
    zin=await zoom()
    print("WHEEL small up canvas zoom",z0,zin,new,flush=True)
    assert zin>z0 and new["top"]==little["top"]
    new=await wheel(small,"small",120)
    await stable_camera(page);zout=await zoom()
    assert zout<zin and new["top"]==little["top"]
    await page.screenshot(path=out/"15-wheel-small-canvas-zoom.png")
    # Restore a known view before two independent actual scroll tests.
    await page.locator(".react-flow__controls-fitview").click();await stable_camera(page)
    async def overflow_case(loc,other,which):
        initial=await state(loc);other_initial=await state(other)
        assert initial["max"]>30 and initial["top"]<1
        cam=await stable_camera(page)
        down=await wheel(loc,which,120)
        assert down["top"]>initial["top"] and await stable_camera(page)==cam
        assert (await state(other))["top"]==other_initial["top"]
        up=await wheel(loc,which,-60)
        assert up["top"]<down["top"] and await stable_camera(page)==cam
        assert (await state(other))["top"]==other_initial["top"]
        # Finish reaching the top. The wheel event that truly scrolls must not
        # simultaneously change the canvas camera.
        while (await state(loc))["top"]>1:
            old=await state(loc);n=await wheel(loc,which,-120)
            assert n["top"]<old["top"] and await stable_camera(page)==cam
        n=await wheel(loc,which,-120)
        assert n["top"]<1 and await stable_camera(page)==cam
        assert (await state(other))["top"]==other_initial["top"]
        # Refitting only now is explicit, outside the tested gesture.
        await page.locator(".react-flow__controls-fitview").click();await stable_camera(page)
        cam=await stable_camera(page)
        for _ in range(30):
            old=await state(loc)
            if old["max"]-old["top"]<1:break
            n=await wheel(loc,which,480)
            assert n["top"]>old["top"],f"{which} did not consume overflow wheel"
            assert await stable_camera(page)==cam,"Same wheel both moved internal grid and canvas"
        bottom=await state(loc)
        assert bottom["max"]-bottom["top"]<1
        n=await wheel(loc,which,120)
        assert n["max"]-n["top"]<1 and await stable_camera(page)==cam
        assert (await state(other))["top"]==other_initial["top"]
        print("WHEEL",which,"internal both dirs, top/bottom contained without canvas zoom",initial,bottom,flush=True)
        # Reset the internal list using real wheel in the other direction,
        # so the next collection truly starts at its own zero.
        await page.locator(".react-flow__controls-fitview").click();await stable_camera(page)
        cam=await stable_camera(page)
        for _ in range(30):
            old=await state(loc)
            if old["top"]<1:break
            n=await wheel(loc,which,-480)
            assert n["top"]<old["top"] and await stable_camera(page)==cam
        assert (await state(loc))["top"]<1
    await overflow_case(main,focus,"main")
    xy=await point(main,"main");prior=await state(main);z=await zoom()
    await page.mouse.move(*xy);await page.keyboard.down("Control")
    try:await page.mouse.wheel(0,-120)
    finally:await page.keyboard.up("Control")
    await stable_camera(page)
    assert await zoom()>z and (await state(main))["top"]==prior["top"]
    await page.locator(".react-flow__controls-fitview").click();await stable_camera(page)
    await page.screenshot(path=out/"16-wheel-main-overflow.png")
    await overflow_case(focus,main,"focus")
    await page.screenshot(path=out/"17-wheel-focus-overflow.png")
    # Mixed sibling capacities: dispatch is strictly pointer-region specific,
    # not based on any scrollable child in the encompassing folder.
    for owner,empty_focus in (("wheel-mix-upper",True),("wheel-mix-lower",False)):
        mixed=node(owner)
        mfocus=mixed.locator(".fl-working .fl-rf-folder-grid--virtual").first
        mmain=mixed.locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
        empty,busy=(mfocus,mmain) if empty_focus else (mmain,mfocus)
        stem="mix-upper-" if empty_focus else "mix-lower-"
        empty_role=stem+("focus" if empty_focus else "main")
        busy_role=stem+("main" if empty_focus else "focus")
        await expect(empty).to_be_visible(timeout=12000);await expect(busy).to_be_visible(timeout=12000)
        e0,b0=await state(empty),await state(busy)
        assert e0["max"]<1 and b0["max"]>30,(owner,e0,b0)
        z=await zoom()
        e=await wheel(empty,empty_role,-120);await stable_camera(page)
        assert await zoom()>z and e["top"]==e0["top"] and (await state(busy))["top"]==b0["top"]
        z=await zoom()
        await wheel(empty,empty_role,120);await stable_camera(page)
        assert await zoom()<z and (await state(busy))["top"]==b0["top"]
        await page.locator(".react-flow__controls-fitview").click();await stable_camera(page)
        cam=await stable_camera(page)
        scrolled=await wheel(busy,busy_role,120)
        assert scrolled["top"]>b0["top"] and (await state(empty))["top"]==e0["top"]
        assert await stable_camera(page)==cam
        print("WHEEL mixed",owner,"empty region canvas, overflowing sibling scroll only",e0,b0,flush=True)
        await page.screenshot(path=out/("18-wheel-mixed-focus-empty.png" if empty_focus else "19-wheel-mixed-main-empty.png"))
    await page.locator(".react-flow__controls-fitview").click();await stable_camera(page)
    # Blank-canvas behavior is untouched and doesn't scroll either child list.
    bounds=await canvas.bounding_box();assert bounds
    blank=None
    for fx in (.15,.4,.6,.8):
        for fy in (.12,.35,.55,.76):
            xy=(bounds["x"]+bounds["width"]*fx,bounds["y"]+bounds["height"]*fy)
            hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.classList.contains('react-flow__pane')",xy)
            if hit:blank=xy;break
        if blank:break
    assert blank,"No blank camera target"
    z=await zoom();tops=(await state(main),await state(focus))
    await page.mouse.move(*blank);await page.mouse.wheel(0,-120);await stable_camera(page)
    assert await zoom()>z
    assert (await state(main))["top"]==tops[0]["top"] and (await state(focus))["top"]==tops[1]["top"]
    z=await zoom();await page.mouse.wheel(0,120);await stable_camera(page);assert await zoom()<z
    assert document(a)["items"]==before["items"] and document(a)["relations"]==before["relations"]
    verify_source_files(json.loads((out/"source-before.json").read_text(encoding="utf8")),fingerprints(FIXTURE["root"]))
    print("WHEEL PASS: no-overflow and blank canvas zoom both directions, independent main/focus scroll both directions, edge containment with no canvas zoom or double effect",flush=True)

async def run_divider(page,out):
    from filelane_transparent_divider_acceptance import run
    await run(page,out,sys.modules[__name__])

async def run_external_badges(page,out):
    from filelane_external_folder_badge_acceptance import run
    await run(page,out,sys.modules[__name__])
    write_expected_references(out)

def write_expected_references(out):
    expected={}
    for rec in (FIXTURE["a"],FIXTURE["b"]):
        expected[rec["id"]]=[saved_identity(i) for i in document(rec)["items"] if i["kind"]=="folder" and i.get("sourcePath") and i.get("metadata",{}).get("isRef") is True]
    (out/"expected-references.json").write_text(json.dumps(expected,ensure_ascii=False),encoding="utf8")

async def run_blank_drag(page,out):
    from filelane_folder_blank_drag import run
    await run(page,out,sys.modules[__name__])
    # Explicitly moved synthetic pre-existing test folders now have their updated
    # expected positions for the independently cold restarted project.
    write_expected_references(out)

async def exercise(page,out,record):
    if args.reopen_only:return await reopen_only(page,out)
    if args.edge_only:return await edge_style_case(page,out)
    if args.wheel_only:return await wheel_case(page,out)
    if args.drag_only:return await run_blank_drag(page,out)
    if args.badge_only:
        await run_external_badges(page,out)
        if args.transparent_divider:await run_divider(page,out)
        return
    if args.divider_only:return await run_divider(page,out)
    a,b=FIXTURE["a"],FIXTURE["b"];ext=FIXTURE["external"];child=FIXTURE["selected"]
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify(r))",[a,b,FIXTURE["g"]])
    await page.reload(wait_until="domcontentloaded")
    before_a,before_b=document(a),document(b)
    browser,pane=await browse(page,ext)
    add=add_button(browser)
    # The startup has no editing project. The button must not invent/open a project.
    if await add.count():
        assert await add.is_disabled(), "reference action enabled without an active editing project"
        await add.screenshot(path=out/"01-reference-no-project-button.png")
    assert document(a)["items"]==before_a["items"] and document(b)["items"]==before_b["items"]
    await open_project(page,a)
    camera=await stable_camera(page)
    browser,pane=await browse(page,ext);add=add_button(browser)
    await expect(add).to_be_enabled(timeout=8000)
    await add.screenshot(path=out/"02-reference-current-button.png")
    await add.click(timeout=8000)
    await expect(browser).to_be_visible()
    await open_project(page,a,fit=False)
    assert await stable_camera(page)==camera
    first=await persist(page,a,lambda d:len(refs(d,ext))==1)
    folder=refs(first,ext)[0]
    assert folder["id"].startswith("folder-ref-") and folder["metadata"].get("externalFolderReference") is True
    assert folder["parentGroupId"] is None and all(not overlaps(folder,i) for i in before_a["items"] if i["id"]!=folder["id"])
    assert original(first,a)==original(before_a,a)
    assert document(b)["items"]==before_b["items"]
    reference_node=await show_node(page,a,folder,"source-01.txt")
    thumb_slider=reference_node.locator(f'input[data-folder-grid-size="{folder["id"]}"]')
    await expect(thumb_slider).to_be_visible(timeout=8000)
    initial_thumb=float(await thumb_slider.input_value())
    await thumb_slider.focus();await page.keyboard.press("ArrowRight")
    saved_thumb=initial_thumb+4
    updated=await persist(page,a,lambda d:refs(d,ext)[0]["metadata"].get("folderGridTileSize")==saved_thumb)
    folder=refs(updated,ext)[0]
    await page.screenshot(path=out/"03-reference-current-canvas.png")
    # Repeat on same active project. The physical folder should still have one node.
    camera=await stable_camera(page)
    browser,pane=await browse(page,ext);add=add_button(browser)
    # Single file selection means current browsed directory, never a file node.
    await pane.get_by_text("source-01.txt",exact=True).first.click()
    await expect(add).to_be_enabled()
    await pane.get_by_text(child.name,exact=True).first.click(modifiers=["Control"])
    await expect(add).to_be_disabled()
    await pane.locator(".fl-fb-scroll").focus();await page.keyboard.press("Escape")
    await pane.get_by_text("source-01.txt",exact=True).first.click()
    await expect(add).to_be_enabled()
    await add.click(timeout=8000)
    await expect(browser).to_be_visible()
    await open_project(page,a,fit=False)
    assert await stable_camera(page)==camera
    await page.wait_for_timeout(800)
    duplicate=document(a)
    assert len(refs(duplicate,ext))==1
    same=refs(duplicate,ext)[0]
    assert same["id"]==folder["id"] and same["position"]==folder["position"]
    # Exactly one selected subdirectory overrides current directory.
    camera=await stable_camera(page)
    browser,pane=await browse(page,ext)
    await pane.get_by_text(child.name,exact=True).first.click(timeout=10000)
    add=add_button(browser);await expect(add).to_be_enabled(timeout=8000)
    await add.click(timeout=8000)
    await expect(browser).to_be_visible()
    await open_project(page,a,fit=False)
    assert await stable_camera(page)==camera
    second=await persist(page,a,lambda d:len(refs(d,child))==1)
    sub=refs(second,child)[0]
    assert sub["metadata"].get("externalFolderReference") is True
    await show_node(page,a,sub,"selected-file.txt")
    assert len(refs(second,ext))==1 and refs(second,ext)[0]["id"]==folder["id"]
    assert original(second,a)==original(before_a,a)
    assert document(b)["items"]==before_b["items"]
    await page.screenshot(path=out/"04-reference-selected-child.png")
    # Switching the editing project deliberately changes the reference destination.
    await open_project(page,b)
    camera=await stable_camera(page)
    browser,pane=await browse(page,ext)
    await add_button(browser).click(timeout=8000)
    await expect(browser).to_be_visible()
    await open_project(page,b,fit=False)
    assert await stable_camera(page)==camera
    third=await persist(page,b,lambda d:len(refs(d,ext))==1)
    other=refs(third,ext)[0]
    assert other["metadata"].get("externalFolderReference") is True
    await show_node(page,b,other,"source-01.txt")
    assert original(third,b)==original(before_b,b)
    assert not refs(third,child) and len(refs(document(a),ext))==1 and len(refs(document(a),child))==1
    await page.screenshot(path=out/"05-reference-second-project-context.png")
    # Home is not an editing project even if project tabs remain open.
    await page.locator(".fl-ws-tab-home").click()
    browser,pane=await browse(page,ext);add=add_button(browser)
    if await add.count():
        assert await add.is_disabled()
    # Saved references reopen with the same ID/path/position and real folder contents.
    await page.reload(wait_until="domcontentloaded")
    await open_project(page,a)
    reloaded=await persist(page,a,lambda d:len(refs(d,ext))==1 and len(refs(d,child))==1)
    for saved,want in ((folder,ext),(sub,child)):
        again=refs(reloaded,want)[0]
        assert again["id"]==saved["id"] and again["position"]==saved["position"]
    await show_node(page,a,refs(reloaded,ext)[0],"source-02.txt")
    await page.screenshot(path=out/"06-reference-reopened.png")
    assert len(document(b)["items"])==len(third["items"])
    # Existing ordinary and managed external links survive scans and reopen.
    for key,source,content in (("existing-free-ref",FIXTURE["existing_free"],"old-free-source.txt"),
                               ("existing-managed-ref",FIXTURE["existing_managed"],"old-managed-source.txt")):
        saved=next(i for i in before_a["items"] if i["id"]==key)
        present=next(i for i in reloaded["items"] if i["id"]==key)
        assert {k:v for k,v in saved_identity(present).items() if k!="externalFolderReference"}=={k:v for k,v in saved_identity(saved).items() if k!="externalFolderReference"}
        await show_node(page,a,present,content)
    assert document(a)["relations"]==before_a["relations"] and document(b)["relations"]==before_b["relations"]
    expected={}
    for rec in (a,b):
        expected[rec["id"]]=[saved_identity(i) for i in document(rec)["items"]
                              if i["kind"]=="folder" and i.get("sourcePath") and i.get("metadata",{}).get("isRef") is True]
    (out/"expected-references.json").write_text(json.dumps(expected,ensure_ascii=False),encoding="utf8")
    # Project inventory must not contain an implicit derived project.
    records=await page.evaluate("JSON.parse(localStorage.getItem('filelane:projects:v1'))")
    assert {p["id"] for p in records}=={a["id"],b["id"],FIXTURE["g"]["id"]}
    verify_source_files(json.loads((out/"source-before.json").read_text(encoding="utf8")),fingerprints(FIXTURE["root"]))
    print("REFERENCE PASS: no editor safety, actual current and selected directory, duplicate identity/position, editing-project isolation and saved reopen",flush=True)
    if args.edge_routes:await edge_style_case(page,out)
    if args.wheel:await wheel_case(page,out)
    if args.blank_drag:await run_blank_drag(page,out)
    if args.external_badge:await run_external_badges(page,out)
    if args.transparent_divider:await run_divider(page,out)

if __name__=="__main__":
    launcher.fixture=fixture;launcher.fingerprints=fingerprints;launcher.verify_source_files=verify_source_files
    launcher.exercise=exercise
    launcher.PASS_MESSAGE="PASS: Browser workspace reference-only native acceptance, source tree preserved"
    asyncio.run(launcher.main(args.private_target,args.resume_dir))
