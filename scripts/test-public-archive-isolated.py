"""Targeted Windows native acceptance. Requires the dev cache, Python Playwright and psutil.
Run from FileLane: python scripts/test-public-archive-isolated.py
Never runs alongside an existing FileLane or Rust build. Only privately generated fixtures
are read/written. A Tauri drag-drop notification is simulated; no Explorer drag is implied.
"""
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path

from playwright.async_api import expect

spec = importlib.util.spec_from_file_location("native_test_host",
    Path(__file__).with_name("test-folder-focus-isolated.py"))
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


async def exercise(page, out, record):
    async def ipc(name, payload=None):
        return await page.evaluate("""([command,payload])=>
            window.__TAURI_INTERNALS__.invoke('ipc_invoke',{command,payload})""", [name, payload or {}])

    evidence = {}
    def checkpoint(name, value=True):
        evidence[name] = value
        (out/'archive-checks.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
        print("PASS", name, flush=True)

    def button(name, scope=page):
        return scope.get_by_role('button', name=name, exact=True)

    # Caller launcher is unique and overrides app directories. Assert this via the real
    # backend's derived archive path as a second guard BEFORE any write request.
    initial = await ipc('public-archive:load')
    config_file = Path(initial['filePath']).resolve()
    if out.resolve() not in config_file.parents:
        raise RuntimeError('Refusing to continue: app configuration is outside private TEMP test directory')
    assert not initial['store']['entries'] and not initial['store'].get('storageDir')
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))", record)
    browser_dir = out/'浏览拖放'
    browser_dir.mkdir()
    browser_file=browser_dir/'FROM_BROWSE.txt'
    browser_file.write_bytes(b'private drag copy acceptance')
    browser_dest=browser_dir/'接收'
    browser_dest.mkdir()
    tabs=lambda id:{'activeTabId':id,'tabs':[dict(id=id,path=str(browser_dir),viewMode='grid',groupBy='none',sortBy='name',sortDir='asc',query='')]}
    state=dict(layoutMode='single',activePane='left',splitRatio=.5,sidebarOpen=False,previewOpen=False,
               favorites=[],recents=[],panes={'left':tabs('l'),'right':tabs('r')})
    await page.evaluate("""s=>{localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(s));
        localStorage.setItem('filelane.floatingPanel.public-archive.v1',JSON.stringify({x:800,y:140,width:470,height:545}))}""",state)
    await page.reload(wait_until='domcontentloaded')
    archive = page.locator('.fl-archive')
    await button('全局档案').click(timeout=30000)
    await expect(archive.get_by_text('选择全局档案的存储位置',exact=True)).to_be_visible()
    await expect(button('选择档案文件夹',archive).first).to_be_enabled()
    checkpoint('empty native profile and unset-storage UI')

    vault = out/'临时公共档案'
    vault.mkdir()
    hotel = out/'临时来源'/'示例酒店'
    material = hotel/'宴会厅'/'图纸'/'FLOOR_SAMPLE.opaque'
    material.parent.mkdir(parents=True)
    material.write_bytes(b'FileLane isolated format sample\r\n')
    material2 = hotel/'合同'/'AGREEMENT.txt'
    material2.parent.mkdir(parents=True)
    material2.write_bytes(b'FileLane isolated agreement\r\n')
    before = {p.resolve():sha(p) for p in [material, material2]}
    result = await ipc('public-archive:set-directory', {'directory':str(vault)})
    assert Path(result['filePath']).parent.resolve() == vault.resolve()
    await button('刷新全局档案',archive).click()
    await expect(archive.get_by_text('导入第一份素材',exact=True)).to_be_visible()
    checkpoint('activate real isolated vault and refresh desktop UI (picker not automated)')

    await button('分组和标签',archive).click()
    form = archive.locator('form.fl-pa-form')
    for typ, original, renamed in [('分组','活动资料','活动资料组'), ('标签','会场标签','场地标签')]:
        await button(typ,form).click()
        box = form.get_by_label(typ+'名称')
        menu = form.get_by_label('管理'+typ)
        await box.fill(original)
        await button('新建'+typ,form).click()
        await menu.select_option(original)
        await box.fill(renamed)
        await button('重命名'+typ,form).click()
        await menu.select_option(renamed)
        await button('删除'+typ,form).click()
        await button('确认删除',form).click()
        await expect(menu.locator('option',has_text=renamed)).to_have_count(0)
        await box.fill(renamed)
        await button('新建'+typ,form).click()
        await expect(menu.locator('option',has_text=renamed)).to_have_count(1)
    await button('完成', form).click()
    checkpoint('both group and tag create/rename/delete/recreate using controls')

    # Emit the event WebView2 sends after accepting an Explorer drop. The OS gesture
    # itself is not generated. Native file IO and unchanged sources are verified below.
    target = archive.locator('[data-drop-archive][data-group="活动资料组"]')
    x,y = await target.evaluate("""e=>{const r=e.getBoundingClientRect(),s=devicePixelRatio;
      return [(r.x+r.width/2)*s,(r.y+r.height/2)*s]}""")
    await page.evaluate("""async p=>window.__TAURI_INTERNALS__.invoke('plugin:event|emit',
      {event:'tauri://drag-drop',payload:p})""", dict(paths=[str(hotel)], position=dict(x=x,y=y)))
    await expect(archive.get_by_text('全局档案 · 2 项 · 1 套资料',exact=True)).to_be_visible(timeout=15000)
    data=(await ipc('public-archive:load'))['store']
    assert len(data['entries'])==2
    imported_paths={}
    for e in data['entries']:
        orig=hotel / e['collectionPath']
        cp=Path(e['sourcePath']).resolve()
        assert cp.is_relative_to(vault.resolve()) and orig.resolve() in before
        assert e['collection']=='示例酒店' and e['category']=='活动资料组' and sha(cp)==before[orig.resolve()]
        imported_paths[orig.name]=cp
    checkpoint('native drop-notification routing, nested import, group routing and file SHA-256')
    card=lambda scope,title:scope.locator('[data-item-id]').filter(has_text=title).first
    await card(archive,'宴会厅').dblclick()
    await card(archive,'图纸').dblclick()
    await expect(card(archive,'FLOOR_SAMPLE')).to_be_visible()
    await archive.screenshot(path=out/'archive-nested.png', mask=[archive.locator('.fl-bw-preview'),archive.locator('.fl-archive-status')])
    await button('全局档案').click()
    await archive.get_by_role('button',name='全部素材').first.click()
    search=page.get_by_placeholder('搜索名称、分组、标签、备注…')
    await search.fill('FLOOR_SAMPLE')
    await expect(card(archive,'FLOOR_SAMPLE')).to_be_visible()
    await expect(card(archive,'AGREEMENT')).to_have_count(0)
    await card(archive,'FLOOR_SAMPLE').click()
    thumbnail_state=await card(archive,'FLOOR_SAMPLE').evaluate("""e=>({images:e.querySelectorAll('img').length,
        icons:e.querySelectorAll('svg').length,label:e.innerText})""")
    checkpoint('nested folder navigation; global search matches correct file only',thumbnail_state)
    inspector=archive.get_by_label('档案详情',exact=True).filter(has=page.locator('.fl-pa-target')).first
    await inspector.get_by_label('目标项目').select_option(str(Path(record['rootPath'])))
    # Exercise the actual project action and verify bytes after a filename collision;
    # never use an OS clipboard or write anywhere but our synthetic project.
    dest=Path(record['rootPath'])/material.name
    dest.write_bytes(b'preexisting synthetic target')
    await button('复制到文件夹',inspector).click()
    await expect(page.get_by_text('目标已存在，未覆盖',exact=False).last).to_be_visible(timeout=15000)
    assert dest.read_bytes()==b'preexisting synthetic target'
    dest.rename(dest.with_suffix('.previous'))
    await button('复制到文件夹',inspector).click()
    for _ in range(200):
        matches=[p for p in dest.parent.glob('*.*') if p.is_file() and sha(p)==before[material.resolve()]]
        if matches: break
        await asyncio.sleep(.05)
    assert matches and dest.with_suffix('.previous').read_bytes()==b'preexisting synthetic target'
    checkpoint('copy out to selected project preserves existing collision and both source hashes')
    await button('浏览').click()
    toolbar=button('快捷档案')
    await toolbar.click()
    panel=page.locator('[data-floating-panel-id="public-archive"]')
    await expect(panel).to_be_visible()
    await panel.get_by_label('搜索公共档案').fill('FLOOR_SAMPLE')
    await expect(card(panel,'FLOOR_SAMPLE')).to_be_visible()
    await panel.screenshot(path=out/'archive-quick.png')
    # Real pointer gesture in this private WebView2 only. Use actual visible source
    # filenames and directory cards, not an HTML5 drop/drag event injection.
    async def move_to(source, target, ghost=True, endXY=None):
        async def clickpoint(locator):
            await locator.scroll_into_view_if_needed()
            return await locator.evaluate("""e=>{const r=e.getBoundingClientRect();
              for(const f of [.5,.25,.75,.1,.9])for(const g of [.5,.3,.7]){
                const x=r.x+r.width*f,y=r.y+r.height*g;
                if(e.contains(document.elementFromPoint(x,y)))return [x,y]}
              throw Error('No exposed hit point for '+e.className)}""")
        start=await clickpoint(source)
        end=endXY if endXY else await clickpoint(target)
        await page.mouse.move(*start)
        await page.mouse.down()
        try:
            await page.mouse.move(*end,steps=15)
            if ghost: await expect(page.locator('.fl-fb-drag-ghost')).to_be_visible()
        finally:
            await page.mouse.up()
    browser_view=page.get_by_test_id('bw-pane-left')
    await move_to(card(panel,'FLOOR_SAMPLE'),card(browser_view,'接收'))
    for _ in range(180):
        if (browser_dest/material.name).is_file(): break
        await asyncio.sleep(.05)
    assert sha(browser_dest/material.name)==before[material.resolve()]
    await move_to(card(browser_view,'FROM_BROWSE'),panel.locator('[data-drop-archive]'))
    for _ in range(160):
        data_after=(await ipc('public-archive:load'))['store']
        inbound=next((e for e in data_after['entries'] if Path(e.get('sourcePath') or '').name=='FROM_BROWSE.txt'),None)
        if inbound: break
        await asyncio.sleep(.05)
    assert inbound and Path(inbound['sourcePath']).resolve().is_relative_to(vault.resolve()) and sha(Path(inbound['sourcePath']))==sha(browser_file)
    checkpoint('two real in-window drag gestures: shared quick panel to browser folder and browser file to quick panel; real copies preserve sources')
    data=data_after
    await panel.get_by_label('搜索公共档案').fill('FLOOR_SAMPLE')
    await button('项目').click()
    await expect(panel).to_be_visible()
    await expect(panel.get_by_label('搜索公共档案')).to_have_value('FLOOR_SAMPLE')
    await expect(card(panel,'FLOOR_SAMPLE')).to_be_visible()
    checkpoint('shared quick panel in Browse and Project; query and real asset survive workspace switch')
    await toolbar.click()
    await page.locator('.fl-project-home').get_by_text(record['name'],exact=True).first.click()
    folder=page.locator('.react-flow__node[data-id="folder-focus-test"]')
    await expect(folder.get_by_text('second.txt',exact=True).first).to_be_visible(timeout=20000)
    await toolbar.click()
    await panel.get_by_label('搜索公共档案').fill('AGREEMENT')
    sample=card(panel,'AGREEMENT')
    await expect(sample).to_be_visible()
    # Find an exposed *blank canvas* point, explicitly excluding folders/cards,
    # overlays, controls, minimap, edge groups and all workbench drop regions.
    xy=await page.evaluate("""()=>{const pane=document.querySelector('.react-flow__pane');
      const r=pane.getBoundingClientRect();
      for(let y=r.y+35;y<Math.min(r.bottom,innerHeight)-20;y+=24)
      for(let x=r.x+18;x<Math.min(r.right,innerWidth)-20;x+=24){
        const e=document.elementFromPoint(x,y);
        if(e===pane || (e?.closest('.react-flow__pane') && !e.closest('.react-flow__node,.react-flow__edge') && e.closest('.react-flow__viewport') && !e.closest('button')))
          return [x,y]}
      throw Error('no available blank canvas point')}""")
    await move_to(sample,None,endXY=xy)
    txt=Path(record['rootPath'])/'AGREEMENT.txt'
    added=page.locator('.react-flow__node').filter(has_text='AGREEMENT').first
    await expect(added).to_be_visible(timeout=16000)
    assert txt.is_file() and sha(txt)==before[material2.resolve()]
    checkpoint('archive quick panel dragged to exposed active project canvas: actual local file plus real node')
    await toolbar.click()
    await page.locator('.react-flow__controls-fitview').click()
    await page.wait_for_timeout(600)
    await toolbar.click()
    await expect(panel).to_be_visible()
    target=panel.locator('[data-drop-archive]')
    # Real XYFlow node drag into the archive must copy the file, then restore XY.
    n=await added.get_attribute('data-id')
    oldpos=await added.evaluate('e=>e.style.transform')
    allstart=(await ipc('public-archive:load'))['store']
    ids={e['id'] for e in allstart['entries']}
    await move_to(added,target,ghost=False)
    async def new_import(old,name):
        for _ in range(180):
            store=(await ipc('public-archive:load'))['store']
            for e in store['entries']:
                if e['id'] not in old and Path(e.get('sourcePath') or '').name==name:
                    return e,store
            await asyncio.sleep(.05)
        raise AssertionError('dragged file was not collected: '+name)
    got,data=await new_import(ids,'AGREEMENT.txt')
    assert sha(Path(got['sourcePath']))==sha(txt) and await added.get_attribute('data-id')==n
    assert await added.evaluate('e=>e.style.transform')==oldpos
    checkpoint('real project file node dragged to quick panel: copied bytes, node ID and position unchanged')
    ids={e['id'] for e in data['entries']}
    oldfolder=await folder.evaluate('e=>e.style.transform')
    child=folder.get_by_text('second.txt',exact=True).first
    await move_to(child,target,ghost=False)
    got,data=await new_import(ids,'second.txt')
    childfile=Path(record['rootPath'])/'assets'/'second.txt'
    assert sha(Path(got['sourcePath']))==sha(childfile)
    assert await folder.evaluate('e=>e.style.transform')==oldfolder
    checkpoint('real file from folder node grid dragged to quick panel: copied bytes, original folder position and child file unchanged')
    await page.reload(wait_until='domcontentloaded')
    reopened=(await ipc('public-archive:load'))['store']
    assert {e['id'] for e in reopened['entries']}=={e['id'] for e in data['entries']}
    assert '活动资料组' in reopened['groups'] and '场地标签' in reopened['tags']
    assert all(p.is_file() and sha(p)==digest for p,digest in before.items())
    assert all(sha(imported_paths[p.name])==digest for p,digest in before.items())
    checkpoint('reload retains archive IDs, groups, tags, location and all original/archive bytes')

    # Optional release-manager visual smoke in the same isolated window. Never
    # click query/download/install, nor modify any real registered application.
    try:
        await button('设置').click(timeout=6000)
        await button('应用与工具管理').last.click(timeout=6000)
        repo_input=page.get_by_label('GitHub 仓库链接')
        await expect(repo_input).to_be_visible(timeout=9000)
        await repo_input.fill('https://github.com/example/fixture')
        await expect(repo_input).to_have_value('https://github.com/example/fixture')
        release=button('选择发布安装包').first
        await expect(release).to_be_visible(timeout=9000)
        await repo_input.locator('..').screenshot(path=out/'app-manager-repository.png')
        checkpoint('Settings app manager: repository input, release package picker affordance visible; no network or execution')
    except Exception as ex:
        (out/'app-manager-optional.txt').write_text(str(ex),encoding='utf8')
        print('OPTIONAL app manager visual smoke incomplete:', str(ex),flush=True)


