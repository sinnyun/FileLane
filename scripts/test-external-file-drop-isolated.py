"""Windows-only cross-process OLE/CF_HDROP test; never emits a Tauri/DOM drop.

Console: python scripts/test-external-file-drop-isolated.py --drive-pointer
Use only on a reserved interactive desktop: when prompted, foreground ONLY the isolated
FileLane test window and stop using the mouse. The driver refuses any unrelated foreground
window, other window at either endpoint, held buttons/modifiers, or physical interference.
--manual uses the same independent 'DRAG THIS FILE' source but never moves the pointer.
--explorer waits for the operator to drag the printed temporary files from Explorer;
it does not open or close any Explorer windows or put content on the clipboard.
If the synthetic source cannot be clicked safely, --drive-pointer can initiate the real
WinForms OLE operation by fixture command and move the pointer ONLY over the target.
The JSON explicitly states which path was exercised; neither mode claims hardware input.
Uses the project's guarded private Tauri profile, private fixture folders and debug EXE
backup/restore. Requires pywin32, psutil, Playwright, Pillow and Windows PowerShell 5.1.
Result: PRINTED_TEMP/external-ole.json. Source is WinForms OLE (not Explorer.exe).
"""
import asyncio
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.dont_write_bytecode = True
import psutil
from playwright.async_api import expect
import win32api as wa
import win32con as wc
import win32gui as wg
import win32process as wp
import win32security as ws

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("drop_native_host", HERE / "test-live-file-refresh-isolated.py")
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
SHA = lambda f: hashlib.sha256(f.read_bytes()).hexdigest()


def token_info(pid):
    proc=wa.OpenProcess(0x1000,False,pid)
    try:
        token=ws.OpenProcessToken(proc,wc.TOKEN_QUERY)
        try:
            sid,_=ws.GetTokenInformation(token,ws.TokenIntegrityLevel)
            return dict(integrity=ws.ConvertSidToStringSid(sid),elevated=bool(ws.GetTokenInformation(token,ws.TokenElevation)))
        finally: token.Close()
    finally: proc.Close()


def own_target_window():
    children = {p.pid for p in psutil.Process().children(recursive=True)
                if p.name().lower() == "filelane.exe"}
    diagnostic=[]
    found = []
    def collect(h, _):
        if wp.GetWindowThreadProcessId(h)[1] in children:
            rect=wg.GetWindowRect(h)
            visible=bool(wg.IsWindowVisible(h))
            diagnostic.append((wg.GetClassName(h),visible,rect))
            if visible and rect[2]-rect[0] > 650 and rect[3]-rect[1] > 360:
                found.append(h)
    wg.EnumWindows(collect, None)
    if len(found) != 1:
        raise RuntimeError(f"Expected one visible isolated FileLane main window: {children=}, {diagnostic=}")
    return found[0]


def root_at(xy):
    h = wg.WindowFromPoint(xy)
    return wg.GetAncestor(h, 2) if h else 0


def idle_ms():
    return (wa.GetTickCount() - wa.GetLastInputInfo()) & 0xffffffff


def keys_free():
    return not any(wa.GetAsyncKeyState(k) & 0x8000 for k in (1,2,4,5,6,16,17,18,91,92))


_reservation_input = None


async def ensure_reserved(app):
    global _reservation_input
    # For unattended QA on an idle desktop foreground only our own fixture; never move a real window.
    if wg.GetForegroundWindow() != app and idle_ms() >= 90_000 and keys_free():
        # User is idle, but Windows rightly refuses arbitrary foreground changes.
        # Present only the isolated QA window, WITHOUT activating it. The drag later
        # starts on a verified, synthetic OLE source. No click on the previous app.
        wg.SetWindowPos(app,wc.HWND_TOPMOST,0,0,0,0,wc.SWP_NOACTIVATE|wc.SWP_NOMOVE|wc.SWP_NOSIZE)
        _reservation_input=wa.GetLastInputInfo()
        return

    print("Waiting for the private FileLane test window to be foreground, with idle mouse...", flush=True)
    for _ in range(70):
        if wg.GetForegroundWindow() == app and idle_ms() >= 2500 and keys_free():
            return
        await asyncio.sleep(.5)
    raise RuntimeError("Foreground not reserved for isolated FileLane: NO system pointer input sent")


