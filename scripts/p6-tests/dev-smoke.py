"""Real safe isolated Tauri/Vite developer entry and loaded module proof; do not use the unsafe normal launcher.
All generated projects, assets, app data and screenshots for this test stay in a unique OS TEMP directory.
"""
import asyncio,json,os,sys,subprocess,tempfile,uuid,shutil,time,psutil,importlib.util
from pathlib import Path
from playwright.async_api import async_playwright
root=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('h',root/'scripts/canvas-p6-hybrid-acceptance.py')
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h);b=h.base
import argparse
argparse.ArgumentParser(description=__doc__).parse_args()
run=uuid.uuid4().hex[:10]
out=Path(tempfile.gettempdir())/('filelane-p6-dev-isolated-'+run);out.mkdir()
b.ROOT=out
rec=h.fixture(1000,run,'standard')
devport,cdpport=b.port(),b.port()
while cdpport==devport:cdpport=b.port()
env=os.environ.copy()
# Verify normal default environment, not the experimental opt-in or native bypass.
for k in list(env):
 if k.startswith('FILELANE_HYBRID'):env.pop(k)
env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=f'--remote-debugging-port={cdpport} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'
env['CARGO_NET_OFFLINE']='true'
def capture_tree(proc,seen):
 try:
  rootp=psutil.Process(proc.pid)
  for p in [rootp]+rootp.children(recursive=True):
   try:seen[p.pid]=p.create_time()
   except psutil.NoSuchProcess:pass
 except psutil.NoSuchProcess:pass
def cleanup(proc,seen):
 capture_tree(proc,seen)
 for pid,created in reversed(list(seen.items())):
  try:
   p=psutil.Process(pid)
   if abs(p.create_time()-created)<.001:p.terminate()
  except (psutil.NoSuchProcess,psutil.AccessDenied):pass
 try:proc.wait(timeout=12)
 except subprocess.TimeoutExpired:
  try:proc.kill();proc.wait(timeout=5)
  except Exception:pass
async def main():
 pwsh=shutil.which('pwsh') or shutil.which('powershell')
 if not pwsh:raise RuntimeError('PowerShell missing')
 live=[p.pid for p in psutil.process_iter(['name']) if (p.info.get('name') or '').lower()=='filelane.exe']
 if live:raise RuntimeError(f'user FileLane instance active; skip actual dev and avoid touching binary: {live}')
 log=out/'dev.log';seen={}
 with log.open('wb') as stream:
  proc=subprocess.Popen([pwsh,'-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',str(root/'scripts/start-dev-isolated.ps1'),'-Port',str(devport)],cwd=root,env=env,stdin=subprocess.DEVNULL,stdout=stream,stderr=subprocess.STDOUT)
  try:
   deadline=time.monotonic()+240
   while True:
    capture_tree(proc,seen)
    if proc.poll() is not None:raise RuntimeError(f'isolated dev exited {proc.returncode}')
    try:
     import urllib.request
     with urllib.request.urlopen(f'http://127.0.0.1:{cdpport}/json/version',timeout=1):break
    except OSError:
     if time.monotonic()>deadline:raise TimeoutError('dev CDP timeout')
     await asyncio.sleep(.5)
   async with async_playwright() as pw:
    br=await pw.chromium.connect_over_cdp(f'http://127.0.0.1:{cdpport}')
    pages=[pg for ctx in br.contexts for pg in ctx.pages]
    p=next(pg for pg in pages if str(devport) in pg.url)
    await p.evaluate("(r)=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))}",rec)
    await h.open_rec(p,rec); await p.locator('.react-flow__controls-fitview').click();await b.stable(p)
    import urllib.request
    module_url=f'http://localhost:{devport}/node_modules/@xyflow/react/dist/index.js'
    try:
     req=urllib.request.Request(module_url,headers={'Accept':'application/javascript'})
     with urllib.request.urlopen(req,timeout=10) as res:
      module_source=res.read().decode('utf8','replace')
     source_marker='FileLaneHybrid' in module_source and 'useHybridOverview' in module_source
    except Exception as e:
     source_marker=False;module_source=str(e)
    (out/'served-module-marker.txt').write_text(module_source[:1000] if not source_marker else '\\n'.join(x[:500] for x in module_source.splitlines() if 'FileLaneHybrid' in x),encoding='utf8')
    nid=await h.model_visible_node(p,rec['workspaceFilePath'])
    initial=await h.stage_info(p)
    # Same actual benchmark semantics (not formal production FPS, dev build HMR)
    async def resolve(pg):return await h.model_visible_node(pg,rec['workspaceFilePath'])
    b.visible_node=resolve;b.viewport_coverage=h.coverage
    measured=await b.measure(p,'fit',1.5,rec['workspaceFilePath'],False)
    final=await h.stage_info(p);await p.screenshot(path=str(out/'canvas.png'))
    data={'url':p.url,'isolated_entry':str(root/'scripts/start-dev-isolated.ps1'),'dev_port':devport,'served_marker':source_marker,'marker':initial['hybrid_layer'],'initial_native':initial['native_nodes'],'initial_static':initial['hybrid_static_count'],'minimap':initial['minimap_nodes'],'test_target':nid,'persisted':measured['persistence_passed'],'held_quiet':measured['workspace_files_unchanged_while_held'],'measured':measured,'after':final}
    (out/'result.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps(data,ensure_ascii=False),flush=True)
  finally:
   cleanup(proc,seen)
   print('ISOLATED DEV EVIDENCE',out,flush=True)
asyncio.run(main())

