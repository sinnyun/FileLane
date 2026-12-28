"""Trusted CDP stylus protocol drag; record compatibility mouse events, actual movement and persistence.
All generated projects, assets, app data and screenshots for this test stay in a unique OS TEMP directory.
"""
import asyncio,hashlib,importlib.util,json,os,subprocess,sys,tempfile,uuid
from pathlib import Path
from playwright.async_api import async_playwright
root=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('h',root/'scripts/canvas-p6-hybrid-acceptance.py')
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h);b=h.base
import argparse, re
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("variant", nargs="?", default="production2", help="Name of a previously built isolated filelane-p6-<variant>.exe")
args=parser.parse_args()
variant=args.variant
if not re.fullmatch(r"[a-z0-9][a-z0-9-]*",variant): parser.error("invalid isolated variant")
if not (root/f"src-tauri/target/debug/filelane-p6-{variant}.exe").is_file(): parser.error("isolated executable missing; use scripts/build-canvas-p6.ps1 first")
b.ROOT=Path(tempfile.gettempdir())/f'filelane-p6-pen-drag-{variant}';b.ROOT.mkdir(exist_ok=True)
run=uuid.uuid4().hex[:10];out=b.ROOT/run;out.mkdir()
rec=h.fixture(1000,run,'standard');path=rec['workspaceFilePath']
async def diag(p):
 item,box,vp,x,y,away,initial,before,native_before=await h.arm_cold(p,rec,'standard')
 id=item['id'];n=p.locator(f'{h.NATIVE}[data-id="{id}"]')
 orig=b.saved_position(path,id);stamp,_=await b.wait_workspace_quiet(path)
 await p.evaluate("""id=>{window.penLog={events:[],frames:[],down:false};let log=window.penLog;for(let t of ['pointerdown','pointerup','pointercancel','pointermove','mousedown','mouseup','mousemove','click'])window.addEventListener(t,e=>{if(log.down||t==='pointerdown'){log.events.push({t,trusted:e.isTrusted,pointer:e.pointerType||null,buttons:e.buttons,id:e.target?.closest?.('.react-flow__node[data-id]')?.dataset.id||null,x:e.clientX,y:e.clientY});}if(t==='pointerdown')log.down=true;if(t==='pointerup'||t==='pointercancel')log.down=false},{capture:true});const tick=ts=>{if(log.down){let n=document.querySelector('.react-flow__node[data-id="'+id+'"]');log.frames.push([ts,n?.style.transform+'|'+n?.style.translate]);}requestAnimationFrame(tick)};requestAnimationFrame(tick);}""",id)
 cdp=await p.context.new_cdp_session(p)
 try:
  await cdp.send('Input.dispatchMouseEvent',dict(type='mousePressed',x=x,y=y,button='left',buttons=1,clickCount=1,pointerType='pen',force=.5))
  await p.wait_for_timeout(150)
  for k in range(1,31):
   await cdp.send('Input.dispatchMouseEvent',dict(type='mouseMoved',x=x+45*k/30,y=y+35*k/30,buttons=1,pointerType='pen',force=.5))
   await asyncio.sleep(.027)
  held=b.workspace_stamp(path);hold_info=await h.stage_info(p);held_box=await n.bounding_box() if await n.count() else None
  await cdp.send('Input.dispatchMouseEvent',dict(type='mouseReleased',x=x+45,y=y+35,button='left',buttons=0,clickCount=1,pointerType='pen'))
  await b.stable(p);await p.wait_for_timeout(1800)
  final=await n.bounding_box() if await n.count() else None
  now=b.saved_position(path,id)
  af=await h.stage_info(p);events=await p.evaluate('()=>window.penLog')
  data=dict(variant=variant,target=id,static_cold=before['hybrid_layer'] and not native_before,before_native=before['native_nodes'],after_native=af['native_nodes'],selected=af['selected'],orig_box=box,held_box=held_box,final_box=final,orig_model=orig,after_model=now,model_moved=now!=orig,viewport_before=vp,viewport_after=await b.transform(p),disk_unchanged_during_drag=stamp==held,event_counts={k:sum(e['t']==k for e in events['events']) for k in set(e['t'] for e in events['events'])},events=events['events'],actual_position_changes=len(set(f[1] for f in events['frames'])),frame_count=len(events['frames']))
  print(json.dumps(data,ensure_ascii=False),flush=True)
  (out/'result.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
  await p.screenshot(path=str(out/'pen-drag.png'))
 finally:await cdp.detach()
async def main():
 port=b.port();env=os.environ.copy();env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=f'--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows';env['WEBVIEW2_USER_DATA_FOLDER']=str(out/'profile')
 proc=subprocess.Popen([str(root/f'src-tauri/target/debug/filelane-p6-{variant}.exe')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 try:
  await b.endpoint(port,proc)
  async with async_playwright() as pw:
   br=await pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
   p=next(pg for ctx in br.contexts for pg in ctx.pages if 'tauri.localhost' in pg.url)
   await p.evaluate("(r)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))}",rec)
   await h.open_rec(p,rec);await diag(p)
 finally:
  proc.terminate()
  try:proc.wait(timeout=8)
  except subprocess.TimeoutExpired:proc.kill();proc.wait()
  print('EVIDENCE',out,flush=True)
asyncio.run(main())