def viewport_origin(hwnd, width, height):
    # TAO's decorations/resize frame or the monitor DPI may differ from JS screenX/Y.
    # Match the actual WebView physical viewport; don't click an approximate coordinate.
    candidates = []
    def inspect(h, _):
        if not wg.IsWindowVisible(h):
            return
        _, _, w, hgt = wg.GetClientRect(h)
        delta=abs(w-width)+abs(hgt-height)
        if delta <= 5:
            candidates.append((delta, wg.ClientToScreen(h,(0,0))))
    wg.EnumChildWindows(hwnd, inspect, None)
    inspect(hwnd,None)
    if not candidates:
        raise RuntimeError(f"Cannot match physical WebView size {width}x{height}; refusing pointer")
    return min(candidates)[1]


async def listen(page):
    # Observe scope as well as DIP/physical hit-testing. Never dispatch a test event.
    await page.evaluate(r"""async () => {
        let api=window.__TAURI_INTERNALS__, t=window.__oleEvidence={counts:{},samples:{},errors:[]};
        for (const kind of ['Any','Window','WebviewWindow','Webview']) {
          const target=kind==='Any'?{kind}:{kind,label:'main'};
          for(const type of ['enter','over','leave','drop']) {
            const event='tauri://drag-'+type, key=kind+'/'+type;
            try { await api.invoke('plugin:event|listen',{event,target,handler:api.transformCallback(({payload:p})=>{
              t.counts[key]=(t.counts[key]||0)+1;
              const pos=p?.position, d=devicePixelRatio;
              const hit=(x,y)=>{const n=document.elementFromPoint(x,y);const h=n?.closest('[data-drop-archive],[data-drop-dir]');return {
                tag:n?.tagName||null, cls:(typeof n?.className==='string'?n.className:'').slice(0,90),
                kind:h?.hasAttribute('data-drop-archive')?'archive':h?.hasAttribute('data-drop-dir')?'directory':null,
                dir:(h?.dataset.dropDir||'').split(/[\\/]/).pop()||null}};
              (t.samples[key]??=[]).push({pos,dpr:d,cssHit:pos?hit(pos.x/d,pos.y/d):null,
                rawHit:pos?hit(pos.x,pos.y):null,files:(p?.paths||[]).map(v=>v.split(/[\\/]/).pop())});
              if(t.samples[key].length>5)t.samples[key].splice(1,1);
            })}) } catch(e) {t.errors.push({key,error:String(e)})}
          }
        }
      }""")


async def point_for(locator, container):
    return await locator.evaluate("""(el,sel)=>{
      const r=el.getBoundingClientRect();
      for(const fx of [.60,.55,.70,.45,.35])for(const fy of [.58,.65,.45,.75]){
       const x=r.x+r.width*fx,y=r.y+r.height*fy, hit=document.elementFromPoint(x,y);
       if(hit && hit.closest(sel)===el && !hit.closest('button,input,[data-item-id]')){
         return {x,y,dpr:devicePixelRatio,w:innerWidth,h:innerHeight}
       }
      } throw Error('No visible safe blank destination')
    }""",container)


