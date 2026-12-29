"""Targeted, real Windows/WebView2 regression test for the optional 修改中 folder pane.

From FileLane on Windows with bun, Rust, Python playwright and psutil installed:
    python scripts/test-folder-focus-isolated.py
Uses current Vite settings and the same Tauri dev path with isolated cache/ports. No browser install is
needed. Skips a running normal FileLane. Projects, app data, screenshots and logs
use unique TEMP directories; no real user project/settings are opened.
"""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
import uuid

import psutil
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PASS_MESSAGE = 'PASS: native v1 load, hot off/on, same host, no duplicate, physical drag, unmark, collapse/open, native saved preference after frontend restart, file hashes'


def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def fixture(out):
    root = out / 'project'
    files = root / 'assets'
    files.mkdir(parents=True)
    (root / '.filelane').mkdir()
    for name in ('first.txt', 'second.txt'):
        (files / name).write_text('isolated: ' + name, encoding='utf-8')
    asset1 = files / 'first.txt'
    mark = dict(id='old-id', path=str(asset1), name=asset1.name, kind='file',
                size=asset1.stat().st_size, mtimeMs=0, mimeType='text/plain')
    marks = json.dumps([mark])
    node = dict(id='folder-focus-test', kind='folder', title='Focus Fixture',
                sourcePath=str(files), archiveSource=None, mimeType=None,
                position=dict(x=20, y=20), size=dict(width=560, height=320),
                rotation=0, zIndex=1, parentGroupId=None, displayUrl=None, loadedLod='lod0',
                metadata=dict(workingFiles=marks, workingOpen=True, workingWidth=204,
                              sizePolicy='manual', viewMode='list', lazyDirectory=True))
    stamp = '2026-01-01T00:00:00Z'
    model = dict(version=1, name='Folder Focus Fixture', rootPath=str(root),
                 viewport=dict(x=0, y=0, zoom=1, width=1280, height=840,
                               bounds=dict(minX=0, minY=0, maxX=900, maxY=500)),
                 items=[node], relations=[], savedAt=stamp)
    path = root / '.filelane/project.json'
    path.write_text(json.dumps(model), encoding='utf-8')
    return dict(id='isolated-focus', name=model['name'], rootPath=str(root),
                workspaceFilePath=str(path), createdAt=stamp, lastOpenedAt=stamp), files


def fingerprints(directory):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in directory.iterdir() if p.is_file()}


