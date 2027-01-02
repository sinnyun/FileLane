"""Real app acceptance module, invoked by test-architecture-real-app.py.

Uses its single private Windows Tauri session/real IPC and CDP. Never launches
an app/browser, patches imports, replaces IPC, or writes outside fixture root.
Package install is delegated to the runner's native private-dialog helper.
"""
from __future__ import annotations
import asyncio
import hashlib
import json
import re
import shutil
import time
import zlib
import zipfile
from pathlib import Path
from playwright.async_api import expect

HERE=Path(__file__).resolve().parent.parent
EXT=HERE.parent/'FileLane-Extensions'
PACKAGE_IDS={
  'print-dimensions': 'io.filelane.extensions.print-dimensions',
  'image-metadata': 'io.filelane.extensions.image-metadata',
  'svg-renderer': 'io.filelane.extensions.svg',
}
PACKAGES=[
  ('print-dimensions','1.0.0'),
  ('image-metadata','1.0.0'),
  ('svg-renderer','1.0.1'),
]
EXPECTED_SOURCE=HERE/'docs/architecture/business-extension-ui-evidence/worker-reports.json'
EXPECTED={p['manifest']['id']:p for p in json.loads(EXPECTED_SOURCE.read_text(encoding='utf-8-sig'))['packages']}

def package_path(folder,version):
    path=EXT/'dist'/folder/(PACKAGE_IDS[folder]+'-'+version+'-windows-x86_64.zip')
    return path.resolve(strict=True)

def copy_samples(folder):
    """Use only repo's tiny synthetic demonstration sample files."""
    paths={}
    for kind,ext in [('print-dimensions','png'),('image-metadata','jpg')]:
        src=EXT/'extensions'/kind/('sample.'+ext)
        dst=folder/src.name
        shutil.copyfile(src,dst)
        expected=EXPECTED[PACKAGE_IDS[kind]]['sample']
        assert hashlib.sha256(dst.read_bytes()).hexdigest()==expected['sha256']
        shutil.copyfile(dst,folder/('sample-copy.'+ext))
        paths[kind]=dst
    svg=folder/'acceptance.svg'
    svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 90" width="180" height="90"><rect width="180" height="90" fill="#173a61"/><circle cx="90" cy="45" r="33" fill="#ffca54"/></svg>',encoding='utf8')
    paths['svg-renderer']=svg
    (folder/'broken.png').write_bytes(b'\x89PNG\r\n\x1a\nbroken')
    (folder/'broken.jpg').write_bytes(b'\xff\xd8\xff\xe0broken')
    return paths

def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def verify_report_fields(actual,want):
    """Host actions consume the selected items in visual/file ordering, not click ordering."""
    if want and all(re.match(r'^\[\d+\] .+ · ', label) for label,_ in want):
        def groups(rows):
            found={}
            index_by_name={}
            name_by_index={}
            for label,value in rows:
                m=re.fullmatch(r'\[(\d+)\] (.+?) · (.+)',label)
                assert m,label
                index,filename,field=m.groups();index=int(index)
                assert index_by_name.setdefault(filename,index)==index
                assert name_by_index.setdefault(index,filename)==filename
                found.setdefault(filename,[]).append([field,value])
            assert list(name_by_index)==list(range(1,len(name_by_index)+1))
            return found
        assert groups(actual)==groups(want),(actual,want)
    else:
        assert actual==want,(actual,want)

