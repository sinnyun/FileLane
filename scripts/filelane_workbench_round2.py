"""Second-round isolated FileLane acceptance (never a normal app instance)."""
import json
from pathlib import Path
from playwright.async_api import expect

def create_cases(api):
    FIXTURE,EXPECTED,STAMP = api.FIXTURE,api.EXPECTED,api.STAMP
    asset,folder_node,make_record = api.asset,api.folder_node,api.make_record
    source_check,fingerprints = api.source_check,api.fingerprints
    pane,split,document,positions,graph,layout = api.pane,api.split,api.document,api.positions,api.graph,api.layout
    stable_camera,rect,point,drag = api.stable_camera,api.rect,api.point,api.drag
    persisted,open_record,reveal_tile = api.persisted,api.open_record,api.reveal_tile
    def ensure_focus_fixture(out):
        root=FIXTURE["files"]/"focus"
        assets=root/"可滚动目录"
        key="expanded-focus"
        title="合成焦点项目"
        model=root/".filelane/project.json"
        rec=dict(id=key,name=title,rootPath=str(root),workspaceFilePath=str(model),createdAt=STAMP,lastOpenedAt=STAMP)
        if model.exists():
            if json.loads(model.read_text(encoding="utf8"))["name"]!=title:
                raise RuntimeError("Refusing non-synthetic focus record")
        else:
            marks=[]
            for prefix,count in (("marked",26),("main",34)):
                for n in range(count):
                    path=assets/f"{prefix}-{n:02}.txt"
                    asset(path,f"Synthetic {prefix} file {n:02}")
                    if prefix=="marked":
                        marks.append(dict(id="legacy-"+str(n),path=str(path),name=path.name,kind="file",
                                         size=path.stat().st_size,mtimeMs=0,mimeType="text/plain"))
            node=folder_node("focus-folder","可滚动目录",assets,0,0,640,610)
            node["metadata"].update(workingFiles=json.dumps(marks),workingOpen=True,workingWidth=204,
                                    viewMode="list",collapsed=False)
            note=dict(id="focus-other",kind="note",title="不相关普通自由节点",sourcePath=None,archiveSource=None,mimeType=None,
                      position=dict(x=705,y=80),size=dict(width=200,height=130),rotation=0,zIndex=2,parentGroupId=None,
                      displayUrl=None,loadedLod="lod0",metadata=dict(content="Synthetic unrelated note."))
            d=dict(version=1,name=title,rootPath=str(root),
                   viewport=dict(x=60,y=100,zoom=.8,width=754,height=668,
                                 bounds=dict(minX=-75,minY=-125,maxX=867.5,maxY=710)),
                   items=[node,note],relations=[],savedAt=STAMP)
            model.parent.mkdir(parents=True,exist_ok=True)
            model.write_text(json.dumps(d),encoding="utf8")
            for rel,sha in fingerprints(FIXTURE["files"]).items():
                if rel.startswith("focus/"):EXPECTED[rel]=sha
            source_check("added independent synthetic focus fixture")
            (out/"source-current.json").write_text(json.dumps(EXPECTED,ensure_ascii=False,indent=2),encoding="utf8")
        FIXTURE.update(focus=rec,focus_assets=assets)

    async def open_focus(page,out):
        ensure_focus_fixture(out)
        rec=FIXTURE["focus"]
        await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify(r))",[FIXTURE["primary"],FIXTURE["secondary"],rec])
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
        home=page.locator(".fl-ws-tab-home")
        if await home.is_visible():await home.click()
        await page.locator(".fl-project-home").get_by_text(rec["name"],exact=True).first.click(timeout=10000)
        node=page.locator('.react-flow__node[data-id="focus-folder"]')
        await node.wait_for(timeout=30000)
        await page.locator(".react-flow__controls-fitview").click()
        await stable_camera(page)
        return node

    async def relation_panel_case(page,out):
        toggle=page.get_by_test_id("workbench-relations-toggle")
        panel=page.get_by_test_id("workbench-relations-panel")
        collapse=page.get_by_test_id("workbench-relations-panel-toggle")
        await page.get_by_role("button",name="定位主工作台",exact=True).click()
        camera=await stable_camera(page)
        before=await persisted(page,lambda d:layout(d)["root"].get("gap")==16)
        await toggle.click();await expect(panel).to_be_visible(timeout=6000)
        source=await reveal_tile(page,"A","关系源.txt")
        await source.click(timeout=6000)
        await panel.get_by_label("跨区关系类型").select_option("spec")
        await panel.get_by_label("关系备注").fill("合成折叠草稿")
        await collapse.click(timeout=6000)
        await expect(collapse).to_have_attribute("aria-expanded","false")
        await expect(panel).to_have_count(0)
        assert await stable_camera(page)==camera
        target=await reveal_tile(page,"C","00-external-target.txt")
        thumb=target.locator(".fl-rf-folder-tile-thumb,.fl-rf-folder-list-thumb").first
        if not await thumb.count():thumb=target
        xy=await point(thumb)
        hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-wb-file-pane]')?.dataset.wbFilePane",xy)
        assert hit=="C",f"collapsed overlay still blocks target: {hit}"
        await page.mouse.click(*xy)
        await page.screenshot(path=out/"18-relations-panel-collapsed.png")
        await collapse.click(timeout=6000)
        await expect(panel).to_be_visible()
        await expect(collapse).to_have_attribute("aria-expanded","true")
        await expect(panel.get_by_label("跨区关系类型")).to_have_value("spec")
        await expect(panel.get_by_label("关系备注")).to_have_value("合成折叠草稿")
        await expect(panel.get_by_role("button",name="建立关系",exact=True)).to_be_enabled()
        assert await stable_camera(page)==camera
        await page.screenshot(path=out/"19-relations-panel-restored-draft.png")
        await toggle.click()
        assert graph(document())==graph(before)
        assert positions(document())==positions(before)
        print("RELATION PANEL PASS: collapsed C target actual hit, restored source/target/type/note, unchanged camera/no write",flush=True)

    async def select_native(page,id_):
        n=page.locator(f'.react-flow__node[data-id="{id_}"]')
        await expect(n).to_be_visible(timeout=10000)
        # The note body/title is a normal Canvas selection target, not a file drag.
        rr=await rect(n)
        for fx,fy in ((.5,.45),(.4,.3),(.5,.16)):
            xy=(rr["x"]+rr["width"]*fx,rr["y"]+rr["height"]*fy)
            hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('.react-flow__node')?.dataset.id",xy)
            if hit==id_:
                await page.mouse.click(*xy);break
        await expect(page.locator(f'.react-flow__node[data-id="{id_}"].selected')).to_have_count(1,timeout=7000)
        return n

    async def highlight_case(page,out):
        # Connected selection in the multi-pane project.
        await open_record(page,FIXTURE["primary"])
        toggle=page.get_by_test_id("toggle-selection-highlight")
        stage=page.locator(".fl-rf-stage")
        await page.locator(".react-flow__controls-fitview").click()
        await stable_camera(page)
        before=document()
        if await toggle.get_attribute("aria-pressed")!="true":await toggle.click()
        await select_native(page,"free")
        await expect(page.get_by_test_id("lineage-overlay")).to_be_visible(timeout=6000)
        await page.screenshot(path=out/"20-highlight-connected-on.png")
        camera=await stable_camera(page)
        await toggle.click()
        await expect(toggle).to_have_attribute("aria-pressed","false")
        await expect(page.get_by_test_id("lineage-overlay")).to_have_count(0)
        await expect(page.locator(".fl-rf-node--lineage-dimmed")).to_have_count(0)
        await expect(page.locator('.react-flow__node[data-id="free"].selected')).to_have_count(1)
        assert await stable_camera(page)==camera
        await page.screenshot(path=out/"21-highlight-connected-off.png")
        assert positions(document())==positions(before) and document()["relations"]==before["relations"]
        # Independent no-edge legacy focus test project: ordinary selection must
        # still work at regular and low zoom without artificial dimming.
        await open_focus(page,out)
        node=page.locator('.react-flow__node[data-id="focus-other"]')
        await expect(toggle).to_have_attribute("aria-pressed","false")
        assert await page.evaluate("localStorage.getItem('filelane.canvas.selectionHighlight')")=="false"
        await select_native(page,"focus-other")
        assert await stage.get_attribute("data-isolated-lineage") is None
        low_prior=await stable_camera(page)
        await toggle.click()
        await expect(stage).to_have_attribute("data-isolated-lineage","true")
        assert await stable_camera(page)==low_prior
        await page.screenshot(path=out/"22-highlight-isolated-on.png")
        for _ in range(7):
            await page.locator(".react-flow__controls-zoomout").click()
            zoom=await page.locator(".react-flow__viewport").evaluate("v=>new DOMMatrix(getComputedStyle(v).transform).a")
            if zoom<=.22:break
        await stable_camera(page)
        await expect(stage).to_have_attribute("data-isolated-lineage","true")
        await page.screenshot(path=out/"23-highlight-low-on.png")
        camera=await stable_camera(page)
        await toggle.click()
        assert await stage.get_attribute("data-isolated-lineage") is None
        assert await stable_camera(page)==camera
        await expect(node.locator(".fl-rf-node--selected")).to_have_count(1)
        await page.screenshot(path=out/"24-highlight-low-off.png")
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
        if not await toggle.is_visible():await open_focus(page,out)
        await expect(toggle).to_have_attribute("aria-pressed","false",timeout=10000)
        assert await page.evaluate("localStorage.getItem('filelane.canvas.selectionHighlight')")=="false"
        # Restore the preference for subsequent compatibility cases (private profile).
        await toggle.click()
        await expect(toggle).to_have_attribute("aria-pressed","true")
        print("HIGHLIGHT PASS: connected/isolation, toggle preserves selection and viewport; private preference persisted across frontend reload",flush=True)

    async def focus_case(page,out):
        node=await open_focus(page,out)
        main=node.locator('.fl-rf-folder-body[data-folder-pane-main="focus-folder"]')
        pane=node.locator('.fl-working[data-working-folder="focus-folder"]')
        divider=node.get_by_role("separator",name="调整焦点区高度",exact=True)
        before=document(FIXTURE["focus"])
        before_meta=next(i["metadata"] for i in before["items"] if i["id"]=="focus-folder")
        resume_added=any(e["name"]=="main-00.txt" for e in json.loads(before_meta["workingFiles"]))
        selector=".fl-rf-folder-list--virtual,.fl-rf-folder-grid--virtual"
        mg=main.locator(selector).first;fg=pane.locator(selector).first
        if resume_added:
            print("RESUME previously proved top geometry/resize/independent scroll/collapse/main→focus",flush=True)
            await expect(fg).to_be_visible(timeout=16000)
            after_meta=before_meta
            camera=await stable_camera(page)
        else:
            await expect(main.get_by_text("main-00.txt",exact=True)).to_be_visible(timeout=25000)
            await expect(pane.get_by_text("marked-00.txt",exact=True)).to_be_visible(timeout=25000)
            await expect(main.get_by_text("marked-00.txt",exact=True)).to_have_count(0)
            await expect(divider).to_have_attribute("aria-orientation","horizontal")
            root_rect=await rect(node);mr=await rect(main);pr=await rect(pane);dr=await rect(divider)
            assert abs(pr["x"]-mr["x"])<3 and abs(pr["width"]-mr["width"])<3
            assert pr["y"]<dr["y"]<mr["y"] and dr["width"]>dr["height"]*5
            assert before_meta["workingWidth"]==204
            old_height=float(await divider.get_attribute("aria-valuenow"))
            assert old_height==before_meta.get("workingHeight",153)
            print("FOCUS native upper geometry",pr,dr,mr,"legacy height",old_height,flush=True)
            await page.screenshot(path=out/"32-focus-top.png")
            camera=await stable_camera(page)
            start=await point(divider)
            await drag(page,start,(start[0],start[1]+38))
            changed=await persisted(page,lambda d:next(i["metadata"] for i in d["items"] if i["id"]=="focus-folder").get("workingHeight",0)>old_height,record=FIXTURE["focus"])
            after_meta=next(i["metadata"] for i in changed["items"] if i["id"]=="focus-folder")
            assert after_meta["workingWidth"]==204 and after_meta["workingFiles"]==before_meta["workingFiles"]
            assert positions(changed)==positions(before)
            assert await stable_camera(page)==camera
            assert (await rect(pane))["height"]>pr["height"]
            # Both input devices use the same top-zone resize convention.
            await divider.focus()
            await page.keyboard.press("ArrowDown")
            key_up=await persisted(page,lambda d:next(i["metadata"] for i in d["items"] if i["id"]=="focus-folder").get("workingHeight",0)>after_meta["workingHeight"],record=FIXTURE["focus"])
            assert next(i["metadata"]["workingHeight"] for i in key_up["items"] if i["id"]=="focus-folder")-after_meta["workingHeight"]==10
            await divider.focus();await page.keyboard.press("ArrowUp")
            await persisted(page,lambda d:next(i["metadata"] for i in d["items"] if i["id"]=="focus-folder").get("workingHeight",0)==after_meta["workingHeight"],record=FIXTURE["focus"])
            assert await stable_camera(page)==camera
            await page.screenshot(path=out/"33-focus-top-resized.png")
            # Each native collection scrolls independently. Focus scroll/collapse/open
            # restores its own prior position without changing the main collection.
            selector=".fl-rf-folder-list--virtual,.fl-rf-folder-grid--virtual"
            mg=main.locator(selector).first;fg=pane.locator(selector).first
            scroll=lambda el:el.evaluate("e=>e.scrollTop")
            await page.mouse.move(*(await point(mg)));await page.mouse.wheel(0,450);await page.wait_for_timeout(350)
            mtop=await scroll(mg);assert mtop>0 and await scroll(fg)==0
            await page.mouse.move(*(await point(fg)));await page.mouse.wheel(0,300);await page.wait_for_timeout(350)
            ftop=await scroll(fg);assert ftop>0 and abs(await scroll(mg)-mtop)<2
            await pane.get_by_role("button",name="收起焦点区",exact=True).click()
            rail=node.get_by_role("button",name="展开焦点区",exact=True)
            await expect(rail).to_be_visible(timeout=6000)
            rr=await rect(rail);assert rr["width"]>rr["height"]*4 and rr["y"]<root_rect["y"]+root_rect["height"]*.25
            assert await stable_camera(page)==camera
            await page.screenshot(path=out/"34-focus-top-collapsed.png")
            await rail.click();await expect(pane).to_be_visible(timeout=6000)
            assert (await rect(pane))["y"]<(await rect(main))["y"]
            await page.wait_for_timeout(350)
            assert abs(await scroll(fg)-ftop)<3
            await page.mouse.move(*(await point(mg)));await page.mouse.wheel(0,-9999);await page.wait_for_timeout(300)
            await page.mouse.move(*(await point(fg)));await page.mouse.wheel(0,-9999);await page.wait_for_timeout(300)
            source=main.get_by_text("main-00.txt",exact=True)
            await expect(source).to_be_visible(timeout=6000)
            target=await point(pane,.55,.65)
            assert await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-working-folder]')?.dataset.workingFolder",target)=="focus-folder"
            await drag(page,source,target)
            await persisted(page,lambda d:"main-00.txt" in next(i["metadata"]["workingFiles"] for i in d["items"] if i["id"]=="focus-folder"),record=FIXTURE["focus"])
            await expect(main.get_by_text("main-00.txt",exact=True)).to_have_count(0)
        # A virtual overscan item may count as Playwright visible even if a different
        # card receives its coordinates. Require the real pointer hit and source pane.
        added=pane.get_by_text("main-00.txt",exact=True)
        await page.mouse.move(*(await point(fg)));await page.mouse.wheel(0,-9999);await page.wait_for_timeout(350)
        start=None
        for attempt in range(30):
            if await added.count():
                candidate=await added.bounding_box()
                if candidate:
                    xy=(candidate["x"]+candidate["width"]*.45,candidate["y"]+candidate["height"]*.5)
                    hit=await page.evaluate("""([x,y])=>{const e=document.elementFromPoint(x,y);
                      const row=e?.closest('.fl-rf-folder-list-row,.fl-rf-folder-tile');
                      return {row:row?.textContent.trim(),focus:e?.closest('[data-working-folder]')?.dataset.workingFolder}}""",xy)
                    if hit.get("focus")=="focus-folder" and "main-00.txt" in (hit.get("row") or ""):
                        start=xy;print("FOCUS return source actual hit",hit,xy,flush=True);break
            await page.mouse.move(*(await point(fg)));await page.mouse.wheel(0,140)
            await page.wait_for_timeout(170)
        assert start is not None,"Focus return source could not be physically revealed"
        end=await point(main,.5,.55)
        target_hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-folder-pane-main]')?.dataset.folderPaneMain",end)
        print("FOCUS return target actual hit",target_hit,end,flush=True)
        assert target_hit=="focus-folder"
        async def capture_return_hint():
            await page.wait_for_timeout(180)
            print("FOCUS live drop hint",await page.locator("[data-pane-drag-over='true']").count(),flush=True)
            await page.screenshot(path=out/"35a-focus-top-return-drag.png")
        await drag(page,start,end,during=capture_return_hint)
        await persisted(page,lambda d:"main-00.txt" not in next(i["metadata"]["workingFiles"] for i in d["items"] if i["id"]=="focus-folder"),record=FIXTURE["focus"])
        await page.mouse.move(*(await point(mg)));await page.mouse.wheel(0,-9999);await page.wait_for_timeout(300)
        await expect(main.get_by_text("main-00.txt",exact=True)).to_be_visible(timeout=8000)
        await expect(pane.get_by_text("main-00.txt",exact=True)).to_have_count(0)
        source_check("focus drag both directions is metadata only")
        await page.screenshot(path=out/"35-focus-top-drag-restored.png")
        saved=document(FIXTURE["focus"])
        saved_meta=next(i["metadata"] for i in saved["items"] if i["id"]=="focus-folder")
        assert len(json.loads(saved_meta["workingFiles"]))==len(json.loads(before_meta["workingFiles"]))-(1 if resume_added else 0)
        assert saved_meta["workingHeight"]==after_meta["workingHeight"]
        assert saved_meta["workingOpen"] is True
        await open_focus(page,out)
        await expect(divider).to_be_visible(timeout=10000)
        assert abs(float(await divider.get_attribute("aria-valuenow"))-saved_meta["workingHeight"])<.001
        await expect(pane.get_by_text("marked-00.txt",exact=True)).to_be_visible(timeout=12000)
        await expect(main.get_by_text("marked-00.txt",exact=True)).to_have_count(0)
        await page.screenshot(path=out/"36-focus-top-reopened.png")
        print("FOCUS PASS: legacy marks, top split Y resize, independent scroll, collapse/reopen, physical both-way mark and return, unchanged camera/node/disk",flush=True)

    def ensure_gap_fixture(out):
        root=FIXTURE["files"]/"gap"
        key="expanded-gap";title="合成间距迁移项目"
        file=root/".filelane/project.json"
        if not file.exists():
            folders_={i:root/i for i in ("G1","G2","G3")}
            folders_["GChild"]=folders_["G1"]/"GChild"
            for i,folder in folders_.items():asset(folder/"sample.txt",f"Synthetic {i}")
            p1=pane("G1",folders_["G1"]);p1["nested"]=split("gap-child-divider","x",300,{"kind":"body"},pane("GChild",folders_["GChild"]))
            tree=split("gap-y","y",430,split("gap-x","x",600,p1,pane("G2",folders_["G2"])),pane("G3",folders_["G3"]))
            nodes=[folder_node("G1","G1",folders_["G1"],0,0,300,430),
                   folder_node("GChild","GChild",folders_["GChild"],300,0,300,430),
                   folder_node("G2","G2",folders_["G2"],600,0,600,430),
                   folder_node("G3","G3",folders_["G3"],0,430,1200,530)]
            notes=dict(id="gap-free",kind="note",title="间距外自由节点",sourcePath=None,archiveSource=None,mimeType=None,
                       position=dict(x=-250,y=30),size=dict(width=180,height=120),rotation=0,zIndex=2,parentGroupId=None,
                       displayUrl=None,loadedLod="lod0",metadata=dict(content="Keep stable."))
            nodes.append(notes)
            rec=make_record(root,title,key,nodes,dict(version=1,width=1200,height=960,root=tree,closed={},returns={}),[])
            for rel,sha in fingerprints(FIXTURE["files"]).items():
                if rel.startswith("gap/"):EXPECTED[rel]=sha
            source_check("added isolated legacy gap fixture")
            (out/"source-current.json").write_text(json.dumps(EXPECTED,ensure_ascii=False,indent=2),encoding="utf8")
        else:
            assert json.loads(file.read_text(encoding="utf8"))["name"]==title
            rec=dict(id=key,name=title,rootPath=str(root),workspaceFilePath=str(file),createdAt=STAMP,lastOpenedAt=STAMP)
        FIXTURE["gap"]=rec
        return rec

    async def gap_case(page,out):
        rec=ensure_gap_fixture(out)
        records=[FIXTURE["primary"],FIXTURE["secondary"],rec]
        if "focus" in FIXTURE:records.append(FIXTURE["focus"])
        await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify(r))",records)
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
        await open_record(page,rec)
        root=page.get_by_test_id("workbench-root")
        await page.get_by_role("button",name="定位主工作台",exact=True).click()
        camera=await stable_camera(page)
        def rw(id_):return page.locator(f'.react-flow__node[data-id="{id_}"]')
        async def spacing():
            zoom=await page.locator(".react-flow__viewport").evaluate("v=>new DOMMatrix(getComputedStyle(v).transform).a")
            p1,c,p2,p3=await rect(rw("G1")),await rect(rw("GChild")),await rect(rw("G2")),await rect(rw("G3"))
            vals=[(p2["x"]-(c["x"]+c["width"]))/zoom,
                  (p3["y"]-(p1["y"]+p1["height"]))/zoom,
                  (c["x"]-(p1["x"]+p1["width"]))/zoom]
            print("GAP actual horizontal/vertical/nested world px",vals,"zoom",zoom,flush=True)
            assert abs(vals[0]-16)<1 and abs(vals[1]-16)<1 and abs(vals[2])<1
        await spacing()
        await page.screenshot(path=out/"29-gap-migrated.png")
        before=document(rec)
        free_before=positions(before)["gap-free"]
        divide=page.get_by_test_id("workbench-divider-gap-y")
        await divide.focus()
        old=await divide.get_attribute("aria-valuenow")
        await page.keyboard.press("ArrowDown")
        await page.wait_for_timeout(1000)
        final=await persisted(page,lambda d:layout(d)["root"].get("gap")==16 and layout(d)["root"]["first"].get("gap")==16,record=rec)
        assert "gap" not in layout(final)["root"]["first"]["first"]["nested"] or layout(final)["root"]["first"]["first"]["nested"]["gap"]==0
        assert positions(final)["gap-free"]==free_before
        final_position=float(await divide.get_attribute("aria-valuenow"))
        assert abs(final_position-float(old)-16)<1
        assert layout(final)["width"]==1200 and layout(final)["height"]==960
        await spacing()
        assert await stable_camera(page)==camera
        await page.screenshot(path=out/"30-gap-divider.png")
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
        await open_record(page,rec)
        await page.get_by_role("button",name="定位主工作台",exact=True).click()
        await stable_camera(page);await spacing()
        await page.screenshot(path=out/"31-gap-reopened.png")
        source_check("gap visual migration does not touch files")
        print("GAP PASS: native v1 migrated horizontal/vertical 16, nested flush zero, divider and stable camera/free node, persisted/reopen",flush=True)

    async def thumbs_case(page,out):
        await open_record(page,FIXTURE["primary"])
        await page.get_by_role("button",name="定位主工作台",exact=True).click()
        await stable_camera(page)
        before=await persisted(page,lambda d:layout(d)["root"].get("gap")==16)
        def node(id_):return page.locator(f'.react-flow__node[data-id="{id_}"]')
        def slider(id_):return page.locator(f'input[type="range"][data-folder-grid-size="{id_}"]')
        def meta(doc,id_):return next(i["metadata"] for i in doc["items"] if i["id"]==id_)
        def pref(doc,id_):return meta(doc,id_).get("folderGridTileSize",84)
        async def val(loc):return float(await loc.input_value())
        async def size(container):
            grid=container.locator(".fl-rf-folder-grid--virtual").first
            tile=grid.locator(".fl-rf-folder-tile").first
            await expect(tile).to_be_visible(timeout=12000)
            return await tile.evaluate("e=>parseFloat(getComputedStyle(e).width)")
        async def drag_slider(loc,ratio):
            await expect(loc).to_be_visible(timeout=10000)
            rr=await rect(loc)
            min_=float(await loc.get_attribute("min"));max_=float(await loc.get_attribute("max"))
            old=await val(loc);rel=(old-min_)/(max_-min_)
            x=rr["x"]+max(5,min(rr["width"]-5,rr["width"]*rel));y=rr["y"]+rr["height"]*.5
            tx=rr["x"]+max(5,min(rr["width"]-5,rr["width"]*ratio))
            hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('input[type=range]')?.dataset.folderGridSize",[x,y])
            print("THUMB slider input hit",hit,"width",rr["width"],"start",old,flush=True)
            assert hit==await loc.get_attribute("data-folder-grid-size")
            await drag(page,(x,y),(tx,y))
            result=await val(loc)
            assert result!=old,f"Actual range drag did not move {old}"
            return result
        a,b,c=slider("A"),slider("B"),slider("C")
        await expect(a).to_be_visible(timeout=10000)
        await expect(b).to_be_visible(timeout=10000)
        await expect(c).to_be_visible(timeout=10000)
        before_sizes={k:await size(node(k)) for k in ("A","B","C")}
        old={k:await val(slider(k)) for k in ("A","B","C")}
        print("THUMB initial values/sizes",old,before_sizes,flush=True)
        assert old=={k:float(pref(before,k)) for k in ("A","B","C")}
        camera=await stable_camera(page)
        av=await drag_slider(a,.78 if old["A"]<130 else .26)
        changed=await persisted(page,lambda d:pref(d,"A")==av)
        assert pref(changed,"B")==old["B"] and pref(changed,"C")==old["C"]
        assert await val(b)==old["B"] and await val(c)==old["C"]
        assert abs(await size(node("A"))-av)<1
        assert abs(await size(node("B"))-before_sizes["B"])<1
        assert positions(changed)==positions(before) and await stable_camera(page)==camera
        await b.focus();await page.keyboard.press("ArrowLeft")
        bv=await val(b)
        assert bv==old["B"]-4
        second=await persisted(page,lambda d:pref(d,"B")==bv)
        assert abs(await size(node("B"))-bv)<1 and abs(await size(node("A"))-av)<1
        assert pref(second,"C")==old["C"] and len({av,bv,old["C"]})==3
        assert positions(second)==positions(before) and await stable_camera(page)==camera
        await page.screenshot(path=out/"37-thumbnails-independent-managed.png")
        # Canvas zoom is distinct from the saved logical tile size.
        await page.locator(".react-flow__controls-zoomin").click();await stable_camera(page)
        assert await val(a)==av and await val(b)==bv
        assert abs(await size(node("A"))-av)<1 and abs(await size(node("B"))-bv)<1
        await open_record(page,FIXTURE["secondary"])
        await open_record(page,FIXTURE["primary"])
        await page.get_by_role("button",name="定位主工作台",exact=True).click();await stable_camera(page)
        assert await val(a)==av and await val(b)==bv and await val(c)==old["C"]
        assert abs(await size(node("A"))-av)<1 and abs(await size(node("B"))-bv)<1
        await page.screenshot(path=out/"38-thumbnails-managed-reopened.png")
        # Existing marked focus files use exactly the same logical grid size
        # as the lower ordinary collection of one *free* folder card.
        free=await open_focus(page,out)
        main=free.locator('.fl-rf-folder-body[data-folder-pane-main="focus-folder"]')
        pane=free.locator('.fl-working[data-working-folder="focus-folder"]')
        await expect(pane).to_be_visible(timeout=15000)
        header=free.locator(".fl-rf-folder-header").first
        await header.click();await page.get_by_label("显示方式",exact=True).first.select_option("grid")
        await persisted(page,lambda d:meta(d,"focus-folder").get("viewMode")=="grid",record=FIXTURE["focus"])
        old_free=await persisted(page,lambda d:bool(meta(d,"focus-folder")),record=FIXTURE["focus"])
        f=slider("focus-folder")
        await expect(f).to_be_visible(timeout=8000)
        fs=await val(f);fcamera=await stable_camera(page)
        assert abs(await size(main)-fs)<1 and abs(await size(pane)-fs)<1
        await f.focus();await page.keyboard.press("ArrowRight")
        fv=await val(f);assert fv==fs+4
        saved=await persisted(page,lambda d:pref(d,"focus-folder")==fv,record=FIXTURE["focus"])
        assert abs(await size(main)-fv)<1 and abs(await size(pane)-fv)<1
        assert positions(saved)==positions(old_free)
        assert await stable_camera(page)==fcamera
        assert meta(saved,"focus-folder")["workingFiles"]==meta(old_free,"focus-folder")["workingFiles"]
        await page.screenshot(path=out/"39-thumbnails-free-and-focus.png")
        await open_focus(page,out)
        await expect(f).to_be_visible(timeout=10000)
        assert await val(f)==fv and abs(await size(main)-fv)<1 and abs(await size(pane)-fv)<1
        await page.screenshot(path=out/"40-thumbnails-free-reopened.png")
        await open_record(page,FIXTURE["primary"])
        assert await val(a)==av and await val(b)==bv and await val(c)==old["C"]
        source_check("per-folder thumbnail operations are presentation metadata only")
        print("THUMB PASS: true managed range drag and keyboard, independent A/B/C, zoom/reopen stable, free folder focus/main same size and project isolation",flush=True)

    return {"relation-panel":relation_panel_case,"highlight":highlight_case,"focus":focus_case,"gap":gap_case,"thumbs":thumbs_case}