async def exercise(page, out, record):
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1', JSON.stringify([r]))", record)
    await page.reload(wait_until='domcontentloaded')
    await page.get_by_role('button', name='项目', exact=True).click(timeout=30000)
    await page.locator('.fl-project-home').get_by_text(record['name'], exact=True).first.click()
    node = page.locator('.react-flow__node[data-id="folder-focus-test"]')
    main = node.locator('.fl-rf-folder-body')
    pane = node.locator('.fl-working')
    await expect(main.get_by_text('second.txt', exact=True)).to_be_visible(timeout=30000)
    # Initialization from the real Tauri directory listing and a v1 saved mark.
    await expect(pane.get_by_text('first.txt', exact=True)).to_be_visible()
    await expect(main.get_by_text('first.txt', exact=True)).to_have_count(0)
    # Project open queues an initial background scan and a first-fit animation.
    # Neither is caused by the plugin. Compare only after both have settled.
    await page.wait_for_function("()=>Array.from(document.querySelectorAll('.fl-status-group')).some(e=>/已索引\\s+3/.test(e.textContent) && !e.textContent.includes('正在扫描'))",timeout=30000)
    await page.locator('.react-flow__controls-fitview').click()
    await page.evaluate("""()=>new Promise(resolve=>{let last='',since=performance.now();function tick(now){
      const t=getComputedStyle(document.querySelector('.react-flow__viewport')).transform;
      if(t!==last){last=t;since=now} if(now-since>800)resolve(t);else requestAnimationFrame(tick);
    }requestAnimationFrame(tick)})""")
    await page.screenshot(path=out/'1-on.png')
    transform=await page.locator('.react-flow__viewport').evaluate('(el)=>getComputedStyle(el).transform')
    await node.evaluate("(n) => { n.dataset.focusAcceptanceIdentity = 'same-node' }")
    async def toggle(on):
        await page.get_by_role('button', name='设置', exact=True).click()
        await page.get_by_role('button', name='插件管理', exact=True).click()
        row = page.locator('.fl-plugin-row').filter(has=page.get_by_text('文件夹焦点区（修改中）', exact=True))
        check = row.get_by_role('checkbox')
        assert await check.is_checked() != on
        await check.set_checked(on)
        await expect(row.locator('.fl-plugin-badge-active')).to_have_count(1 if on else 0)
        await page.get_by_role('button', name='关闭设置', exact=True).click()
        assert (await node.get_attribute('data-focus-acceptance-identity')) == 'same-node'
    await toggle(False)
    await expect(node.locator('[data-working-folder]')).to_have_count(0)
    for name in ('first.txt','second.txt'):
        await expect(main.get_by_text(name,exact=True)).to_have_count(1)
    await page.screenshot(path=out/'2-off.png')
    await toggle(True)
    await expect(pane.get_by_text('first.txt', exact=True)).to_have_count(1)
    await expect(main.get_by_text('first.txt', exact=True)).to_have_count(0)
    await expect(main.get_by_text('second.txt', exact=True)).to_have_count(1)
    await page.screenshot(path=out/'3-restored.png')
    after=await page.locator('.react-flow__viewport').evaluate('(el)=>getComputedStyle(el).transform')
    print('HOT TOGGLE PASS; viewport before/after:',transform,after,flush=True)
    # Use ordinary zoom controls to keep the folder clear of the existing edge legend.
    for _ in range(3):
        await page.locator('.react-flow__controls-zoomout').click()
        await page.wait_for_timeout(250)
    # Direct real pointer drag, not a dispatched DOM event.
    a = await main.get_by_text('second.txt', exact=True).bounding_box()
    b = await pane.bounding_box()
    assert a and b
    x, y = a['x'] + a['width']/2, a['y'] + a['height']/2
    tx, ty = b['x'] + b['width']*.36, b['y'] + b['height']*.45
    hit = await page.evaluate('([x,y])=>document.elementFromPoint(x,y)?.closest("[data-working-folder]")?.dataset.workingFolder', [tx,ty])
    assert hit == 'folder-focus-test', f'unexpected target {hit}'
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(tx, ty, steps=16)
    await page.mouse.up()
    await expect(pane.get_by_text('second.txt', exact=True)).to_be_visible()
    await expect(main.get_by_text('second.txt', exact=True)).to_have_count(0)
    print('PHYSICAL DRAG PASS',flush=True)
    await pane.get_by_role('button', name='移出修改中 second.txt', exact=True).click()
    await expect(main.get_by_text('second.txt', exact=True)).to_be_visible()
    await expect(pane.get_by_text('second.txt', exact=True)).to_have_count(0)
    await pane.get_by_role('button', name='收起修改中', exact=True).click()
    rail = node.locator('.fl-working-rail')
    await expect(rail).to_be_visible()
    await rail.click()
    await expect(pane.get_by_text('first.txt', exact=True)).to_be_visible()
    # Recreating the frontend kernel must read the disabled preference back from Native IPC.
    await toggle(False)
    await page.reload(wait_until='domcontentloaded')
    await page.get_by_role('button',name='项目',exact=True).click()
    if not await node.is_visible():
        await page.locator('.fl-project-home').get_by_text(record['name'],exact=True).first.click()
    await expect(main.get_by_text('second.txt',exact=True)).to_be_visible(timeout=30000)
    await expect(main.get_by_text('first.txt',exact=True)).to_be_visible()
    await expect(node.locator('[data-working-folder]')).to_have_count(0)
    await page.screenshot(path=out/'4-reloaded-disabled.png')


