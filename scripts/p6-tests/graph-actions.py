"""Project switch, real Shift-box selection/Delete/undo, edge/undo, zoom and Escape drag cancellation.
All generated projects, assets, app data and screenshots for this test stay in a unique OS TEMP directory.
"""
import asyncio,importlib.util,json,math,os,pathlib,subprocess,sys,tempfile,uuid
from playwright.async_api import async_playwright
from pathlib import Path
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
b.ROOT=Path(tempfile.gettempdir())/f'filelane-p6-final-actions-{variant}';b.ROOT.mkdir(exist_ok=True)
run=uuid.uuid4().hex[:10];out=b.ROOT/run;out.mkdir()
r1=h.fixture(1000,run,'standard');r2=h.fixture(100,run,'standard')
path=r1['workspaceFilePath']
def compact(i):
 return {'n':i['native_nodes'],'s':i['hybrid_static_count'],'layers':i['hybrid_layers'],'map':i['minimap_nodes'],'selected':i['selected'],'edges':i['edge_dom'],'zoom':i['zoom'],'area':i['viewport_canvas']}
async def info(p):
 return {'stage':compact(await h.stage_info(p)),'matrix':await b.transform(p)}
def center(rect):return(rect['x']+rect['width']/2,rect['y']+rect['height']/2)
async def fit(p):
 await p.locator('.react-flow__controls-fitview').click(timeout=15000)
 await b.stable(p)
async def wait_disk(p,predicate,timeout=15):
 for _ in range(int(timeout*5)):
  d=b.workspace_document(path)
  if predicate(d):return d,True
  await p.wait_for_timeout(200)
 return b.workspace_document(path),False
async def switch(p,record,reload=False):
 if reload:
  await p.reload(wait_until='domcontentloaded')
  await p.get_by_role('button',name='项目',exact=True).click(timeout=30000)
 else:
  await p.get_by_role('tab',name='项目主页',exact=True).click(timeout=30000)
 await p.locator('.fl-project-home').get_by_text(record['name'],exact=True).first.click(timeout=30000)
 await p.locator('.react-flow__viewport').wait_for(timeout=60000)
 await p.locator('.react-flow__minimap-node').first.wait_for(timeout=60000)
 await b.stable(p)
async def model_native(p,id):
 doc=b.workspace_document(path);item=next(i for i in doc['items'] if i['id']==id)
 i=await h.stage_info(p);v=await b.transform(p);rect=h.screen_rect(item,v,i['viewport_canvas'])
 x,y=center(rect);await p.mouse.move(x,y);n=p.locator(f'{h.NATIVE}[data-id="{id}"]')
 await n.wait_for(timeout=8000);await n.locator('.fl-rf-note-body').wait_for(timeout=8000)
 return n
async def blank_corner(p,areas=None):
 i=await h.stage_info(p);a=i['viewport_canvas'];v=await b.transform(p);d=b.workspace_document(path)
 points=await p.evaluate("""([x,y,w,h])=>{let out=[];for(let iy=45;iy<h-110;iy+=5)for(let ix=60;ix<w-130;ix+=5){const el=document.elementFromPoint(x+ix,y+iy);if(el?.classList.contains('react-flow__pane'))out.push([x+ix,y+iy]);if(out.length>=120)return out;}return out;}""",[a['x'],a['y'],a['width'],a['height']])
 for x,y in points:
  end=(x+85,y+60);selected=[]
  for q in d['items']:
   r=h.screen_rect(q,v,a)
   if r['x']>=x and r['y']>=y and r['x']+r['width']<=end[0] and r['y']+r['height']<=end[1]:selected.append(q['id'])
  if len(selected)>=5:return (x,y,end,selected)
 raise RuntimeError('no valid unobscured selection rect')
