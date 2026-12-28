"""Isolated native WebView2 canvas benchmark. Requires Python playwright and psutil."""
import argparse, asyncio, hashlib, json, math, os, re, socket, subprocess, tempfile, time, urllib.request, uuid
from pathlib import Path
from playwright.async_api import async_playwright
import psutil

LEGACY_READER = os.environ.get("FILELANE_P6_LEGACY_READER") == "1"
SAMPLING_VERSION = "4-hold-transform-translate-quiet-save" if LEGACY_READER else "5-nonblocking-observer"

ROOT = Path(tempfile.gettempdir()) / "filelane-p6-private"
EXE = Path(__file__).resolve().parents[1] / "src-tauri/target/debug/filelane-p6-private.exe"

def fixture(count, run):
    root = ROOT / "fixtures" / run / str(count)
    meta = root / ".filelane"
    meta.mkdir(parents=True, exist_ok=True)
    cols = math.ceil(math.sqrt(count))
    stamp = "2026-01-01T00:00:00Z"
    items = [{"id":f"n{i}","kind":"note","title":f"样本 {i}","sourcePath":None,
              "archiveSource":None,"mimeType":None,"position":{"x":100+(i%cols)*250,"y":80+(i//cols)*160},
              "size":{"width":200,"height":120},"rotation":0,"zIndex":1,"parentGroupId":None,
              "displayUrl":None,"loadedLod":"lod0","metadata":{}} for i in range(count)]
    doc={"version":1,"name":f"P6-{count}","rootPath":str(root),"viewport":{"x":0,"y":0,"zoom":1,
         "width":1280,"height":840,"bounds":{"minX":0,"minY":0,"maxX":10000,"maxY":5000}},
         "items":items,"relations":[],"savedAt":stamp}
    (meta/"project.json").write_text(json.dumps(doc,ensure_ascii=False),encoding="utf-8")
    return {"id":f"p6-{run}-{count}","name":f"P6-{count}","rootPath":str(root),
            "workspaceFilePath":str(meta/"project.json"),"createdAt":stamp,"lastOpenedAt":stamp}

def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        return s.getsockname()[1]

async def endpoint(p, proc):
    deadline=time.monotonic()+45
    while time.monotonic()<deadline:
        if proc.poll() is not None: raise RuntimeError(f"private app exited {proc.returncode}")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{p}/json/version",timeout=1) as r:
                return json.load(r)
        except OSError: await asyncio.sleep(.2)
    raise TimeoutError("private WebView2 CDP endpoint did not start")

async def stable(page):
    return await page.evaluate("""() => new Promise((resolve,reject)=>{
      let last='', same=0, start=performance.now();
      function tick(t){const el=document.querySelector('.react-flow__viewport');
        const v=el && getComputedStyle(el).transform;
        if(v && v===last) same++; else same=0;
        last=v; if(same>=12) resolve(v);
        else if(t-start>20000) reject(Error('viewport did not stabilize'));
        else requestAnimationFrame(tick);
      } requestAnimationFrame(tick);
    })""")

async def transform(page):
    return await page.evaluate("""() => {const e=document.querySelector('.react-flow__viewport');
      const m=new DOMMatrix(getComputedStyle(e).transform); return {x:m.e,y:m.f,zoom:m.a};}""")

async def visible_node(page):
    return await page.evaluate("""() => {
      const canvas=document.querySelector('.react-flow').getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node')].map(el=>{
        const b=el.getBoundingClientRect();const x=b.left+b.width/2,y=b.top+b.height/2;
        return {id:el.getAttribute('data-id'),x,y,dist:Math.hypot(x-(canvas.left+canvas.width/2),y-(canvas.top+canvas.height/2))};
      }).filter(p=>p.x>canvas.left+20 && p.x<canvas.right-20 && p.y>canvas.top+20 && p.y<canvas.bottom-20)
        .sort((a,b)=>a.dist-b.dist)[0]?.id;
    }""")

async def edit_zoom(page, node_id):
    for _ in range(5):
        v=await transform(page)
        if abs(v["zoom"]-1)<.035: return
        box=await page.locator(f'.react-flow__node[data-id="{node_id}"]').bounding_box()
        if not box: raise RuntimeError("n0 not visible for zoom")
        x=box["x"]+box["width"]/2; y=box["y"]+box["height"]/2
        await page.mouse.move(x,y)
        delta=-math.log2(1/v["zoom"])/.002
        await page.mouse.wheel(0,delta)
        await stable(page)
    raise RuntimeError(f"could not reach edit zoom: {await transform(page)}")

def profile_top(profile):
    nodes={n["id"]:n for n in profile["nodes"]}
    totals={}
    for n,dt in zip(profile.get("samples",[]),profile.get("timeDeltas",[])):
        f=nodes[n]["callFrame"]; key=(f.get("functionName") or "(anonymous)",f.get("url",""),f.get("lineNumber",-1))
        totals[key]=totals.get(key,0)+dt
    return [{"function":k[0],"url":k[1],"line":k[2]+1,"ms":round(v/1000,2)}
            for k,v in sorted(totals.items(),key=lambda x:-x[1])[:12]]

def workspace_files(path):
    return (Path(path), Path(str(path)+".v2"))

def workspace_stamp(path):
    stamps=[]
    for p in workspace_files(path):
        try:
            s=p.stat()
            stamps.append((str(p),s.st_mtime_ns,s.st_size))
        except FileNotFoundError:
            pass
    return stamps

async def wait_workspace_quiet(path, quiet_seconds=1.5, timeout=8):
    stamp=workspace_stamp(path)
    last_change=time.monotonic()
    deadline=last_change+timeout
    while time.monotonic()<deadline:
        await asyncio.sleep(.1)
        now=time.monotonic()
        current=workspace_stamp(path)
        if current!=stamp:
            stamp=current
            last_change=now
        elif now-last_change>=quiet_seconds:
            return stamp,True
    return stamp,False

def shared_workspace_text(path):
    """Do not turn an acceptance observer into a conflicting file owner on Windows."""
    if os.name != "nt" or LEGACY_READER:
        return path.read_text(encoding="utf-8-sig")
    import ctypes, msvcrt
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    # GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
    # OPEN_EXISTING. Atomic writers may replace the pathname while we read our handle.
    handle = create(str(path), 0x80000000, 7, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        code = ctypes.get_last_error()
        if code in (2, 3):
            raise FileNotFoundError(str(path))
        raise ctypes.WinError(code)
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        close = kernel.CloseHandle
        close.argtypes = [wintypes.HANDLE]
        close.restype = wintypes.BOOL
        close(handle)
        raise
    with os.fdopen(fd, "r", encoding="utf-8-sig") as stream:
        return stream.read()


def workspace_document(path):
    # FileLane uses the sidecar if it exists. Limit reads to this run's fixture.
    for p in reversed(workspace_files(path)):
        try:
            return json.loads(shared_workspace_text(p))
        except FileNotFoundError:
            pass
    raise FileNotFoundError(path)

def saved_position(path, node_id):
    try:
        return next((item["position"] for item in workspace_document(path)["items"]
                     if item["id"]==node_id),None)
    except (OSError, json.JSONDecodeError):
        return None

async def wait_saved_position(path, node_id, previous, expected, tolerance, timeout):
    deadline=time.monotonic()+timeout
    pos=None
    while time.monotonic()<deadline:
        pos=saved_position(path,node_id)
        if pos is not None and pos!=previous and math.hypot(pos["x"]-expected["x"],pos["y"]-expected["y"])<=tolerance:
            return pos,True
        await asyncio.sleep(.15)
    return pos,False

async def viewport_coverage(page, document, vp):
    dom=await page.evaluate("""() => {
      const c=document.querySelector('.react-flow').getBoundingClientRect();
      const nodes=[...document.querySelectorAll('.react-flow__node')];
      let intersecting=0;
      for(const node of nodes){const b=node.getBoundingClientRect();
        if(b.width>0&&b.height>0&&b.right>c.left&&b.left<c.right&&b.bottom>c.top&&b.top<c.bottom)intersecting++;
      }
      return {width:c.width,height:c.height,mounted_nodes:nodes.length,intersecting_nodes:intersecting};
    }""")
    model_nodes=document["items"]
    w,h,z=dom["width"],dom["height"],vp["zoom"]
    inside=0
    for item in model_nodes:
        left=vp["x"]+item["position"]["x"]*z; top=vp["y"]+item["position"]["y"]*z
        right=left+item["size"]["width"]*z; bottom=top+item["size"]["height"]*z
        if left>=-.5 and top>=-.5 and right<=w+.5 and bottom<=h+.5:
            inside+=1
    return {**dom,"model_nodes":len(model_nodes),"model_fully_inside":inside,
            "full_graph_fits":inside==len(model_nodes)}

async def measure(page, mode, duration, workspace, profile_enabled=True):
    fit=page.locator(".react-flow__controls-fitview")
    await fit.click(timeout=15000)
    await stable(page)
    node_id=await visible_node(page)
    if not node_id: raise RuntimeError("no visible node in fitted viewport")
    if mode=="edit": await edit_zoom(page,node_id)
    vp=await transform(page)
    _,quiet_before_drag=await wait_workspace_quiet(workspace)
    if not quiet_before_drag: raise RuntimeError("fixture workspace did not stabilize before drag")
    document=workspace_document(workspace)
    previous=saved_position(workspace,node_id)
    if previous is None: raise RuntimeError(f"{node_id} missing from fixture")
    coverage=await viewport_coverage(page,document,vp)
    node=page.locator(f'.react-flow__node[data-id="{node_id}"]')
    before=await node.bounding_box()
    if not before: raise RuntimeError("n0 not rendered")
    x=before["x"]+before["width"]*.45
    y=before["y"]+min(12,before["height"]*.3)
    if not (0<x<1280 and 0<y<840): raise RuntimeError(f"n0 outside viewport: {before}")
    await page.evaluate("""(args) => {
      window.__p6?.cleanup?.();
      const m=window.__p6={frames:[], saves:[], running:true, phase:'armed', positions:[], latency:[], lastInput:null};
      const internals=window.__TAURI_INTERNALS__;
      if(!internals?.invoke) throw Error('Tauri invoke unavailable');
      const original=internals.invoke;
      const wrapped=(...call)=>{if(call[0]==='ipc_invoke' && call[1]?.command==='host:save-workspace')
        m.saves.push({t:performance.now(),phase:m.phase,path:call[1]?.payload?.path});
        return original.apply(internals,call);};
      const descriptor=Object.getOwnPropertyDescriptor(internals,'invoke');
      if(descriptor?.writable||descriptor?.set){try{internals.invoke=wrapped;}catch{}}
      m.canObserveSave=internals.invoke===wrapped;
      const el=document.querySelector('.react-flow__node[data-id="'+CSS.escape(args.id)+'"]');
      if(!el) throw Error('measurement target disappeared');
      const position=()=>el.isConnected?`${el.style.transform}|${el.style.translate}`:null;
      m.startPosition=position();
      m.onDown=(e)=>{if(e.button===0&&m.phase==='armed'){m.phase='held';m.down=performance.now();}};
      m.onUp=(e)=>{if(m.phase==='held'){m.phase='released';m.up=performance.now();m.endPosition=position();m.cancelled=e.type==='pointercancel';}};
      m.onMove=(e)=>{if(m.phase==='held' && (e.buttons&1))m.lastInput=performance.now();};
      window.addEventListener('pointerdown',m.onDown,true);
      window.addEventListener('pointerup',m.onUp,true);
      window.addEventListener('pointercancel',m.onUp,true);
      window.addEventListener('pointermove',m.onMove,true);
      m.cleanup=()=>{m.running=false;
        if(internals.invoke===wrapped)internals.invoke=original;
        for(const [event,fn] of [['pointerdown',m.onDown],['pointerup',m.onUp],['pointercancel',m.onUp],['pointermove',m.onMove]])window.removeEventListener(event,fn,true);};
      function frame(t){if(!m.running)return;
        if(m.phase==='held'){m.frames.push(t);
          m.positions.push(position());
          if(m.lastInput!==null){m.latency.push(Math.max(0,performance.now()-m.lastInput));m.lastInput=null;}
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }""",{"id":node_id})
    cdp=None
    cpu_top=[]
    pointer_down=False
    try:
        await page.mouse.move(x,y)
        if profile_enabled:
            cdp=await page.context.new_cdp_session(page)
            await cdp.send("Profiler.enable")
            await cdp.send("Profiler.setSamplingInterval",{"interval":2000})
            await cdp.send("Profiler.start")
        before_stamp=workspace_stamp(workspace)
        await page.mouse.down()
        pointer_down=True
        start=time.perf_counter()
        steps=max(20,round(duration*60))
        pointer_dx=min(100,before["width"]*.6+30)
        for i in range(1,steps+1):
            target=start+duration*i/steps
            await asyncio.sleep(max(0,target-time.perf_counter()))
            await page.mouse.move(x+pointer_dx*i/steps,y+35*i/steps)
        held_stamp=workspace_stamp(workspace)
        await page.mouse.up()
        pointer_down=False
        drag_wall_ms=(time.perf_counter()-start)*1000
        if cdp is not None:
            prof=await cdp.send("Profiler.stop")
            cpu_top=profile_top(prof["profile"])
            await cdp.detach()
            cdp=None
        await stable(page)
        after=await node.bounding_box()
        dx=after["x"]-before["x"] if after else None
        dy=after["y"]-before["y"] if after else None
        expected={"x":previous["x"]+dx/vp["zoom"],"y":previous["y"]+dy/vp["zoom"]} if after else None
        persisted,persistence_passed=await wait_saved_position(workspace,node_id,previous,expected,max(1.0,.5/vp["zoom"]),8) if expected else (None,False)
        after_release_stamp,quiet_after_release=await wait_workspace_quiet(workspace)
        data=await page.evaluate("""() => {const m=window.__p6;return {frames:m.frames,saves:m.saves,positions:m.positions,latency:m.latency,
          down:m.down,up:m.up,startPosition:m.startPosition,endPosition:m.endPosition,cancelled:m.cancelled,canObserveSave:m.canObserveSave};}""")
    finally:
        if pointer_down: await page.mouse.up()
        if cdp is not None: await cdp.detach()
        await page.evaluate("() => window.__p6?.cleanup?.()")
    frames=data["frames"]
    intervals=[b-a for a,b in zip(frames,frames[1:])]
    if not intervals: raise RuntimeError("no animation frames captured")
    ordered=sorted(intervals)
    changed=[]
    last=data["startPosition"]
    for i,pos in enumerate(data["positions"]):
        if pos is not None and pos!=last: changed.append(i)
        last=pos
    moving_intervals=[frames[b]-frames[a] for a,b in zip(changed,changed[1:])]
    latency=sorted(data["latency"])
    displacement=math.hypot(after["x"]-before["x"],after["y"]-before["y"]) if after else None
    saves=[s for s in data["saves"] if s.get("path") in [str(p) for p in workspace_files(workspace)]]
    can_observe_save=bool(data["canObserveSave"])
    held_saves=sum(s["phase"]=="held" for s in saves) if can_observe_save else None
    post_saves=sum(s["phase"]=="released" for s in saves) if can_observe_save else None
    hold_ms=(data["up"]-data["down"]) if data.get("up") is not None and data.get("down") is not None else None
    pointer_error=math.hypot(dx-pointer_dx,dy-35) if after else None
    return {"mode":mode,"viewport":vp,"coverage":coverage,"sampling_version":SAMPLING_VERSION,"cpu_profile_enabled":profile_enabled,
            "drag_wall_ms":round(drag_wall_ms,2),"pointer_held_ms":round(hold_ms,2) if hold_ms is not None else None,
            "requested_duration_ms":round(duration*1000,2),"frames":len(frames),"fps":round(1000*(len(frames)-1)/(frames[-1]-frames[0]),2),
            "frame_mean_ms":round(sum(intervals)/len(intervals),2),
            "frame_p95_ms":round(ordered[min(len(ordered)-1,math.ceil(len(ordered)*.95)-1)],2),
            "frame_max_ms":round(max(intervals),2),"moving_frames":len(changed),
            "moving_interval_mean_ms":round(sum(moving_intervals)/len(moving_intervals),2) if moving_intervals else None,
            "moving_interval_max_ms":round(max(moving_intervals),2) if moving_intervals else None,
            "input_to_raf_p95_ms":round(latency[min(len(latency)-1,math.ceil(len(latency)*.95)-1)],2) if latency else None,
            "save_invocations_during_drag":held_saves,"post_drag_save_count":post_saves,
            "ipc_save_observation":"wrapped-invoke" if can_observe_save else "not-supported: immutable invoke",
            "all_save_invocations":len(data["saves"]) if can_observe_save else None,"unexpected_save_path_count":len(data["saves"])-len(saves) if can_observe_save else None,
            "workspace_quiet_before_drag":quiet_before_drag,"workspace_quiet_after_release":quiet_after_release,
            "workspace_files_unchanged_while_held":held_stamp==before_stamp,
            "workspace_files_changed_after_release":after_release_stamp!=held_stamp,
            "node_id":node_id,"initial_world_position":previous,"rendered_final_world_position":expected,
            "persisted_final_world_position":persisted,"persistence_passed":persistence_passed,
            "position_signatures":{"before":data["startPosition"],"first":data["positions"][0],"middle":data["positions"][len(data["positions"])//2],"last":data["positions"][-1],"before_release":data.get("endPosition")},
            "pointer_cancelled":bool(data.get("cancelled")),"pointer_delta_screen":{"x":pointer_dx,"y":35},
            "rendered_delta_screen":{"x":dx,"y":dy},"final_pointer_error_screen_px":round(pointer_error,2) if pointer_error is not None else None,
            "node_displacement_screen_px":round(displacement,2) if displacement is not None else None,
            "valid_move":displacement is not None and displacement>2 and dx>0 and dy>0 and len(changed)>1 and hold_ms is not None and not data.get("cancelled"),"cpu_top":cpu_top}

async def main():
    global ROOT, EXE
    parser=argparse.ArgumentParser()
    parser.add_argument("--variant",default="private")
    parser.add_argument("--exe",type=Path,help="Override with a preserved native executable")
    parser.add_argument("--profile",action="store_true",help="Enable separate 2ms CDP CPU sampling (not comparable to unprofiled timing)")
    parser.add_argument("--sizes",default="100,1000,5000,10000")
    parser.add_argument("--modes",default="fit,edit")
    parser.add_argument("--duration",type=float,default=1.5)
    parser.add_argument("--output",default=str(ROOT/"results.jsonl"))
    args=parser.parse_args()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*",args.variant): parser.error("invalid variant")
    ROOT=Path(tempfile.gettempdir()) / f"filelane-p6-{args.variant}"
    EXE=args.exe.resolve() if args.exe else Path(__file__).resolve().parents[1] / f"src-tauri/target/debug/filelane-p6-{args.variant}.exe"
    if not EXE.is_file(): raise FileNotFoundError(EXE)
    with EXE.open("rb") as f: executable_sha256=hashlib.file_digest(f,"sha256").hexdigest()
    ROOT.mkdir(parents=True,exist_ok=True)
    run=uuid.uuid4().hex[:10]
    records=[fixture(int(n),run) for n in args.sizes.split(",")]
    debug_port=port()
    env=os.environ.copy()
    env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"]=f"--remote-debugging-port={debug_port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"
    env["WEBVIEW2_USER_DATA_FOLDER"]=str(ROOT/("webview-"+run))
    proc=subprocess.Popen([str(EXE)],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        await endpoint(debug_port,proc)
        async with async_playwright() as p:
            browser=await p.chromium.connect_over_cdp(f"http://127.0.0.1:{debug_port}")
            page=next(pg for ctx in browser.contexts for pg in ctx.pages if "tauri.localhost" in pg.url)
            await page.evaluate("(records)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify(records))}",records)
            for rec in records:
                await page.reload(wait_until="domcontentloaded")
                await page.get_by_role("button",name="项目",exact=True).click(timeout=30000)
                await page.locator(".fl-project-home").get_by_text(rec["name"],exact=True).first.click(timeout=30000)
                await page.locator(".react-flow__node").first.wait_for(timeout=60000)
                await stable(page)
                for mode in args.modes.split(","):
                    result=await measure(page,mode,args.duration,rec["workspaceFilePath"],args.profile)
                    result.update({"size":int(rec["name"].split("-")[-1]),"run":run,
                                   "runtime":"native WebView2 debug build","variant":args.variant,"executable_sha256":executable_sha256,
                                   "target_fps":{100:60,1000:60,5000:45,10000:30}.get(int(rec["name"].split("-")[-1]))})
                    line=json.dumps(result,ensure_ascii=False)
                    print(line,flush=True)
                    with open(args.output,"a",encoding="utf8") as f: f.write(line+"\n")
    finally:
        proc.terminate()
        try: proc.wait(timeout=8)
        except subprocess.TimeoutExpired: proc.kill(); proc.wait()
if __name__=="__main__": asyncio.run(main())