def verify_source_files(before, after):
    assert after == before, 'original file bytes changed'


async def main(private_target=None, resume_dir=None):
    # Shared-target mode retains the normal-process safety guard. The explicit
    # private-target mode can run alongside a normal app only if both Cargo's
    # artifact and intermediate directories are private, ordinary copied caches.
    isolated_target = None
    if private_target is not None:
        isolated_target = Path(private_target).resolve(strict=True)
        target_root = (ROOT/'src-tauri'/'target').resolve(strict=True)
        if isolated_target.parent != target_root or not isolated_target.name.startswith('.expanded-private-'):
            raise RuntimeError('Refusing non-isolated Cargo target')
        if not (isolated_target/'debug').is_dir():
            raise RuntimeError('Private dependency cache has not been prepared')
    if isolated_target is None and any((p.info.get('name') or '').lower()=='filelane.exe' for p in psutil.process_iter(['name'])):
        raise SystemExit('Skipped: a normal FileLane window is running; no action was taken.')
    if resume_dir is None:
        out=Path(tempfile.mkdtemp(prefix='filelane-focus-acceptance-'))
        vite=port()
    else:
        if isolated_target is None:
            raise RuntimeError('Resume requires an explicit independent Cargo target')
        out=Path(resume_dir).resolve(strict=True)
        if out.parent!=Path(tempfile.gettempdir()).resolve() or not out.name.startswith('filelane-focus-acceptance-'):
            raise RuntimeError('Refusing to resume outside an isolated temp test run')
        prior_cfg=json.loads((out/'private-tauri.json').read_text(encoding='utf8'))
        if not prior_cfg.get('identifier','').startswith('dev.filelane.focus.'):
            raise RuntimeError('Refusing non-private Tauri config')
        if Path(prior_cfg['app']['appDirectoriesOverride']).resolve()!=out/'app':
            raise RuntimeError('Refusing a Tauri profile outside the isolated run')
        dev_url=prior_cfg['build']['devUrl']
        if not dev_url.startswith('http://localhost:'):
            raise RuntimeError('Unexpected prior dev endpoint')
        vite=int(dev_url.split(':')[-1])
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',vite))
    print('EVIDENCE',out,flush=True)
    record, files = fixture(out)
    before = fingerprints(files)
    cdp=port()
    while vite == cdp: cdp=port()
    env={**os.environ, 'CARGO_NET_OFFLINE':'true',
         'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS':f'--remote-debugging-address=127.0.0.1 --remote-debugging-port={cdp} --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'}
    busy_names = ('cargo.exe','rustc.exe') if isolated_target is None else ('rustc.exe',)
    if any((p.info.get('name') or '').lower() in busy_names for p in psutil.process_iter(['name'])):
        raise SystemExit('Skipped: another Rust build is running; no contention.')
    if isolated_target is not None:
        env['CARGO_TARGET_DIR']=str(isolated_target)
        env['CARGO_BUILD_BUILD_DIR']=str(isolated_target)
        print('PRIVATE CARGO TARGET',isolated_target,flush=True)
    bun=shutil.which('bun.exe') or shutil.which('bun')
    node=shutil.which('node.exe') or shutil.which('node')
    if not bun or not node: raise RuntimeError('Bun or Node is missing')
    home=out/'app'
    env['WEBVIEW2_USER_DATA_FOLDER']=str(out/'webview')
    env['FILELANE_DEV_PORT']=str(vite)
    cfg=out/'private-tauri.json'
    if resume_dir is None:
        tag=uuid.uuid4().hex
        home.mkdir()
        config=dict(identifier='dev.filelane.focus.'+tag,productName='FileLane Focus Acceptance',
                    mainBinaryName='filelane-focus-'+tag,
                    build=dict(devUrl=f'http://localhost:{vite}', beforeDevCommand=''),
                    app=dict(appDirectoriesOverride=str(home),
                             windows=[dict(label='main',title='FileLane focus acceptance',width=1280,height=840,
                                           minWidth=960,minHeight=640,focus=False,center=True,resizable=True,decorations=False)]))
        cfg.write_text(json.dumps(config),encoding='utf8')
    script=out/'vite.mjs'
    api=(ROOT/'node_modules/vite/dist/node/index.js').as_uri()
    script.write_text('import {createServer} from '+json.dumps(api)+';'+
        'const server=await createServer('+json.dumps(dict(root=str(ROOT),configFile=str(ROOT/'vite.config.ts'),
             cacheDir=str(out/'vite-cache'),optimizeDeps=dict(include=['@xyflow/system']),server=dict(host='localhost',port=vite,strictPort=True)))+');await server.listen();server.printUrls();',
        encoding='utf8')
    tree={}
    def capture(pid):
        try:
            for p in [psutil.Process(pid), *psutil.Process(pid).children(recursive=True)]:
                try: tree[p.pid]=p.create_time()
                except psutil.NoSuchProcess: pass
        except psutil.NoSuchProcess: pass
    with (out/('dev.log' if resume_dir is None else 'dev-resume-'+uuid.uuid4().hex[:6]+'.log')).open('wb') as log:
        frontend=subprocess.Popen([node,str(script)],cwd=ROOT,env=env,stdout=log,stderr=log,stdin=subprocess.DEVNULL)
        capture(frontend.pid)
        proc=subprocess.Popen([bun,'run','dev','--no-watch','--config',str(cfg)],cwd=ROOT,env=env,
                              stdout=log,stderr=log,stdin=subprocess.DEVNULL)
        try:
            deadline=time.monotonic()+240
            while time.monotonic()<deadline:
                capture(frontend.pid)
                capture(proc.pid)
                if frontend.poll() is not None: raise RuntimeError(f'private Vite exited {frontend.returncode}; see dev.log')
                if proc.poll() is not None: raise RuntimeError(f'isolated dev exited {proc.returncode}; see dev.log')
                try:
                    with urllib.request.urlopen(f'http://127.0.0.1:{cdp}/json/version',timeout=1): break
                except OSError: await asyncio.sleep(.5)
            else: raise TimeoutError('isolated dev endpoint did not start; see dev.log')
            if isolated_target is not None:
                capture(proc.pid)
                own_apps=[]
                for pid,created in tree.items():
                    try:
                        child=psutil.Process(pid)
                        if abs(child.create_time()-created)<.001 and child.name().lower()=='filelane.exe':
                            own_apps.append(Path(child.exe()).resolve())
                    except (psutil.NoSuchProcess,psutil.AccessDenied):pass
                if not own_apps or any(isolated_target not in p.parents for p in own_apps):
                    raise RuntimeError('Refusing to interact: executable is not inside private Cargo target')
                print('PRIVATE NATIVE EXE',own_apps,flush=True)
            async with async_playwright() as pw:
                browser=await pw.chromium.connect_over_cdp(f'http://127.0.0.1:{cdp}')
                page=next(pg for ctx in browser.contexts for pg in ctx.pages if str(vite) in pg.url)
                assert await page.evaluate('Boolean(window.__TAURI_INTERNALS__)'), 'not a native Tauri window'
                try:
                    await exercise(page,out,record)
                except Exception:
                    await page.screenshot(path=out/'failure.png')
                    (out/'failure-ui.txt').write_text(await page.locator('body').inner_text(),encoding='utf-8')
                    raise
            verify_source_files(before, fingerprints(files))
            print(PASS_MESSAGE,flush=True)
        finally:
            capture(frontend.pid)
            capture(proc.pid)
            # Only the children of this specific private launcher, verified by PID creation time.
            for pid, created in reversed(list(tree.items())):
                try:
                    child=psutil.Process(pid)
                    if abs(child.create_time()-created)<.001: child.terminate()
                except (psutil.NoSuchProcess,psutil.AccessDenied): pass


if __name__ == '__main__':
    asyncio.run(main())
