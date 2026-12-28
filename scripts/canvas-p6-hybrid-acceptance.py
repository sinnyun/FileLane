"""FileLane opt-in hybrid experiment: isolated native Windows verification.

Compare the same scenarios and input against a preserved round13 executable.
No source/feature flags are changed: the candidate itself must expose the
enabled renderer. All generated assets, workspace JSON, screenshots and app
profiles are isolated in the OS temporary directory.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import importlib.util
import json
import math
import os
import re
import subprocess
import tempfile
import uuid
from pathlib import Path
from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("p6_v5", HERE / "canvas-p6-benchmark.py")
base = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(base)
ORIGINAL_FIXTURE = base.fixture
ORIGINAL_COVERAGE = base.viewport_coverage
NATIVE = ".react-flow__node[data-id]"
HYBRID = "canvas[data-filelane-hybrid]"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+VZPkAAAAASUVORK5CYII=")

def fixture(count: int, run: str, scenario: str) -> dict:
    rec = ORIGINAL_FIXTURE(count, run)
    path = Path(rec["workspaceFilePath"])
    doc = json.loads(path.read_text(encoding="utf-8"))
    items = doc["items"]
    # Same logical model; a separate compact geometry allows all ten thousand
    # actual notes to fit with 5% min zoom, unlike original 200x120 grid.
    if scenario in ("compact", "compact96", "mixed-cluster", "mixed-interleaved"):
        columns = math.ceil(math.sqrt(count))
        for i, n in enumerate(items):
            n["position"] = dict(x=100 + (i % columns) * 140, y=80 + (i // columns) * 106)
            n["size"] = dict(width=124, height=96 if scenario == "compact96" else 88)
    if scenario in ("dense", "dense-mixed"):
        # Existing graph relationships, never disconnected because of LOD.
        stride = math.ceil(math.sqrt(count))
        for i in range(count):
            for j in (i + 1, i + stride):
                if j >= count or (j == i + 1 and j % stride == 0):
                    continue
                doc["relations"].append(dict(id=f"e-{i}-{j}", sourceId=f"n{i}", targetId=f"n{j}",
                    kind="reference", label=None, sourceHandle="out", targetHandle="in"))
    if scenario in ("mixed", "mixed-empty", "mixed-cluster", "mixed-interleaved", "mixed-overlap", "dense-mixed", "overlap", "guard"):
        files = Path(rec["rootPath"]) / "synthetic-assets"
        files.mkdir()
        # Native filesystem references in the test workspace only.
        for i in range(min(24, count // 3)):
            idx = (i * max(1,count//24) + count//48) if scenario == "mixed-interleaved" else count // 2 + i
            if idx >= count:
                break
            n = items[idx]
            if i % 3 == 0:
                path_i = files / f"sample-{i}.png"
                path_i.write_bytes(PNG)
                n.update(kind="image", title=path_i.name, sourcePath=str(path_i), mimeType="image/png")
            elif i % 3 == 1:
                path_i = files / f"sample-{i}.txt"
                path_i.write_text(f"isolated synthetic file {i}", encoding="utf-8")
                n.update(kind="file", title=path_i.name, sourcePath=str(path_i), mimeType="text/plain")
            else:
                path_i = files / f"folder-{i}"
                path_i.mkdir()
                if scenario not in ("mixed-empty","mixed-cluster","mixed-interleaved","mixed-overlap"):
                    (path_i / "child.txt").write_text("isolated synthetic child", encoding="utf-8")
                n.update(kind="folder", title=path_i.name, sourcePath=str(path_i), mimeType=None)
            if scenario == "mixed-cluster":
                n["position"] = dict(x=14300,y=100+i*220)
        if scenario == "guard":
            items[1]["metadata"]["locked"] = True
            items[2]["rotation"] = 17
            parent=items[4]
            parent.update(kind="group", title="synthetic group", size=dict(width=340,height=210))
            items[5].update(parentGroupId=parent["id"],position=dict(x=parent["position"]["x"]+20,y=parent["position"]["y"]+30))
        items[3]["metadata"]["content"] = "multiline fixture\nsecond line"
        if scenario in ("overlap","mixed-overlap"):
            k = count // 2
            native = items[k]
            same_z = items[k - 1]
            above = items[k - 2]
            same_z.update(position=dict(native["position"]), zIndex=native["zIndex"])
            above.update(position=dict(native["position"]), zIndex=native["zIndex"] + 2)
    if scenario == "overlap-notes":
        k = count // 2
        under, same_z, above = items[k], items[k-1], items[k-2]
        same_z.update(position=dict(under["position"]), zIndex=under["zIndex"])
        above.update(position=dict(under["position"]), zIndex=under["zIndex"]+2)
    path.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return rec

def fixture_summary(rec: dict, scenario: str) -> dict:
    """Fingerprint the generated model and synthetic assets, not local paths."""
    doc = json.loads(Path(rec["workspaceFilePath"]).read_text(encoding="utf-8-sig"))
    root = Path(doc["rootPath"])
    doc["rootPath"] = "<fixture-root>"
    kinds: dict[str, int] = {}
    for item in doc["items"]:
        kinds[item["kind"]] = kinds.get(item["kind"], 0) + 1
        if item.get("sourcePath"):
            item["sourcePath"] = str(Path(item["sourcePath"]).relative_to(root)).replace("\\", "/")
    assets = []
    asset_root = root / "synthetic-assets"
    if asset_root.is_dir():
        for file in sorted(asset_root.rglob("*")):
            rel = file.relative_to(root).as_posix()
            if file.is_file():
                with file.open("rb") as stream:
                    assets.append([rel, hashlib.file_digest(stream, "sha256").hexdigest()])
            elif file.is_dir():
                assets.append([rel, "<directory>"])
    canonical = json.dumps({"model": doc, "assets": assets}, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return {
        "fixture_sha256": hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
        "scenario": scenario,
        "model_nodes": len(doc["items"]),
        "model_relations": len(doc["relations"]),
        "node_kinds": kinds,
        "synthetic_asset_entries": len(assets),
        "model_bounds": {
            "minX": min(i["position"]["x"] for i in doc["items"]),
            "minY": min(i["position"]["y"] for i in doc["items"]),
            "maxX": max(i["position"]["x"] + i["size"]["width"] for i in doc["items"]),
            "maxY": max(i["position"]["y"] + i["size"]["height"] for i in doc["items"]),
        },
    }


async def stage_info(page) -> dict:
    return await page.evaluate("""() => {
       const c=document.querySelector('.react-flow'), layers=[...document.querySelectorAll('canvas[data-filelane-hybrid]')], layer=layers[0];
       const rect=c.getBoundingClientRect();
       const native=[...c.querySelectorAll('.react-flow__node[data-id]')];
       const minimap=[...c.querySelectorAll('.react-flow__minimap-node')];
       return {
         viewport_canvas: {x:rect.x,y:rect.y,width:rect.width,height:rect.height},
         zoom:new DOMMatrix(getComputedStyle(c.querySelector('.react-flow__viewport')).transform).a,
         native_nodes:native.length, native_ids_sample:native.slice(0,12).map(n=>n.dataset.id),
         selected:native.filter(n=>n.classList.contains('selected')).map(n=>n.dataset.id),
         minimap_nodes:minimap.length, edge_dom:c.querySelectorAll('.react-flow__edge').length,
         hybrid_layer:!!layer, hybrid_layers:layers.length,
         hybrid_static_count:layers.reduce((sum,el)=>sum+Number(el.dataset.staticCount||0),0),
         hybrid_attributes:layer?Object.fromEntries([...layer.attributes].map(a=>[a.name,a.value])):null,
         all_hybrid_layers:layers.map(el=>({attrs:Object.fromEntries([...el.attributes].map(a=>[a.name,a.value])),bounds:el.getBoundingClientRect().toJSON()})),
         hybrid_bounds:layer?layer.getBoundingClientRect().toJSON():null,
         save_state:document.querySelector('.fl-save-pill')?.textContent,
         summary:document.querySelector('[data-testid=lineage-overlay]')?.textContent,
       };
    }""")

def screen_rect(item: dict, vp: dict, area: dict) -> dict:
    z = vp["zoom"]
    return dict(x=area["x"] + vp["x"] + item["position"]["x"] * z,
                y=area["y"] + vp["y"] + item["position"]["y"] * z,
                width=item["size"]["width"] * z,
                height=item["size"]["height"] * z)

def pick_model(doc: dict, vp: dict, area: dict, excluded=None) -> tuple[dict, dict]:
    candidates = []
    cx, cy = area["x"] + area["width"] / 2, area["y"] + area["height"] / 2
    for item in doc["items"]:
        if excluded and item["id"] in excluded:
            continue
        if item["kind"] != "note" or item.get("parentGroupId") or item["rotation"] or item["metadata"].get("locked"):
            continue
        r = screen_rect(item, vp, area)
        x, y = r["x"] + r["width"] / 2, r["y"] + r["height"] / 2
        if area["x"] + 20 < x < area["x"] + area["width"] - 20 and area["y"] + 20 < y < area["y"] + area["height"] - 20:
            candidates.append((math.hypot(x - cx, y - cy), item["id"], item, r))
    if not candidates:
        raise RuntimeError("no valid visible model note")
    _, _, item, rect = min(candidates, key=lambda p:(p[0],p[1]))
    return item, rect

async def model_visible_node(page, path: str) -> str:
    """Use complete model for target lookup, then physically hover both builds.

    The candidate may not mount the target originally. On the baseline this
    identical pointer action is performed too. Cold first click is a separate
    test, not silently turned into hover by performance measurement.
    """
    info = await stage_info(page)
    vp = await base.transform(page)
    document=base.workspace_document(path)
    excluded=set()
    for _ in range(150):
        item, rect = pick_model(document,vp,info["viewport_canvas"],excluded)
        x = rect["x"] + rect["width"] * .45
        y = rect["y"] + min(12,rect["height"] * .3)
        # A selected node's native floating toolbar can obscure the mathematically
        # most central card. Never bypass real DOM occlusion or claim it a bug.
        hit=await page.evaluate("""([x,y])=>{const e=document.elementFromPoint(x,y);return {pane:e?.classList?.contains('react-flow__pane'),node:e?.closest?.('.react-flow__node[data-id]')?.dataset.id}}""",[x,y])
        if hit.get("pane") or hit.get("node")==item["id"]:
            break
        excluded.add(item["id"])
    else:
        raise RuntimeError("no unobscured note hit point")
    await page.mouse.move(x, y)
    target = page.locator(f'{NATIVE}[data-id="{item["id"]}"]')
    await target.wait_for(timeout=5000)
    actual = await target.bounding_box()
    if not actual or math.hypot(actual["x"] - rect["x"], actual["y"] - rect["y"]) > 1.5:
        raise RuntimeError(f"native hover materialization wrong position: {item['id']} {actual} vs {rect}")
    return item["id"]

async def coverage(page, document, vp):
    r = await ORIGINAL_COVERAGE(page, document, vp)
    info = await stage_info(page)
    r.update(info)
    # Distinguish fully visible MODEL items from mounted native DOM.
    area = info["viewport_canvas"]
    visible = 0
    for item in document["items"]:
        b = screen_rect(item, vp, area)
        if b["x"] < area["x"] + area["width"] and b["x"] + b["width"] > area["x"] and b["y"] < area["y"] + area["height"] and b["y"] + b["height"] > area["y"]:
            visible += 1
    r["intersecting_model_nodes"] = visible
    return r

async def open_rec(page, rec):
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_role("button", name="项目", exact=True).click(timeout=30000)
    await page.locator(".fl-project-home").get_by_text(rec["name"], exact=True).first.click(timeout=30000)
    await page.locator(".react-flow__viewport").wait_for(timeout=60000)
    await page.locator(".react-flow__minimap-node").first.wait_for(timeout=60000)
    await base.stable(page)

async def arm_cold(page, rec, scenario):
    """Arm the hybrid renderer at a different physical point, then return
    actual model coordinates of the untouched target and its DOM existence."""
    await page.locator(".react-flow__controls-fitview").click(timeout=15000)
    await base.stable(page)
    initial = await stage_info(page)
    doc = base.workspace_document(rec["workspaceFilePath"])
    vp = await base.transform(page)
    item, b = pick_model(doc, vp, initial["viewport_canvas"])
    if scenario in ("overlap", "overlap-notes", "mixed-overlap"):
        # Upper note has z+2, sharing exact position with the underlying card.
        item = doc["items"][len(doc["items"]) // 2 - 2]
        b = screen_rect(item, vp, initial["viewport_canvas"])
    x = b["x"] + b["width"] * .45
    y = b["y"] + b["height"] * .3
    away = await page.evaluate("""([x,y])=>{
      const r=document.querySelector('.react-flow').getBoundingClientRect();
      for(let iy=24;iy<r.height-24;iy+=30)for(let ix=24;ix<r.width-24;ix+=30){
        let px=r.left+ix,py=r.top+iy;
        if(Math.hypot(px-x,py-y)<80)continue;
        let t=document.elementFromPoint(px,py);
        if(t?.classList.contains('react-flow__pane'))return [px,py];
      }return null
    }""",[x,y])
    if not away:
        raise RuntimeError("no other pane point to arm pointer modality")
    await page.mouse.move(*away)
    await page.wait_for_timeout(300)
    before = await stage_info(page)
    native_before = bool(await page.locator(f'{NATIVE}[data-id="{item["id"]}"]').count())
    return item,b,vp,x,y,away,initial,before,native_before

async def cold_click(page, rec, outdir: Path, scenario="standard", action="click"):
    """Actual browser mouse input. Never call DOM dispatchEvent, never set
    the application's private state or generate a replacement trusted event.
    """
    item,b,vp,x,y,away,initial,before,native_before = await arm_cold(page,rec,scenario)
    cdp = await page.context.new_cdp_session(page)
    try:
        left = action != "right"
        btn = "left" if left else "right"
        buttons = 1 if left else 2
        await page.evaluate("""()=>{window.coldEvents=[];for(const n of ["pointerdown","mousedown","pointerup","mouseup","click","contextmenu","dblclick"]){window.addEventListener(n,e=>window.coldEvents.push({n,trusted:e.isTrusted,id:e.target?.closest?.('.react-flow__node[data-id]')?.dataset.id||null,tag:e.target?.className?.toString()?.slice(0,60),x:e.clientX,y:e.clientY}),{capture:true});}}""")
        if action == "tab":
            await page.keyboard.press("Tab")
        elif action == "touch":
            await cdp.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[{"x":x,"y":y,"id":1}]})
            await page.wait_for_timeout(400)
            await cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
        elif action == "pen":
            await cdp.send("Input.dispatchMouseEvent",dict(type="mousePressed",x=x,y=y,button="left",buttons=1,clickCount=1,pointerType="pen",force=.5))
            await page.wait_for_timeout(400)
            await cdp.send("Input.dispatchMouseEvent",dict(type="mouseReleased",x=x,y=y,button="left",buttons=0,clickCount=1,pointerType="pen"))
        else:
            await cdp.send("Input.dispatchMouseEvent", dict(type="mousePressed",x=x,y=y,button=btn,buttons=buttons,clickCount=1))
            await cdp.send("Input.dispatchMouseEvent", dict(type="mouseReleased",x=x,y=y,button=btn,buttons=0,clickCount=1))
        if action == "double":
            await cdp.send("Input.dispatchMouseEvent", dict(type="mousePressed",x=x,y=y,button=btn,buttons=buttons,clickCount=2))
            await cdp.send("Input.dispatchMouseEvent", dict(type="mouseReleased",x=x,y=y,button=btn,buttons=0,clickCount=2))
        await page.wait_for_timeout(400)
        keyboard_move=None
        if action == "keyboard-move":
            focus_before=await page.evaluate("()=>({id:document.activeElement?.closest?.('.react-flow__node[data-id]')?.dataset.id,tag:document.activeElement?.outerHTML?.slice(0,120)})")
            previous=base.saved_position(rec["workspaceFilePath"],item["id"])
            await page.keyboard.press("ArrowRight")
            await page.wait_for_timeout(2500)
            persisted=base.saved_position(rec["workspaceFilePath"],item["id"])
            keyboard_move={"previous":previous,"persisted":persisted,"focus_before":focus_before,
                           "moved":persisted!=previous}
        after = await stage_info(page)
        menu = page.locator(".fl-context-menu")
        node = page.locator(f'{NATIVE}[data-id="{item["id"]}"]')
        editor = node.locator("textarea.fl-rf-note-textarea")
        events = await page.evaluate("()=>window.coldEvents")
        await page.screenshot(path=str(outdir / f"first-{action}-{item['id']}.png"),timeout=30000)
        return dict(action=action,expected_id=item["id"],clicked=[x,y],armed_at=away,initial=initial,before=before,after=after,
                    target_native_before=native_before,static_cold_click_exercised=before["hybrid_layer"] and not native_before,
                    first_click_selected=after["selected"] == [item["id"]],menu_text=await menu.inner_text() if await menu.is_visible() else None,
                    node_editor_visible=await editor.is_visible(),trusted_events=events,keyboard_move=keyboard_move,
                    focused=await page.evaluate("()=>({id:document.activeElement?.closest?.('.react-flow__node[data-id]')?.dataset.id,tag:document.activeElement?.outerHTML?.slice(0,200)})"))
    finally:
        await cdp.detach()

async def cold_drag(page,rec,outdir:Path,scenario="standard",duration=1.5):
    item,b,vp,x,y,away,initial,before,native_before = await arm_cold(page,rec,scenario)
    path=rec["workspaceFilePath"]
    before_stamp,_=await base.wait_workspace_quiet(path)
    await page.evaluate("""id=>{let m=window.coldDrag={t:[],pos:[],native:[],running:true,held:false,events:[]};const position=()=>{const el=document.querySelector('.react-flow__node[data-id="'+CSS.escape(id)+'"]');return el?el.style.transform+'|'+el.style.translate:null;};const ev=e=>m.events.push({name:e.type,t:performance.now(),trusted:e.isTrusted,id:e.target?.closest?.('.react-flow__node[data-id]')?.dataset.id||null,tag:e.target?.className?.toString()?.slice(0,60)});window.addEventListener('pointerdown',e=>{ev(e);m.down=performance.now();m.held=true;},{capture:true,once:true});window.addEventListener('pointerup',e=>{ev(e);m.up=performance.now();m.held=false;},{capture:true,once:true});window.addEventListener('pointercancel',e=>{ev(e);m.up=performance.now();m.cancelled=true;m.held=false;},{capture:true,once:true});const frame=t=>{if(!m.running)return;if(m.held){m.t.push(t);m.pos.push(position());}requestAnimationFrame(frame);};requestAnimationFrame(frame);}""",item["id"])
    step_count=max(20,round(duration*60))
    dx = min(100,b["width"]*.6+30)
    dy = 35
    cdp = await page.context.new_cdp_session(page)
    down = False
    try:
        await cdp.send("Input.dispatchMouseEvent",dict(type="mousePressed",x=x,y=y,button="left",buttons=1,clickCount=1))
        down = True
        start = asyncio.get_running_loop().time()
        for i in range(1,step_count+1):
            target = start + duration*i/step_count
            await asyncio.sleep(max(0,target-asyncio.get_running_loop().time()))
            await cdp.send("Input.dispatchMouseEvent",dict(type="mouseMoved",x=x+dx*i/step_count,y=y+dy*i/step_count,buttons=1,pointerType="mouse"))
        held_stamp=base.workspace_stamp(path)
        await cdp.send("Input.dispatchMouseEvent",dict(type="mouseReleased",x=x+dx,y=y+dy,button="left",buttons=0,clickCount=1))
        down=False
        await base.stable(page)
        native = page.locator(f'{NATIVE}[data-id="{item["id"]}"]')
        box = await native.bounding_box() if await native.count() else None
        expected = None
        persisted = base.saved_position(path,item["id"])
        passed = False
        if box:
            expected={"x":item["position"]["x"]+(box["x"]-b["x"])/vp["zoom"],"y":item["position"]["y"]+(box["y"]-b["y"])/vp["zoom"]}
            persisted,passed = await base.wait_saved_position(path,item["id"],item["position"],expected,max(1,.5/vp["zoom"]),8)
        after=await stage_info(page)
        data=await page.evaluate("()=>{window.coldDrag.running=false;return window.coldDrag;}")
        await page.screenshot(path=str(outdir / f"first-drag-{item['id']}.png"),timeout=30000)
        intervals=[t2-t1 for t1,t2 in zip(data["t"],data["t"][1:])]
        previous=None; changed=[]
        for i,value in enumerate(data["pos"]):
            if value is not None and previous != value:
                changed.append(i)
            previous=value
        move_gaps=[data["t"][j]-data["t"][i] for i,j in zip(changed,changed[1:])]
        return dict(action="drag",expected_id=item["id"],armed_at=away,initial=initial,before=before,after=after,
                    target_native_before=native_before,static_cold_drag_exercised=before["hybrid_layer"] and not native_before,
                    selected=after["selected"],actual_final_box=box,expected_position=expected,persisted_position=persisted,
                    persistence_passed=passed,workspace_files_unchanged_while_held=before_stamp==held_stamp,
                    actual_position_changes=len(changed),frame_max_ms=max(intervals,default=None),
                    moving_interval_mean_ms=sum(move_gaps)/len(move_gaps) if move_gaps else None,
                    pointer_hold_ms=data.get("up",0)-data.get("down",0),events=data["events"],cancelled=data.get("cancelled",False))
    finally:
        if down:
            await cdp.send("Input.dispatchMouseEvent",dict(type="mouseReleased",x=x,y=y,button="left",buttons=0,clickCount=1))
        await cdp.detach()

async def run_once(args, index):
    base.ROOT = Path(tempfile.gettempdir()) / f"filelane-p6-hybrid-check-{args.variant}"
    base.ROOT.mkdir(parents=True,exist_ok=True)
    run = uuid.uuid4().hex[:10]
    outdir = (args.evidence_dir or base.ROOT / "evidence") / run
    outdir.mkdir(parents=True)
    recs = [fixture(n, run, args.scenario) for n in args.parsed_sizes]
    summaries = {rec["id"]: fixture_summary(rec, args.scenario) for rec in recs}
    port = base.port()
    env = os.environ.copy()
    env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"
    env["WEBVIEW2_USER_DATA_FOLDER"] = str(base.ROOT / ("webview-" + run))
    proc = subprocess.Popen([str(args.exe)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        await base.endpoint(port, proc)
        async with async_playwright() as p:
            browser = await p.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
            page = next(pg for ctx in browser.contexts for pg in ctx.pages if "tauri.localhost" in pg.url)
            await page.evaluate("(records)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify(records))}", recs)
            for rec in recs:
                await open_rec(page, rec)
                size = int(rec["name"].split("-")[-1])
                if args.cold_click or args.cold_action:
                    action=args.cold_action or "click"
                    result = await (cold_drag(page,rec,outdir,args.scenario,args.duration) if action=="drag" else cold_click(page,rec,outdir,args.scenario,action))
                    line = json.dumps({"run":run,"scenario":args.scenario,"size":size,"variant":args.variant,
                                       "executable_sha256":args.sha,"fixture":summaries[rec["id"]],"cold_click":result},ensure_ascii=False)
                    print(line, flush=True)
                    with args.output.open("a",encoding="utf-8") as f: f.write(line+"\n")
                    # Keep cold click separate from drag sample's initial state.
                    continue
                async def resolve(page):
                    return await model_visible_node(page, rec["workspaceFilePath"])
                base.visible_node = resolve
                base.viewport_coverage = coverage
                for mode in args.modes.split(","):
                    result = await base.measure(page, mode, args.duration, rec["workspaceFilePath"], False)
                    phase = await page.evaluate("""() => {
                      const m=window.__p6;
                      if(!m||!m.frames.length)return null;
                      const d=[];let prior=m.startPosition;
                      m.positions.forEach((p,i)=>{if(p!==null&&p!==prior)d.push(i);prior=p;});
                      const moves=d.slice(1).map((i,k)=>m.frames[i]-m.frames[d[k]]).sort((a,b)=>a-b);
                      const gaps=m.frames.slice(1).map((t,i)=>({start:m.frames[i]-m.down,end:t-m.down,ms:t-m.frames[i]})).sort((a,b)=>b.ms-a.ms);
                      return {first_move_ms:d.length?m.frames[d[0]]-m.down:null,move_p95_ms:moves.length?moves[Math.ceil(moves.length*.95)-1]:null,longest:gaps.slice(0,4)};
                    }""")
                    result.update(size=size, run=run, index=index, variant=args.variant, scenario=args.scenario, phase=phase,
                                  executable_sha256=args.sha, fixture=summaries[rec["id"]],
                                  sampling_protocol="V5 + same model-target physical hover on both binaries")
                    line = json.dumps(result,ensure_ascii=False)
                    print(line,flush=True)
                    with args.output.open("a",encoding="utf-8") as f:
                        f.write(line+"\n")
                    if args.screenshot:
                        await page.screenshot(path=str(outdir / f"{size}-{mode}.png"), timeout=30000)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()

async def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--variant",required=True)
    parser.add_argument("--exe",type=Path)
    parser.add_argument("--sizes",default="100,1000,5000,10000")
    parser.add_argument("--modes",default="fit,edit")
    parser.add_argument("--scenario",choices=("standard","compact","compact96","dense","mixed","mixed-empty","mixed-cluster","mixed-interleaved","mixed-overlap","dense-mixed","overlap","overlap-notes","guard"),default="standard")
    parser.add_argument("--repeat",type=int,default=1)
    parser.add_argument("--duration",type=float,default=1.5)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--cold-click",action="store_true")
    parser.add_argument("--cold-action",choices=("click","drag","right","double","tab","touch","pen","keyboard-move"))
    parser.add_argument("--screenshot",action="store_true")
    parser.add_argument("--evidence-dir",type=Path, help="Copy screenshots directly into this directory; fixture and WebView data stay in TEMP")
    parser.add_argument("--fixture-only",action="store_true", help="Generate and fingerprint synthetic fixtures only; do not launch an application")
    args=parser.parse_args()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*",args.variant):
        parser.error("invalid variant")
    if args.repeat < 1 or args.duration <= 0:
        parser.error("repeat and duration must be positive")
    try:
        args.parsed_sizes = [int(n) for n in args.sizes.split(",")]
        if not all(1 <= n <= 100000 for n in args.parsed_sizes) or len(set(args.parsed_sizes)) != len(args.parsed_sizes):
            raise ValueError
    except ValueError:
        parser.error("sizes must contain unique integers from 1 to 100000")
    if any(mode not in ("fit", "edit") for mode in args.modes.split(",")):
        parser.error("modes must be fit, edit, or fit,edit")
    args.output = args.output.resolve()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.evidence_dir is not None:
        args.evidence_dir = args.evidence_dir.resolve()
    if args.fixture_only:
        base.ROOT = Path(tempfile.gettempdir()) / f"filelane-p6-hybrid-check-{args.variant}"
        for index in range(args.repeat):
            run = uuid.uuid4().hex[:10]
            for n in args.parsed_sizes:
                rec = fixture(n, run, args.scenario)
                row = {"fixture_only": True, "run": run, "index": index, "variant": args.variant, "size": n,
                       **fixture_summary(rec, args.scenario)}
                line = json.dumps(row, ensure_ascii=False)
                print(line, flush=True)
                with args.output.open("a", encoding="utf-8") as stream:
                    stream.write(line + "\n")
        return
    args.exe = (args.exe or HERE.parent / f"src-tauri/target/debug/filelane-p6-{args.variant}.exe").resolve()
    if not args.exe.is_file():
        raise FileNotFoundError(args.exe)
    with args.exe.open("rb") as f:
        args.sha=hashlib.file_digest(f,"sha256").hexdigest()
    for index in range(args.repeat):
        await run_once(args,index)

if __name__=="__main__":
    asyncio.run(main())