def simple_canvas_item(p,i):
    return dict(id='acceptance-node-'+str(i),kind='file',title=p.name,sourcePath=str(p),archiveSource=None,
        mimeType={'png':'image/png','jpg':'image/jpeg','svg':'image/svg+xml'}[p.suffix[1:]],
        position=dict(x=45+i*270,y=100),size=dict(width=215,height=145),rotation=0,zIndex=i+1,
        parentGroupId=None,displayUrl=None,loadedLod='lod0',
        metadata=dict(size=p.stat().st_size,mtimeMs=p.stat().st_mtime_ns//1_000_000))

async def exercise(page, root, report, api):
    root=Path(root).resolve(strict=True)
    assert root.name and (await page.evaluate("Boolean(window.__TAURI_INTERNALS__)"))
    ipc=lambda cmd,p=None:api.native_ipc(page,cmd,p)
    info=await ipc('host:get-info')
    assert root.parent in Path(info['configDir']).resolve().parents
    screenshots=root/'screenshots';screenshots.mkdir(exist_ok=True)
    workspaces=('浏览','项目','资产库','项目库')
    browser=page.get_by_test_id('bw-pane-left')
    canvas=page.get_by_test_id('rf-workspace')
    vault=page.locator('.fl-vault-viewport:visible')
    library=page.locator('.fl-library:visible')
    menu=page.get_by_test_id('browser-context-menu')
    dialog=page.get_by_role('dialog',name='文件工具',exact=True)
    toolreports=page.locator('[data-extension-tool-report]:visible')
    inspectors=page.locator('[data-extension-inspector]:visible')
    preview=page.get_by_role('dialog',name='扩展文件预览',exact=True)
    title='真实扩展验收独立项目'
    installed={}
    data={}
    assets={}
    async def snap(label):
        await page.screenshot(path=screenshots/(label+'.png'))
    async def case(label,func):
        async def wrapper():
            try:
                result=await func()
                print('PASS REAL APP EXTENSION',label,flush=True)
                return result
            except Exception:
                try:
                    (screenshots/(label+'.body.txt')).write_text(await page.locator('body').inner_text(),encoding='utf8')
                    await snap(label+'-failed')
                except Exception: pass
                raise
        await api.safe_case(report,'extensions-'+label,wrapper)
        if hasattr(api,'dump_partial'): await api.dump_partial(report)
        return report['checks'][-1]['status']=='pass'
    async def ensure_settings():
        settings=page.get_by_role('dialog',name='设置',exact=True)
        if not await settings.is_visible():
            await page.get_by_role('button',name='设置',exact=True).click()
        tab=settings.get_by_role('tab',name='插件管理',exact=True)
        if await tab.get_attribute('aria-selected')!='true': await tab.click()
        await settings.get_by_role('button',name='已安装扩展',exact=True).click()
        return settings
    async def close_settings():
        settings=page.get_by_role('dialog',name='设置',exact=True)
        if await settings.is_visible():await settings.get_by_role('button',name='关闭设置').click()
    async def configure(folder,enabled):
        mid=PACKAGE_IDS[folder]
        manifest=installed[mid]
        settings=await ensure_settings()
        row=settings.locator('[data-extension-id="'+mid+'"]')
        await expect(row).to_be_visible(timeout=20000)
        name=manifest['name']
        wanted='已启用' if enabled else '已禁用'
        state=row.get_by_text(wanted,exact=True)
        if not await state.is_visible():
            await row.get_by_role('button',name=('启用 ' if enabled else '禁用 ')+name,exact=True).click()
            if enabled:await settings.get_by_role('button',name='确认启用').click()
        await expect(state).to_be_visible(timeout=20000)
        records=(await ipc('extension-host:list',{}))['extensions']
        record=next(r for r in records if r['manifest']['id']==mid)
        assert record['enabled'] is enabled and record.get('active',False) is enabled,record
        return record
    async def install():
        modes={}
        starting=(await ipc('extension-host:list',{}))['extensions']
        resuming=any(r['manifest']['id'] in PACKAGE_IDS.values() for r in starting)
        if resuming:
            await page.reload(wait_until='domcontentloaded')
            await page.locator('.fl-main-window').wait_for(state='visible',timeout=30000)
        for folder,version in PACKAGES:
            path=package_path(folder,version)
            if folder in ('print-dimensions','image-metadata'):
                assert digest(path)==EXPECTED[PACKAGE_IDS[folder]]['zip']['sha256']
            ident=PACKAGE_IDS[folder]
            prior=(await ipc('extension-host:list',{}))['extensions']
            previous=next((row for row in prior if row['manifest']['id']==ident),None)
            if previous is None:
                if resuming:
                    # Previous run proved this hidden desktop does not expose its
                    # file picker to CDP. Use the identical native install command
                    # and remount Settings to make the real store authoritative.
                    install_result=await ipc('extension-host:install',{'path':str(path)})
                    modes[folder]='native-bridge+profile-refresh-after-picker-limit'
                    await page.reload(wait_until='domcontentloaded')
                    await page.locator('.fl-main-window').wait_for(state='visible',timeout=30000)
                else:
                    install_result=await api.install_package(page,path)
                    modes[folder]=install_result.get('_installationEntry','native-bridge+settings-refresh')
                records=(await ipc('extension-host:list',{}))['extensions']
                record=next(r for r in records if r['manifest']['id']==ident)
                assert record['manifest']['version']==version and record['enabled'] is False,record
            else:
                # The runner may resume on the same single private instance
                # after an inaccessible native picker. Reuse only the exact
                # previously installed synthetic package after byte comparison.
                base=Path(info['configDir'])/'extensions-v1'
                index=json.loads((base/'installed.json').read_bytes())
                captured=next(r for r in index if r['manifest']['id']==ident)
                installed_dir=(base/'packages'/ident/(version+'-'+captured['digest'])).resolve(strict=True)
                assert base.resolve() in installed_dir.parents
                with zipfile.ZipFile(path) as z:
                    assert json.loads(z.read('manifest.json'))==previous['manifest']==captured['manifest']
                    for member in z.infolist():
                        if member.is_dir():continue
                        local=(installed_dir/member.filename).resolve(strict=True)
                        assert installed_dir in local.parents
                        assert local.read_bytes()==z.read(member.filename),member.filename
                record=previous
                modes[folder]='resumed-exact-package-from-private-native-install'
            installed[record['manifest']['id']]=record['manifest']
            await configure(folder,True)
        await snap('01-installed-enabled')
        await close_settings()
        return {'installed':list(installed.values()),'nativePackageInstallEntry':modes}
    if not await case('install-enable-three-packages',install):
        await close_settings()
        return
    # Isolated project, ordinary browser and asset vault all refer to real files.
    files=root/'format-fixtures';files.mkdir()
    data=copy_samples(files)
    original={p:(digest(p),p.stat().st_mtime_ns) for p in files.iterdir() if p.is_file()}
    project_dir=root/'format-project';project_dir.mkdir()
    (project_dir/'.filelane').mkdir()
    stamp='2027-01-02T00:00:00Z'
    doc=dict(version=1,name=title,rootPath=str(project_dir),viewport=dict(x=0,y=0,zoom=1,width=1280,height=840,
        bounds=dict(minX=0,minY=0,maxX=1280,maxY=840)),items=[simple_canvas_item(p,i) for i,p in enumerate(data.values())],
        relations=[],savedAt=stamp)
    workspace_file=project_dir/'.filelane'/'project.json'
    api.dump(workspace_file,doc)
    project=dict(id='real-extension-fixture',name=title,rootPath=str(project_dir),workspaceFilePath=str(workspace_file),
        createdAt=stamp,lastOpenedAt=stamp)
    libroot=root/'project-library';libroot.mkdir()
    libproject=libroot/'在线格式项目';libproject.mkdir()
    for p in data.values():shutil.copyfile(p,libproject/p.name)
    original.update({p:(digest(p),p.stat().st_mtime_ns) for p in libproject.iterdir() if p.is_file()})
    assetdir=root/'asset-vault';assetdir.mkdir()
    async def setup():
        vr=await ipc('asset-vault:create-or-open',{'directory':str(assetdir),'name':'真实扩展验收资产库'})
        vault_id=vr['vault']['id']
        await ipc('asset-vault:add-source',{'mode':'indexed','kind':'watch_folder','path':str(files),'name':'真实格式合成源','watchEnabled':False})
        until=time.monotonic()+45
        while time.monotonic()<until:
            layout=await ipc('asset-vault:query-layout',{'query':{}})
            ids=[i['id'] for i in layout.get('items',[])]
            rows=(await ipc('asset-vault:fetch-window',{'ids':ids}))['entries'] if ids else []
            by_name={Path(e['sourcePath']).name:e for e in rows if e.get('sourcePath')}
            if all(p.name in by_name for p in data.values()):
                assets.update(by_name);break
            await asyncio.sleep(.4)
        assert all(p.name in assets for p in data.values()),assets
        assert all(Path(assets[p.name]['sourcePath']).resolve()==p.resolve() for p in data.values())
        # Project library's real disk-index result goes into its existing private IndexedDB
        # through production merge(). This bypasses only the native folder-picker UI;
        # no report/index mock and no manufactured online/offline records.
        scan=await ipc('library:scan',{'path':str(libproject),'root':False})
        assert {p.name for p in data.values()} <= {r['relPath'] for r in scan['files']}
        state=dict(layoutMode='single',activePane='left',splitRatio=.5,sidebarOpen=False,previewOpen=True,favorites=[],recents=[],panes={
            key:dict(activeTabId=key,tabs=[dict(id=key,path=str(files),viewMode='grid',groupBy='none',sortBy='name',sortDir='asc',query='')]) for key in ('left','right')})
        await page.evaluate("""async d=>{
          const {merge}=await import('/src/plugins/workspace-library/logic/model.ts');
          const lib={name:'真实格式项目库',path:d.libroot,projects:[merge(d.libproject,d.scan)]};
          {
            const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('keyval-store',1);req.onupgradeneeded=()=>req.result.createObjectStore('keyval');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
            await new Promise((resolve,reject)=>{const tx=db.transaction('keyval','readwrite');tx.objectStore('keyval').put({libs:[lib]},'filelane.library.v1');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});db.close();
          }
          localStorage.setItem('filelane.library.location',JSON.stringify({library:lib.path,selected:lib.projects[0].path,detail:true}));
          localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(d.state));
          const previous=JSON.parse(localStorage.getItem('filelane:projects:v1')||'[]');
          localStorage.setItem('filelane:projects:v1',JSON.stringify([...previous.filter(p=>p.id!==d.project.id),d.project]));
        }""",{'state':state,'project':project,'scan':scan,'libroot':str(libroot),'libproject':str(libproject)})
        await page.reload(wait_until='domcontentloaded')
        await page.locator('.fl-main-window').wait_for(state='visible',timeout=30000)
        return {'privateAssetVault':vault_id,'assetEntries':len(assets),'realLibraryScanRows':len(scan['files']),'project':str(project_dir)}
    if not await case('prepare-real-fixtures',setup):return
    async def open_workspace(w):
        await api.switch(page,w)
        if w=='项目':
            if await page.locator('.fl-project-home:visible').is_visible():
                await page.locator('.fl-project-home:visible').get_by_text(title,exact=True).first.click()
            await expect(canvas).to_be_visible(timeout=30000)
        elif w=='浏览':
            await expect(browser).to_be_visible()
            if not await browser.get_by_text('sample.png',exact=True).first.is_visible():
                await browser.locator('.fl-fb-scroll').focus()
                await page.keyboard.press('Control+l')
                address=browser.get_by_label('地址栏路径')
                if not await address.is_visible():
                    crumb=browser.locator('.fl-fb-crumb-box').first
                    box=await crumb.bounding_box()
                    await crumb.click(position={'x':box['width']-6,'y':box['height']/2})
                await address.fill(str(files));await address.press('Enter')
            await expect(browser.get_by_text('sample.png',exact=True).first).to_be_visible(timeout=20000)
        elif w=='资产库':
            await expect(vault).to_be_visible(timeout=20000)
        elif w=='项目库':
            await expect(library).to_be_visible(timeout=20000)
            if not await library.get_by_text('sample.png',exact=True).first.is_visible():
                await library.get_by_text('在线格式项目',exact=True).first.dblclick()
    def target(w,folder):
        p=data[folder]
        if w=='浏览':return browser.get_by_text(p.name,exact=True).first
        if w=='项目':return canvas.locator('.react-flow__node[data-id="acceptance-node-'+str(list(data).index(folder))+'"]')
        if w=='资产库':return vault.locator('[data-entry-id="'+assets[p.name]['id']+'"]')
        return library.get_by_text(p.name,exact=True).first
    def cap(folder,kind):
        row=next(c for c in installed[PACKAGE_IDS[folder]]['capabilities'] if c['kind']==kind)
        return PACKAGE_IDS[folder]+':'+row['id']
    async def show_expected(outlet,expected):
        box=outlet.locator('.fl-extension-report')
        await expect(box).to_be_visible(timeout=40000)
        if expected.get('summary'):await expect(box.locator('p')).to_have_text(expected['summary'])
        want=await page.evaluate("""fields=>fields.map(f=>[f.label,(f.value===null?'—':String(f.value))+(f.unit?' '+f.unit:'')])""",expected['fields'])
        actual=await box.locator('dl > div').evaluate_all("""nodes=>nodes.map(e=>[e.querySelector('dt').textContent.trim(),e.querySelector('dd').textContent.trim()])""")
        verify_report_fields(actual,want)
        return actual
    async def inspect(w,folder,label):
        item=target(w,folder)
        await item.click(timeout=15000)
        slot=page.locator('[data-extension-inspector-provider="'+cap(folder,'inspector')+'"]:visible')
        await expect(slot).to_be_visible(timeout=40000)
        await slot.scroll_into_view_if_needed()
        rows=await show_expected(slot,EXPECTED[PACKAGE_IDS[folder]]['sample']['inspector']['report'])
        await snap(label+'-inspector')
        return rows
    async def open_action(w,item,action,panel=False):
        if w=='项目库':
            await item.click()
            await library.locator('.lib-file-primary-actions summary').filter(has_text='更多操作').click()
            scope=page
        elif panel:
            await item.click()
            await page.get_by_role('button',name='文件工具',exact=True).click()
            await expect(dialog).to_be_visible()
            scope=dialog
        else:
            await item.click(button='right')
            await expect(menu).to_be_visible(timeout=15000)
            scope=menu
        found=scope.locator('[data-extension-tool="'+action+'"]:visible')
        await expect(found).to_have_count(1)
        return found
    async def close_tool():
        if await toolreports.count():
            close=page.get_by_role('button',name='关闭扩展工具报告')
            if await close.is_enabled():await close.click()
        if await dialog.is_visible():
            close=dialog.get_by_role('button',name='关闭文件工具')
            if await close.is_enabled():await close.click()
        if await menu.is_visible():
            await page.keyboard.press('Escape')
        if await library.is_visible():
            details=library.locator('.lib-file-primary-actions details[open] summary')
            if await details.count() and await details.first.is_visible():await details.first.click()
    async def show_tool(folder,expected,label,expected_paths=None):
        await expect(toolreports).to_have_count(1,timeout=15000)
        await expect(toolreports).to_have_attribute('data-extension-tool-report',cap(folder,'tool'))
        await expect(toolreports.get_by_text('执行完成',exact=True)).to_be_visible(timeout=40000)
        rows=await show_expected(toolreports,expected)
        if expected_paths:
            targets=toolreports.locator('.fl-extension-tool-targets')
            await targets.get_by_text('查看本次操作文件',exact=True).click()
            listed=await targets.locator('code').evaluate_all("els=>els.map(el=>el.title)")
            assert {Path(p).resolve() for p in listed}=={p.resolve() for p in expected_paths}
            actual_order=list(dict.fromkeys(re.fullmatch(r'\[\d+\] (.+?) · .+',field[0]).group(1) for field in rows))
            assert actual_order==[Path(p).name for p in listed]
        await snap(label+'-report')
        await page.get_by_role('button',name='关闭扩展工具报告').click()
        return rows
    for w,tag in zip(workspaces,('browser','canvas','asset','library')):
        for folder in ('print-dimensions','image-metadata'):
            async def check(w=w,folder=folder,tag=tag):
                await close_tool()
                await open_workspace(w)
                label=tag+'-'+folder
                fields=await inspect(w,folder,label)
                found=await open_action(w,target(w,folder),cap(folder,'tool'),panel=w in ('浏览','项目') and folder=='print-dimensions')
                await found.click()
                rows=await show_tool(folder,EXPECTED[PACKAGE_IDS[folder]]['sample']['tool']['report'],label)
                return {'inspectorFields':fields,'toolFields':rows,'realWorker':True}
            await case(tag+'-'+folder,check)
    # Full homogeneous native batch and corrupt input from actual browser selection.
    for folder in ('print-dimensions','image-metadata'):
        async def batch(folder=folder):
            await close_tool(); await open_workspace('浏览')
            package=EXPECTED[PACKAGE_IDS[folder]]
            names=package['batch']['names']
            for i,n in enumerate(names):
                await browser.get_by_text(n,exact=True).first.click(modifiers=['Control'] if i else [])
            await browser.get_by_text(names[-1],exact=True).first.click(button='right')
            await expect(menu).to_be_visible()
            await menu.locator('[data-extension-tool="'+cap(folder,'tool')+'"]').click()
            rows=await show_tool(folder,package['batch']['report']['report'],'batch-'+folder,expected_paths=[files/n for n in names])
            return {'names':names,'fields':rows}
        await case('batch-'+folder,batch)
        async def corrupt(folder=folder):
            await close_tool(); await open_workspace('浏览')
            name='broken.'+data[folder].suffix[1:]
            item=browser.get_by_text(name,exact=True).first
            await item.click()
            slot=page.locator('[data-extension-inspector-provider="'+cap(folder,'inspector')+'"]:visible')
            await expect(slot).to_be_visible(timeout=40000)
            await expect(slot.get_by_role('alert')).to_be_visible(timeout=40000)
            inspector_error=await slot.get_by_role('alert').inner_text()
            assert not await slot.locator('.fl-extension-report').count()
            found=await open_action('浏览',item,cap(folder,'tool'))
            await found.click()
            await expect(toolreports.get_by_role('alert')).to_be_visible(timeout=40000)
            assert not await toolreports.locator('.fl-extension-report').count()
            error=await toolreports.get_by_role('alert').inner_text()
            await snap('corrupt-'+folder)
            await close_tool()
            return {'error':error,'inspectorError':inspector_error,'noFabricatedReport':True}
        await case('corrupt-'+folder,corrupt)
    async def mixed():
        await close_tool();await open_workspace('浏览')
        a=target('浏览','print-dimensions');b=target('浏览','image-metadata')
        await a.click();await b.click(modifiers=['Control']);await b.click(button='right')
        await expect(menu).to_be_visible()
        await expect(menu.locator('[data-extension-tool="'+cap('print-dimensions','tool')+'"]')).to_have_count(0)
        await expect(menu.locator('[data-extension-tool="'+cap('image-metadata','tool')+'"]')).to_have_count(0)
        await page.keyboard.press('Escape')
        await page.get_by_role('button',name='文件工具',exact=True).click()
        await expect(dialog).to_be_visible()
        await expect(dialog.locator('[data-extension-tool="'+cap('print-dimensions','tool')+'"]')).to_have_count(0)
        await expect(dialog.locator('[data-extension-tool="'+cap('image-metadata','tool')+'"]')).to_have_count(0)
        await close_tool()
        return {'mixedFormatsHaveNoPartialTool':True}
    await case('mixed-format-selection',mixed)
    async def static_preview(w):
        await close_tool(); await open_workspace(w)
        item=target(w,'svg-renderer')
        if w=='项目库':
            await item.click()
            await library.locator('.lib-file-primary-actions summary').filter(has_text='更多操作').click()
            loc=page.locator('[data-file-action="extension-preview"]:visible')
            if not await loc.count():loc=page.get_by_role('button',name='扩展预览',exact=True)
        else:
            await item.click(button='right')
            await expect(menu).to_be_visible()
            await expect(menu.get_by_role('menuitem',name='快速预览')).to_be_visible()
            loc=menu.locator('[data-file-action="extension-preview"]')
        await loc.click()
        await expect(preview).to_be_visible(timeout=25000)
        img=preview.locator('img[data-extension-preview]')
        await expect(img).to_be_visible(timeout=45000)
        await page.wait_for_function("""()=>[...document.querySelectorAll('img[data-extension-preview]')].some(i=>i.complete&&i.naturalWidth>0)""",timeout=25000)
        dims=await img.evaluate('i=>[i.naturalWidth,i.naturalHeight]')
        assert all(v>0 for v in dims)
        await snap('svg-'+w)
        await preview.get_by_role('button',name='关闭扩展文件预览',exact=True).click()
        await close_tool()
        return {'decodedNativeImagePx':dims,'originalQuickLookMenuPreserved':w!='项目库'}
    for w in ('浏览','项目','资产库'):
        await case('svg-preview-'+w,lambda w=w:static_preview(w))
    async def native_hash(w):
        await close_tool();await open_workspace(w)
        path=data['print-dimensions']
        content=path.read_bytes()
        expected={'SHA-256':hashlib.sha256(content).hexdigest(),'SHA-512':hashlib.sha512(content).hexdigest(),'CRC32':format(zlib.crc32(content),'08x')}
        found=await open_action(w,target(w,'print-dimensions'),'core:file-hash')
        await found.click()
        await expect(dialog).to_be_visible()
        await dialog.get_by_role('button',name='文件校验 · 运行',exact=True).click()
        for key,value in expected.items():
            await expect(dialog.get_by_text(key,exact=True)).to_be_visible(timeout=20000)
            body=(await dialog.inner_text()).lower()
            assert value.lower() in body,(key,body)
        await snap('hash-'+w)
        await close_tool()
        return {'hashes':expected,'notExternalSHA256':True}
    for w in ('浏览','项目','资产库','项目库'):
        await case('native-hash-'+w,lambda w=w:native_hash(w))
    async def disable():
        await close_tool()
        for folder,_ in PACKAGES:await configure(folder,False)
        await snap('02-disabled')
        await close_settings()
        await open_workspace('浏览')
        for folder in ('print-dimensions','image-metadata'):
            item=target('浏览',folder)
            await item.click()
            await expect(page.locator('[data-extension-inspector-provider="'+cap(folder,'inspector')+'"]:visible')).to_have_count(0)
            await item.click(button='right')
            await expect(menu).to_be_visible()
            await expect(menu.locator('[data-extension-tool="'+cap(folder,'tool')+'"]')).to_have_count(0)
            await expect(menu.locator('[data-extension-tool="core:file-hash"]')).to_be_visible()
            await page.keyboard.press('Escape')
        await target('浏览','svg-renderer').click(button='right')
        await expect(menu.locator('[data-file-action="extension-preview"]')).to_have_count(0)
        await expect(menu.get_by_role('menuitem',name='快速预览')).to_be_visible()
        await page.keyboard.press('Escape')
        for folder,_ in PACKAGES:await configure(folder,True)
        await close_settings()
        await target('浏览','print-dimensions').click()
        await expect(page.locator('[data-extension-inspector-provider="'+cap('print-dimensions','inspector')+'"]:visible')).to_be_visible(timeout=30000)
        return {'allPackagesDisabledThenRestored':True,'systemPreviewAndNativeHashRemain':True}
    await case('disable-reenable-ui',disable)
    async def unchanged():
        assert all(p.exists() and (digest(p),p.stat().st_mtime_ns)==saved for p,saved in original.items())
        return {'sourceFiles':len(original),'allSha256AndMtimeUnchanged':True,'fixtureRoot':str(root)}
    await case('source-integrity',unchanged)
    await close_tool();await close_settings()
    await api.switch(page,'项目')
    close=page.get_by_role('button',name='关闭 '+title,exact=True)
    if await close.is_visible():await close.click()
    await open_workspace('浏览')




async def rerun_batches(page, root, report, api):
    """Targeted retest after the original run exposed visual selection ordering."""
    root=Path(root).resolve(strict=True)
    info=await api.native_ipc(page,'host:get-info')
    assert root.parent in Path(info['configDir']).resolve().parents
    assert await page.evaluate("Boolean(window.__TAURI_INTERNALS__)")
    files=root/'format-fixtures'
    if not files.exists():
        files.mkdir()
        copy_samples(files)
    before={p:(digest(p),p.stat().st_mtime_ns) for p in files.iterdir() if p.is_file()}
    screenshots=root/'screenshots';screenshots.mkdir(exist_ok=True)
    browser=page.get_by_test_id('bw-pane-left')
    menu=page.get_by_test_id('browser-context-menu')
    reports=page.locator('[data-extension-tool-report]:visible')
    async def ensure_enabled(folder):
        ipc=lambda cmd,p=None:api.native_ipc(page,cmd,p)
        id=PACKAGE_IDS[folder]
        record=next((r for r in (await ipc('extension-host:list',{}))['extensions'] if r['manifest']['id']==id),None)
        if record is None:
            record=await api.install_package(page,package_path(folder,'1.0.0'))
        if not record.get('active'):
            modal=await api.settings_installed(page)
            button=modal.locator('[data-extension-id="'+id+'"]').get_by_role('button',name='启用 '+record['manifest']['name'],exact=True)
            await button.click()
            await modal.get_by_role('button',name='确认启用').click()
            await expect(modal.locator('[data-extension-id="'+id+'"]').get_by_text('已启用',exact=True)).to_be_visible(timeout=20000)
        modal=page.get_by_role('dialog',name='设置',exact=True)
        if await modal.is_visible():await modal.get_by_role('button',name='关闭设置').click()
        record=next(r for r in (await ipc('extension-host:list',{}))['extensions'] if r['manifest']['id']==id)
        assert record['active']
        return id+':'+next(c['id'] for c in record['manifest']['capabilities'] if c['kind']=='tool')
    async def reopen_browser():
        if await reports.count():
            await page.get_by_role('button',name='关闭扩展工具报告').click()
        await api.switch(page,'浏览')
        await expect(browser).to_be_visible()
        await browser.locator('.fl-fb-scroll').focus()
        await page.keyboard.press('Control+l')
        address=browser.get_by_label('地址栏路径')
        if not await address.is_visible():
            crumb=browser.locator('.fl-fb-crumb-box').first
            box=await crumb.bounding_box()
            await crumb.click(position={'x':box['width']-6,'y':box['height']/2})
        await address.fill(str(files));await address.press('Enter')
        await expect(browser.get_by_text('sample.png',exact=True).first).to_be_visible(timeout=20000)
    for folder in ('print-dimensions','image-metadata'):
        async def run(folder=folder):
            capability=await ensure_enabled(folder)
            await reopen_browser()
            package=EXPECTED[PACKAGE_IDS[folder]]
            names=package['batch']['names']
            for i,n in enumerate(names):
                await browser.get_by_text(n,exact=True).first.click(modifiers=['Control'] if i else [])
            await browser.get_by_text(names[-1],exact=True).first.click(button='right')
            await expect(menu).to_be_visible()
            await menu.locator('[data-extension-tool="'+capability+'"]').click()
            await expect(reports).to_have_count(1,timeout=20000)
            await expect(reports).to_have_attribute('data-extension-tool-report',capability)
            await expect(reports.get_by_text('执行完成',exact=True)).to_be_visible(timeout=40000)
            box=reports.locator('.fl-extension-report')
            actual=await box.locator('dl > div').evaluate_all("""els=>els.map(e=>[e.querySelector('dt').textContent.trim(),e.querySelector('dd').textContent.trim()])""")
            expected=package['batch']['report']['report']
            want=await page.evaluate("""fields=>fields.map(f=>[f.label,(f.value===null?'—':String(f.value))+(f.unit?' '+f.unit:'')])""",expected['fields'])
            verify_report_fields(actual,want)
            if expected.get('summary'):await expect(box.locator('p')).to_have_text(expected['summary'])
            targets=reports.locator('.fl-extension-tool-targets')
            await targets.get_by_text('查看本次操作文件',exact=True).click()
            listed=await targets.locator('code').evaluate_all("els=>els.map(el=>el.title)")
            assert {Path(p).resolve() for p in listed}=={(files/n).resolve() for n in names}
            actual_order=list(dict.fromkeys(re.fullmatch(r'\[\d+\] (.+?) · .+',field[0]).group(1) for field in actual))
            assert actual_order==[Path(p).name for p in listed],(actual_order,listed)
            await page.screenshot(path=screenshots/('retest-batch-'+folder+'.png'))
            await page.get_by_role('button',name='关闭扩展工具报告').click()
            assert all(p.exists() and (digest(p),p.stat().st_mtime_ns)==saved for p,saved in before.items())
            return {'realReportFields':actual,'operationPaths':listed,'selectionOrder':actual_order, 'allValuesAndUnitsExact':True, 'allFilesUnmodified':True}
        await api.safe_case(report,'extensions-retest-batch-'+folder,run)