def drive(hwnd, src, start, end):
    # Nothing is ever sent to an arbitrary app/shell. The source must be foreground.
    reserved_without_focus=(_reservation_input is not None and wa.GetLastInputInfo()==_reservation_input and idle_ms()>=90_000)
    if (wg.GetForegroundWindow() not in (src,hwnd) and not reserved_without_focus) or not keys_free():
        raise RuntimeError("A different app has focus or input is held: skipped")
    points = [tuple(round(a+(b-a)*i/18) for a,b in zip(start,end)) for i in range(19)]
    def label(p):
        rh=root_at(p)
        return 'source' if rh==src else 'target' if rh==hwnd else 'other'
    for _ in range(12):
        if root_at(start)==src and root_at(end)==hwnd and all(root_at(p) in (src,hwnd) for p in points): break
        time.sleep(.06)
    else:
        raise RuntimeError(f"Source/route/target occluded: no drag sent; {start=}, {end=}, actualSrcRect={wg.GetWindowRect(src)}, route={[label(p) for p in points]}")
    previous = wa.GetCursorPos()
    expected = start
    wa.SetCursorPos(start)
    pressed = False
    try:
        if root_at(start)!=src or wa.GetCursorPos()!=start:
            raise RuntimeError("Source moved")
        wa.mouse_event(wc.MOUSEEVENTF_LEFTDOWN,0,0,0,0)
        pressed = True
        time.sleep(.15)
        for p in points[1:]:
            if (wa.GetCursorPos()!=expected or wg.GetForegroundWindow() not in (src,hwnd)
                    or root_at(p) not in (src,hwnd)):
                raise RuntimeError("Interference: aborting test gesture")
            wa.SetCursorPos(p)
            expected=p
            time.sleep(.035)
        if root_at(end)!=hwnd or wa.GetCursorPos()!=end:
            raise RuntimeError("Drop point left the private window")
        time.sleep(.12)
    except Exception:
        # Source accepts only Copy, and QueryContinueDrag checks Escape. Only cancel if
        # the test is still foreground; don't send keyboard input to unrelated apps.
        if pressed and wg.GetForegroundWindow() in (src,hwnd):
            wa.keybd_event(wc.VK_ESCAPE,0,0,0)
            wa.keybd_event(wc.VK_ESCAPE,0,wc.KEYEVENTF_KEYUP,0)
        raise
    finally:
        if pressed:
            wa.mouse_event(wc.MOUSEEVENTF_LEFTUP,0,0,0,0)
            # Give the independent source time to process button-up. Restoring
            # the cursor first makes its target check cancel a valid release.
            for _ in range(30):
                if not wg.IsWindow(src) or wa.GetCursorPos()!=expected: break
                time.sleep(.02)
        if wa.GetCursorPos()==expected and wg.GetForegroundWindow() in (hwnd,src):
            wa.SetCursorPos(previous)


async def command_drag(hwnd, src, dest, path):
    # This alternative starts/finishes the same real WinForms OLE call by a fixture
    # command, rather than claiming Explorer or physical button evidence.
    pts=[(dest[0]-36+i*3,dest[1]) for i in range(13)]
    if not keys_free() or not all(root_at(p)==hwnd for p in pts):
        raise RuntimeError('Owned surface not exposed for OLE command drag')
    if (wg.GetForegroundWindow() not in (src,hwnd) and
        not (_reservation_input is not None and idle_ms()>=90_000 and _reservation_input==wa.GetLastInputInfo())):
        raise RuntimeError('No idle reservation; OLE command drag not armed')
    saved=wa.GetCursorPos(); expected=pts[0]
    try:
        wa.SetCursorPos(expected)
        Path(str(path)+'.arm').write_text('synthetic-only')
        for _ in range(40):
            if Path(str(path)+'.started').is_file():break
            await asyncio.sleep(.04)
        else: raise RuntimeError('Independent OLE STA did not start')
        for pt in pts[1:]:
            if wa.GetCursorPos()!=expected or root_at(pt)!=hwnd or not keys_free():raise RuntimeError('Pointer interference; cancel')
            wa.SetCursorPos(pt); expected=pt
            await asyncio.sleep(.05)
        Path(str(path)+'.release').write_text('drop-only-inside-isolated-window')
        for u in range(6):
            pt=(dest[0]+(u%2)+1,dest[1])
            if wa.GetCursorPos()!=expected or root_at(pt)!=hwnd: break
            wa.SetCursorPos(pt);expected=pt
            await asyncio.sleep(.035)
    finally:
        if wa.GetCursorPos()==expected: wa.SetCursorPos(saved)