async def hit_port(n,kind):
 t=n.locator(f'[data-port="{kind}"]')
 await t.wait_for(timeout=5000)
 q=await t.evaluate("""e=>{const b=e.getBoundingClientRect(),out=[];for(let y=1;y<10;y++)for(let x=1;x<10;x++){const px=b.left+b.width*x/10,py=b.top+b.height*y/10,t=document.elementFromPoint(px,py);if(t===e||e.contains(t))out.push([px,py]);}return out;}""")
 if not q:raise RuntimeError('no physically hit-testable port '+kind)
 return q[len(q)//2]
async def run_tests(p):
 results={}
 await p.evaluate("(r)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify(r))}",[r1,r2])
 await switch(p,r1,True);await fit(p);await h.arm_cold(p,r1,'standard')
 a=await info(p)
 await switch(p,r2);await fit(p);b2=await info(p)
 await switch(p,r1);await fit(p);await h.arm_cold(p,r1,'standard')
 a2=await info(p)
 results['switch']={'first':a,'other':b2,'return':a2,'same_camera':a['matrix']==a2['matrix'] and a['stage']['area']==a2['stage']['area'],'map_restored':a2['stage']['map']==1000}
 print('SWITCH',json.dumps(results['switch'],ensure_ascii=False),flush=True)
 # Original XYFlow Shift rectangular selection. Starting on pane and holding
 # modifier must enter full native before hit-test; actual dragged rectangle.
 x,y,end,predicted=await blank_corner(p)
 await p.mouse.move(x,y)
 await p.keyboard.down('Shift')
 await p.mouse.down();await p.mouse.move(*end,steps=18)
 held=await info(p)
 await p.mouse.up();await p.keyboard.up('Shift');await p.wait_for_timeout(300)
 selected=await info(p)
 got=selected['stage']['selected'];results['box']={'expected_full':predicted,'actual':got,'during': held,'after':selected,'matches':sorted(got)==sorted(predicted)}
 print('BOX',json.dumps(results['box'],ensure_ascii=False),flush=True)
 await p.screenshot(path=str(out/'box.png'),timeout=30000)
 # Delete and undo on the real selected items; if key binding is unsupported,
 # report it honestly rather than mutating model.
 if got:
  await p.keyboard.press('Delete')
  d,deleted=await wait_disk(p,lambda doc: all(i['id'] not in got for i in doc['items']))
  results['delete']={'removed':deleted,'model_count':len(d['items']),'selected_ids':got}
  if deleted:
   await p.get_by_role('button',name='撤销',exact=True).click()
   d,restored=await wait_disk(p,lambda doc:len(doc['items'])==1000 and set(got)<=set(i['id'] for i in doc['items']))
   results['undo']={'restored':restored,'model_count':len(d['items'])}
  print('DELETE_UNDO',json.dumps({k:v for k,v in results.items() if k in ('delete','undo')}),flush=True)
 await p.keyboard.press('Escape')
 # Select target via genuine mouse click and hover. Low zoom handles should
 # become real, connection must enter native model and be undoable on disk.
 await fit(p)
 n=await model_native(p,'n495')
 axy=await hit_port(n,'out')
 await p.mouse.move(*axy);await p.mouse.down();await p.mouse.move(axy[0]+5,axy[1]+8,steps=5)
 await p.wait_for_timeout(300)
 held=await info(p)
 t=p.locator(f'{h.NATIVE}[data-id="n496"]')
 if not await t.count():t=await model_native(p,'n496')
 target=await hit_port(t,'in')
 await p.mouse.move(*target,steps=12)
 await p.wait_for_timeout(200)
 valid=await p.evaluate("""()=>[...document.querySelectorAll('.react-flow__handle.valid')].map(e=>e.dataset.nodeid)""")
 await p.mouse.up()
 d,linked=await wait_disk(p,lambda q:any(e['sourceId']=='n495' and e['targetId']=='n496' for e in q['relations']))
 results['edge']={'held':held,'valid':valid,'linked':linked,'relations':d['relations'],'after':await info(p)}
 if linked:
  await p.get_by_role('button',name='撤销',exact=True).click()
  d,undone=await wait_disk(p,lambda q:not q['relations'])
  results['edge']['undo']=undone
 print('EDGE',json.dumps(results['edge'],ensure_ascii=False),flush=True)
 # Verify selected card stays normal at 100%, then original fit exactly.
 await p.keyboard.press('Escape');await fit(p)
 nid=await h.model_visible_node(p,path);n=p.locator(f'{h.NATIVE}[data-id="{nid}"]')
 v0=await info(p)
 await b.edit_zoom(p,nid);v1=await info(p)
 await fit(p);nid=await h.model_visible_node(p,path);v2=await info(p)
 results['zoom']={'start':v0,'edit':v1,'return':v2,'matrix_same':v0['matrix']==v2['matrix']}
 print('ZOOM',json.dumps(results['zoom'],ensure_ascii=False),flush=True)
 # Actual cancellation, no source writes while held. Same prior method.
 n=p.locator(f'{h.NATIVE}[data-id="{nid}"]')
 box=await n.bounding_box();x=box['x']+box['width']*.45;y=box['y']+box['height']*.3
 stamp,_=await b.wait_workspace_quiet(path);initial=b.saved_position(path,nid)
 await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+18,y+12,steps=10);await p.wait_for_timeout(200)
 held=await n.bounding_box();await p.keyboard.press('Escape');await p.wait_for_timeout(200);await p.mouse.up();await b.stable(p);await p.wait_for_timeout(1500)
 final=await n.bounding_box();persisted=b.saved_position(path,nid)
 results['cancel']={'id':nid,'start':box,'held':held,'end':final,'model_initial':initial,'model_after':persisted,'file_stamp_same':stamp==b.workspace_stamp(path)}
 print('CANCEL',json.dumps(results['cancel'],ensure_ascii=False),flush=True)
 await p.screenshot(path=str(out/'final.png'),timeout=30000)
 return results
async def main():
 port=b.port();env=os.environ.copy()
 env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=f'--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'
 env['WEBVIEW2_USER_DATA_FOLDER']=str(out/'profile')
 proc=subprocess.Popen([str(root/f'src-tauri/target/debug/filelane-p6-{variant}.exe')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 try:
  await b.endpoint(port,proc)
  async with async_playwright() as pw:
   br=await pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
   p=next(pg for ctx in br.contexts for pg in ctx.pages if 'tauri.localhost' in pg.url)
   result=await run_tests(p);(out/'results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
 finally:
  proc.terminate()
  try:proc.wait(timeout=8)
  except subprocess.TimeoutExpired:proc.kill();proc.wait()
  print('EVIDENCE',out,flush=True)
asyncio.run(main())