host.exercise=exercise
host.PASS_MESSAGE='PASS FileLane public archive isolated Windows acceptance; see archive-checks.json'
async def guarded_main():
    """Preserve the regular dev binary. Cargo may share build artifacts, but the
    private Tauri config is embedded in its exe. Do not leave that exe in place.
    """
    import os
    import shutil
    import tempfile
    import psutil
    if any((p.info['name'] or '').lower() in ('filelane.exe','cargo.exe','rustc.exe') for p in psutil.process_iter(['name'])):
        raise SystemExit('Skipped: normal FileLane or Rust build is running.')
    exe=host.ROOT/'src-tauri'/'target'/'debug'/'filelane.exe'
    if exe.is_symlink() or (exe.parent.exists() and exe.parent.is_symlink()):
        raise SystemExit('Refusing to touch a symlinked debug artifact')
    seen=[]
    original_fixture=host.fixture
    def remember(directory):
        seen.append(directory)
        return original_fixture(directory)
    host.fixture=remember
    with tempfile.TemporaryDirectory(prefix='filelane-archive-debug-backup-') as backup:
        location=Path(backup)/'filelane.exe'
        if exe.is_file():
            shutil.copy2(exe,location)
            if sha(exe)!=sha(location): raise RuntimeError('Cannot verify pre-test executable backup')
        try:
            await host.main()
        finally:
            host.fixture=original_fixture
            if seen and exe.is_file() and (seen[0]/'private-tauri.json').is_file():
                cfg=json.loads((seen[0]/'private-tauri.json').read_text(encoding='utf8'))
                raw=exe.read_bytes()
                markers=[cfg['identifier'],cfg['build']['devUrl']]
                if cfg['identifier'].startswith('dev.filelane.focus.') and all(m.encode() in raw for m in markers):
                    if any((p.info['name'] or '').lower() in ('filelane.exe','cargo.exe','rustc.exe') and p.is_running()
                           for p in psutil.process_iter(['name'])):
                        kept=seen[0]/'previous-debug-executable'
                        if location.exists(): shutil.copy2(location,kept)
                        print('Normal/build process present; skipped restoring executable. Backup:',kept,flush=True)
                    elif location.exists():
                        # Atomic replacement avoids modifying Cargo hardlinked artifacts in place.
                        with tempfile.NamedTemporaryFile(delete=False,dir=exe.parent,suffix='.archive-restore') as f:
                            stage=Path(f.name)
                        try:
                            shutil.copy2(location,stage)
                            if sha(stage)!=sha(location): raise RuntimeError('Regular executable backup mismatch')
                            if sha(exe)!=hashlib.sha256(raw).hexdigest(): raise RuntimeError('Debug target changed concurrently')
                            os.replace(stage,exe)
                        finally:
                            stage.unlink(missing_ok=True)
                    elif sha(exe)==hashlib.sha256(raw).hexdigest():
                        exe.unlink()
                elif location.exists() and sha(exe)!=sha(location):
                    shutil.copy2(location,seen[0]/'previous-debug-executable')
                    print('Debug executable is not this test build; left unchanged.',flush=True)

if __name__=='__main__':
    asyncio.run(guarded_main())