async def gesture_inside(app, where, path, out, row):
    sx,sy=viewport_origin(app,round(where['w']*where['dpr']),round(where['h']*where['dpr']))
    dest=(sx+round(where['x']*where['dpr']),sy+round(where['y']*where['dpr']))
    x,y=dest[0]-230,dest[1]-26
    await ensure_reserved(app)
    for _ in range(10):
        if all(root_at(p)==app for p in ((x+5,y+5),(x+126,y+48),dest)): break
        await asyncio.sleep(.08)
    else: raise RuntimeError(f"Test surface not exposed: no source opened; {dest=}, appRect={wg.GetWindowRect(app)}, tests={[root_at(p)==app for p in ((x+5,y+5),(x+126,y+48),dest)]}")
    row['pointer']={'targetClientCss':where,'viewportOriginPx':[sx,sy],'destScreenPx':dest}
    with (out/(path.stem+'-ole.log')).open('w',encoding='utf-8') as log:
        p=subprocess.Popen(['powershell.exe','-NoProfile','-STA','-NonInteractive',
            '-File',str(HERE/'external-drop-ole-source.ps1'),'-File',str(path),'-X',str(x),'-Y',str(y)],
            stdout=log,stderr=log,stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            ready=Path(str(path)+'.source-ready')
            for _ in range(100):
                if ready.is_file() and ready.stat().st_size: break
                if p.poll() is not None: raise RuntimeError("OLE source exited before ready; inspect log")
                await asyncio.sleep(.12)
            meta=json.loads(ready.read_text(encoding='utf-8-sig'))
            source=int(meta['hwnd'])
            if int(meta['pid'])!=p.pid or wp.GetWindowThreadProcessId(source)[1]!=p.pid:
                raise RuntimeError("Wrong OLE source window")
            # Put the two *owned* test windows in a deterministic adjacent Z order.
            # The isolated target remains above unrelated windows, directly BELOW the test source.
            fl=wc.SWP_NOACTIVATE|wc.SWP_NOMOVE|wc.SWP_NOSIZE
            wg.ShowWindow(source,wc.SW_SHOWNA)
            wg.SetWindowPos(app,wc.HWND_TOPMOST,0,0,0,0,fl|wc.SWP_SHOWWINDOW)
            wg.SetWindowPos(source,wc.HWND_TOPMOST,0,0,0,0,fl|wc.SWP_SHOWWINDOW)
            await asyncio.sleep(.14)
            row['source']=dict(pid=p.pid,**token_info(p.pid))
            row['target']=dict(pid=wp.GetWindowThreadProcessId(app)[1],**token_info(wp.GetWindowThreadProcessId(app)[1]))
            row['nativeWindows']={name:dict(visible=bool(wg.IsWindowVisible(h)),topmost=bool(wg.GetWindowLong(h,wc.GWL_EXSTYLE)&wc.WS_EX_TOPMOST),rect=wg.GetWindowRect(h)) for name,h in [('source',source),('target',app)]}
            start=wg.ClientToScreen(source,(65,27))
            if '--drive-pointer' in sys.argv:
                if wg.GetForegroundWindow() in (source,app) and root_at(start)==source and root_at(dest)==app:
                    row['gesture']='native mouse press, OLE drag and release'; drive(app,source,start,dest)
                else:
                    row['gesture']='independent OLE command initiation with real target pointer movement; no mouse button claim'
                    await command_drag(app,source,dest,path)
            else:
                print(f"Drag 'DRAG THIS FILE' horizontally right to the FileLane blank area ({dest}).",flush=True)
            for _ in range(600):
                if p.poll() is not None: break
                await asyncio.sleep(.10)
            if p.poll() is None: raise TimeoutError('No completed native OLE gesture')
            if p.returncode: raise RuntimeError("Native OLE source process failed")
        finally:
            if p.poll() is None:
                p.terminate()
                p.wait(timeout=8)
    msg=(out/(path.stem+'-ole.log')).read_bytes()
    import re
    m=re.search(rb'OLE_RESULT ([A-Za-z]+)',msg)
    row['oleResult']=m.group(1).decode('ascii') if m else None
    if not m: raise RuntimeError('No real DoDragDrop return recorded')


async def gesture(app,where,path,out,row):
    global _reservation_input
    _reservation_input=None
    try: await gesture_inside(app,where,path,out,row)
    finally:
        if _reservation_input is not None and wg.IsWindow(app):
            wg.SetWindowPos(app,wc.HWND_NOTOPMOST,0,0,0,0,wc.SWP_NOACTIVATE|wc.SWP_NOMOVE|wc.SWP_NOSIZE)
        _reservation_input=None


async def exercise(page,out,record):
    import tempfile
    await page.get_by_role('button',name='资产库',exact=True).wait_for(timeout=16000)
    for wait in range(40):
        try:
            own_target_window()
            break
        except RuntimeError:
            if wait==39: raise
            await asyncio.sleep(.2)
    if out.resolve().parent!=Path(tempfile.gettempdir()).resolve() or not out.name.startswith('filelane-focus-acceptance-'):
        raise RuntimeError('Not a disposable test run')
    ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    app=own_target_window()
    # Identify whether the browser process actually exposes registered drop targets.
    # Only inspect the presence of the OLE property, never dereference its value.
    native_targets=[]
    def native_target(hwnd, _):
        if wg.IsWindowVisible(hwnd):
            native_targets.append(dict(windowClass=wg.GetClassName(hwnd),
                pid=wp.GetWindowThreadProcessId(hwnd)[1],
                registered=bool(ctypes.windll.user32.GetPropW(ctypes.c_void_p(hwnd),'OleDropTargetInterface'))))
    wg.EnumChildWindows(app,native_target,None)
    async def ipc(cmd,p=None):
        return await page.evaluate("([command,payload])=>window.__TAURI_INTERNALS__.invoke('ipc_invoke',{command,payload})", [cmd,p or {}])
    initial=await ipc('public-archive:load')
    if out.resolve() not in Path(initial['filePath']).resolve().parents or (initial['store'].get('storageDir') and Path(initial['store']['storageDir']).resolve()!= (out/'ole-vault').resolve()):
        raise RuntimeError("Refusing nonprivate or configured archive")
    vault=out/'ole-vault'; source=out/'ole-source'
    vault.mkdir(exist_ok=True); source.mkdir(exist_ok=True)
    before={}
    saved=await ipc('public-archive:set-directory',dict(directory=str(vault)))
    assert Path(saved['filePath']).parent.resolve()==vault.resolve()
    report={'driver':('operator-provided Explorer file' if '--explorer' in sys.argv else 'WinForms STA DoDragDrop, CF_HDROP, separate PID, Copy only'),'cases':[]}
    report['nativeTargets']=native_targets
    report['targetToken']=token_info(wp.GetWindowThreadProcessId(app)[1])
    report['explorerTokens']=[]
    for proc in psutil.process_iter(['name']):
        if (proc.info['name'] or '').lower()=='explorer.exe':
            try: report['explorerTokens'].append(dict(pid=proc.pid,**token_info(proc.pid)))
            except Exception: pass
    try: report['targetSettings']=await page.evaluate("()=>window.__TAURI_INTERNALS__.invoke('ipc_invoke',{command:'host:get-admin-mode',payload:null})")
    except Exception as ex: report['targetSettingsError']=str(ex)[:180]
    def write():
        (out/'external-ole.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf-8')
    await listen(page)
    for key in ['browser','archive','link','canvas']:
        name=f'DROP-{key} 中文示例.txt'
        f=source/name
        f.write_bytes(os.urandom(63)); before[f]=SHA(f)
        row={'surface':key,'sourceSha256':before[f],'passed':False}
        report['cases'].append(row)
        try:
            await page.evaluate("()=>{window.__oleEvidence.counts={};window.__oleEvidence.samples={}}")
            if key=='browser':
                await live.focused.click_workspace(page,'浏览')
                browser=page.get_by_test_id('browser-workspace')
                await browser.get_by_role('button',name='单栏',exact=True).click()
                pane=browser.locator('.fl-bw-pane').first
                await live.navigate(page,pane,record['ordinary'])
                locator=pane.locator('.fl-fb-scroll').first
                assert await locator.get_attribute('data-drop-dir')==str(record['ordinary'])
                where=await point_for(locator,'.fl-fb-scroll')
            elif key == 'canvas':
                await live.focused.open_project(page,record,seed=True)
                await listen(page)
                locator=page.locator('[data-drop-canvas]').first
                where=await point_for(locator,'[data-drop-canvas]')
            else:
                await page.get_by_role('button',name='资产库',exact=True).click()
                locator=page.locator('.fl-archive')
                await expect(locator).to_be_visible()
                await expect(locator.get_by_label('切换资产库')).not_to_have_value('')
                where=await point_for(locator,'.fl-archive')
            if '--explorer' in sys.argv:
                row['gesture']='operator-driven; source PID not instrumented'
                print(f"从 Windows 资源管理器把这个临时文件拖到当前测试窗口的文件区空白处：{f}",flush=True)
                # Never open, enumerate or drive the operator's Explorer windows.
                await page.wait_for_function(
                    "name=>Object.values(window.__oleEvidence.samples).flat().some(e=>e.files.includes(name))",
                    arg=name,timeout=90000)
            else:
                await gesture(app,where,f,out,row)
                assert row['oleResult']=='Copy', 'OLE did not return Copy'

            if key == 'canvas':
                await expect(locator.locator('[data-item-id^="ext-"][data-item-kind="file"]')).to_have_count(1,timeout=7000)
            else:
                choices={'browser':'复制到此处','archive':'复制入库','link':'链接入库'}
                await page.get_by_role('dialog').get_by_role('button',name=choices[key],exact=True).click(timeout=5000)
            if key == 'link':
                await expect(locator.locator('.fl-vault-card-title').filter(has_text=f.stem)).to_be_visible(timeout=7000)
                layout=await ipc('asset-vault:query-layout',dict(query=dict(storageMode='indexed')))
                hits=(await ipc('asset-vault:fetch-window',dict(ids=[i['id'] for i in layout['items']])))['entries']
                assert len(hits)==1 and Path(hits[0]['sourcePath']).resolve()==f.resolve()
                assert not list(vault.rglob(name))
            if key in ('link','canvas'):
                trace=await page.evaluate('()=>window.__oleEvidence.counts')
                assert trace.get('WebviewWindow/drop')==1
                row.update(passed=True,visible=True)
                continue
            for _ in range(50):
                if key=='browser':
                    copy=record['ordinary']/name
                else:
                    items=(await ipc('public-archive:load'))['store']['entries']
                    hits=[Path(i['sourcePath']) for i in items if Path(i['sourcePath']).name==name]
                    assert len(hits)<=1,'Duplicate archived import'
                    copy=hits[0] if hits else None
                    if copy: assert vault.resolve() in copy.resolve().parents
                if copy and copy.is_file(): break
                await asyncio.sleep(.12)
            assert copy and copy.is_file(), 'Native destination file missing'
            assert SHA(copy)==before[f]==SHA(f), 'Source/destination content mismatch'
            if key=='browser':
                await expect(live.card(pane,name)).to_be_visible(timeout=6000)
            else:
                await expect(locator.locator('.fl-vault-card-title').filter(has_text=f.stem)).to_be_visible(timeout=6000)
            trace=await page.evaluate('()=>window.__oleEvidence.counts')
            assert any(v==1 for k,v in trace.items() if k.endswith('/drop')), 'Expected an actual single native drop'
            row.update(passed=True,destSha256=SHA(copy),visible=True)
            if key=='archive': row.update(indexMatches=len(hits),copyInVault=True)
        except Exception as e:
            row['error']=str(e).replace(str(out),'<TEMP>')[:750]
        finally:
            row['trace']=await page.evaluate("()=>window.__oleEvidence")
            row['sourcePreserved']=f.is_file() and SHA(f)==before[f]
            write()
            print(key,row['passed'],row.get('error',''), 'counts:',row['trace']['counts'],flush=True)
    if not all(r['passed'] and r['sourcePreserved'] for r in report['cases']):
        raise AssertionError("See private TEMP external-ole.json; missing native evidence is not a pass")


if __name__=='__main__':
    if len(sys.argv)!=2 or sys.argv[1] not in ('--drive-pointer','--manual','--explorer'):
        print(__doc__)
        sys.exit(2)
    live.archive.host.fixture=live.fixture
    live.archive.host.fingerprints=live.fingerprints
    live.archive.host.exercise=exercise
    live.archive.host.PASS_MESSAGE='PASS actual external process OLE file drag to Browse, Archive (copy/link) and Canvas'
    asyncio.run(live.archive.guarded_main())
