"""Diagnostic only: inject a 2D context refusal in the isolated page to verify native rendering fallback.
All generated projects, assets, app data and screenshots for this test stay in a unique OS TEMP directory.
"""
import asyncio,base64,hashlib,importlib.util,json,os,subprocess,sys,tempfile,uuid
from pathlib import Path
from playwright.async_api import async_playwright
root=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('hybrid',root/'scripts/canvas-p6-hybrid-acceptance.py')
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
b=h.base
import argparse, re
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("variant", nargs="?", default="production2", help="Name of a previously built isolated filelane-p6-<variant>.exe")
args=parser.parse_args()
variant=args.variant
if not re.fullmatch(r"[a-z0-9][a-z0-9-]*",variant): parser.error("invalid isolated variant")
if not (root/f"src-tauri/target/debug/filelane-p6-{variant}.exe").is_file(): parser.error("isolated executable missing; use scripts/build-canvas-p6.ps1 first")
b.ROOT=Path(tempfile.gettempdir())/f'filelane-p6-mixed-actions-{variant}';b.ROOT.mkdir(exist_ok=True)
run=uuid.uuid4().hex[:10];out=b.ROOT/run;out.mkdir()
rec=h.fixture(1000,run,'mixed-empty')
path=rec['workspaceFilePath']
initial=b.workspace_document(path)
files={i['id']:{'kind':i['kind'],'path':i['sourcePath']} for i in initial['items'] if i['sourcePath']}
def digest_files():
 return {k: hash_file(Path(v['path'])) for k,v in files.items()}
def hash_file(p):
 if p.is_dir():return ('dir',sorted(x.name for x in p.iterdir()))
 return hashlib.sha256(p.read_bytes()).hexdigest()
original_hash=digest_files()
def compact(i):
 return [i['native_nodes'],i['hybrid_static_count'],i['hybrid_layers'],i['minimap_nodes'],i['selected'],i['zoom']]
async def info(p):
 return compact(await h.stage_info(p))
async def prepare(p):
 await h.open_rec(p,rec)
 await h.arm_cold(p,rec,'mixed-empty')
 return await info(p)
async def arm(p,id,selector=None):
 loc=p.locator(h.NATIVE+f'[data-id="{id}"]')
 if selector:loc=loc.locator(selector).first
 rect=await loc.bounding_box()
 if not rect:raise Exception('native target missing '+id)
 x=rect['x']+rect['width']*.5;y=rect['y']+rect['height']*.5
 hit=await p.evaluate("([x,y])=>{let e=document.elementFromPoint(x,y);return {id:e?.closest('.react-flow__node[data-id]')?.dataset.id,classname:e?.className?.toString(),title:e?.getAttribute('title')}}",[x,y])
 return x,y,hit
async def test_toggle(p):
 init=await prepare(p)
 # Explicit diagnostic only: simulate refusal of 2D context for actual hybrid canvases.
 # All other canvases and all production source unchanged. This is not a GPU/hardware fault test.
 await p.add_init_script("""(()=>{const orig=HTMLCanvasElement.prototype.getContext;Object.defineProperty(HTMLCanvasElement.prototype,'getContext',{value:function(type,...args){if(type==='2d'&&this.hasAttribute('data-filelane-hybrid')){window.__hybridFail=(window.__hybridFail||0)+1;return null;}return orig.call(this,type,...args)},configurable:true,writable:true})})()""")
 injected=await prepare(p);await p.wait_for_timeout(600)
 result={'initial':init,'injected':await info(p),'injected_before_wait':injected,'actual_context_refusals':await p.evaluate('()=>window.__hybridFail||0'),'model_count':len(b.workspace_document(rec['workspaceFilePath'])['items']),'files_unchanged':digest_files()==original_hash}
 print(json.dumps(result,ensure_ascii=False),flush=True)
 await p.screenshot(path=str(out/'diagnostic-context-unavailable.png'))
 return result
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
   await p.evaluate("(r)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))}",rec)
   result=await test_toggle(p)
   (out/'toggle.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
 finally:
  proc.terminate()
  try:proc.wait(timeout=8)
  except subprocess.TimeoutExpired:proc.kill();proc.wait()
  print('EVIDENCE',out,flush=True)
asyncio.run(main())

