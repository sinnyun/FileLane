"""Actual Windows file/UI fixture module, invoked by the single isolated CDP runner.
No launcher, build, clipboard, external application, or physical desktop control.
All mutable source files are created in this invocation's private temp subdirectory.
"""
import asyncio
import hashlib
import io
import json
from pathlib import Path
import re
import time
import uuid

from PIL import Image
from playwright.async_api import expect

KEEP = "00-固定-合成源.txt"
COPY = "01-复制 空格 Ω.txt"
MOVE = "02-移动 Ω.txt"
COLLISION = "03-不覆盖 Ω.txt"
RENAME = "04-重命名前 Ω.txt"
RENAMED = "04-重命名后 Ω.txt"
DELETE = "05-仅删除此合成样本.txt"
PIX = "06-相同路径刷新.png"
NEW_IMAGE = "07-外部新增缩略.png"
WAIT=18000


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def card(scope, name):
    return scope.locator('.fl-fb-card[data-item-id$='+json.dumps(name,ensure_ascii=False)+']').first


def canonical(path):
    return str(Path(path).resolve()).replace(chr(92),'/').casefold()


def png(colour):
    pixels={'red':(222,30,30),'blue':(30,30,222),'green':(30,222,30)}
    out=io.BytesIO()
    Image.new('RGB',(96,64),pixels[colour]).save(out,format='PNG',compress_level=0)
    return out.getvalue()


async def navigate(page,pane,path,sentinel):
    await pane.locator('.fl-fb-scroll').focus()
    await page.keyboard.press('Control+l')
    address=pane.get_by_label('地址栏路径')
    if not await address.is_visible():
        box=pane.locator('.fl-fb-crumb-box').first
        rect=await box.bounding_box()
        assert rect
        await box.click(position={'x':rect['width']-6,'y':rect['height']/2})
    await expect(address).to_be_visible(timeout=8000)
    await address.fill(str(path));await address.press('Enter')
    await expect(pane.get_by_text(sentinel,exact=True).first).to_be_visible(timeout=WAIT)
    view=pane.locator('summary[aria-label^="视图模式"]')
    if not (await view.get_attribute('aria-label') or '').endswith('网格'):
        await view.click()
        await page.get_by_role('button',name='网格',exact=True).click(timeout=8000)
    await expect(card(pane,sentinel)).to_be_visible(timeout=WAIT)


async def colour_pixel(tile,colour,output):
    # Verify visible decoded pixels, not merely an img tag/cache filename.
    channel={'red':0,'green':1,'blue':2}[colour]
    deadline=time.monotonic()+WAIT/1000
    img=tile.locator('img').first
    fraction=0
    while time.monotonic()<deadline:
        if await img.count() and await img.is_visible():
            try:
                rect=await img.bounding_box(timeout=1500)
                if rect and rect['width']>2 and rect['height']>2:
                    shot=await img.page.screenshot(clip=rect,timeout=2000,animations='allow')
                    with Image.open(io.BytesIO(shot)) as picture:
                        data=picture.convert('RGB').resize((32,32)).getdata()
                        fraction=sum(1 for p in data if p[channel]>100 and p[channel]>max(p[(channel+1)%3],p[(channel+2)%3])+55)/1024
                    if fraction>=.35:
                        output.write_bytes(shot)
                        return round(fraction,3)
            except Exception as err:
                if not any(x in str(err).lower() for x in ('timeout','detach','not visible')):raise
        await asyncio.sleep(.22)
    raise AssertionError(f'No actual {colour} thumbnail pixels; fraction={fraction:.3f}')


async def exercise(page,root,report,api,reference_only=False):
    root=Path(root).resolve(strict=True)
    # Only the already-validated private harness may invoke this module.
    owner=next((p for p in [root,*root.parents] if p.name.startswith('filelane-architecture-acceptance-')),None)
    if owner is None: raise RuntimeError('Refusing non-private root')
    info=await api.native_ipc(page,'host:get-info')
    for key in ('configDir','cacheDir'):
        assert owner in Path(info[key]).resolve().parents, 'Non-private live profile'
    shots=root/'screenshots'; shots.mkdir(exist_ok=True)
    fixtures=root/('file-interactions-'+uuid.uuid4().hex[:8]);fixtures.mkdir()
    source=fixtures/'浏览源';source.mkdir()
    dest=source/'目标目录';dest.mkdir()
    ref=fixtures/'外联测试目录';ref.mkdir()
    for d in (source,dest,ref): (d/KEEP).write_bytes(('guard:'+d.name).encode('utf8'))
    for name in (COPY,MOVE,COLLISION,RENAME,DELETE): (source/name).write_bytes(('synthetic file '+name).encode('utf8'))
    (dest/COLLISION).write_bytes(b'collision: existing destination must remain')
    (source/PIX).write_bytes(png('red'))
    (ref/'聚焦图.png').write_bytes(png('green'))
    anchors={str(p.relative_to(fixtures)):sha(p) for p in [source/KEEP,dest/KEEP,ref/KEEP,ref/'聚焦图.png']}
    originals={name:sha(source/name) for name in [COPY,MOVE,COLLISION,RENAME,DELETE,PIX]}
    initial_dest=sha(dest/COLLISION)
    before_packages=await api.native_ipc(page,'extension-host:list',{})
    records=before_packages.get('extensions',[])
    active=[row['manifest']['id'] for row in records if row.get('enabled') and row.get('active')]
    results=[]
    case_prefix='files-retest-' if reference_only else 'files-'
    def save():
        api.dump(root/'real-file-interactions.json',{'scope':'actual Windows FileLane Tauri/WebView2 CDP; only isolated local fixtures; no OS clipboard or physical desktop',
            'activeExtensionsBefore':active,'anchors':anchors,'sourceOriginals':originals,'checks':results})
    async def run(name,fn):
        t=time.perf_counter()
        try:
            extra=await fn()
            row={'case':case_prefix+name,'status':'pass','elapsedMs':round((time.perf_counter()-t)*1000,2),**(extra or {})}
            print('PASS',row['case'],flush=True)
        except Exception as exc:
            message=str(exc).replace(str(owner),'<PRIVATE_ROOT>')
            row={'case':case_prefix+name,'status':'fail','reason':message[:900]}
            print('FAIL',row['case'],message[:240],flush=True)
            try: await page.screenshot(path=shots/('files-fail-'+name+'.png'),timeout=3000)
            except Exception: pass
            try:await page.keyboard.press('Escape')
            except Exception:pass
        report['checks'].append(row);results.append(row);save()
        return row['status']=='pass'
    def unchanged(path,digest):
        assert path.is_file() and sha(path)==digest, 'source or target hash changed: '+path.name
    async def switch_browser():
        await api.switch(page,'浏览')
        scope=page.locator('[data-workspace=browse]:visible')
        browser=scope.get_by_test_id('browser-workspace')
        await expect(browser).to_be_visible(timeout=WAIT)
        return browser
    async def migrations_active():
        expected={'io.filelane.extensions.print-dimensions','io.filelane.extensions.image-metadata'}
        assert expected.issubset(active),'Two migrated report extensions are not both active; basic file cases will still run'
        return {'activeMigratedReportIds':sorted(expected)}
    if not reference_only: await run('migrated-reports-active-before',migrations_active)

    browser=await switch_browser()
    async def init():
        button=browser.get_by_role('button',name='双栏',exact=True)
        if await browser.locator('.fl-bw-pane').count()!=2:await button.click()
        await expect(browser.locator('.fl-bw-pane')).to_have_count(2)
        await navigate(page,browser.locator('.fl-bw-pane').nth(0),source,KEEP)
        await navigate(page,browser.locator('.fl-bw-pane').nth(1),dest,KEEP)
        return {'activeExtensions':active,'fixtureMode':'private dual pane'}
    if not reference_only and not await run('dual-pane-private-paths',init):return
    left,right=[browser.locator('.fl-bw-pane').nth(i) for i in range(2)]

    async def select():
        await card(left,COPY).click();await card(left,MOVE).click(modifiers=['Control'])
        await expect(left.locator('.fl-fb-card.is-selected')).to_have_count(2)
        await expect(card(left,COPY)).to_have_attribute('aria-pressed','true')
        await card(left,COPY).click(modifiers=['Control'])
        await expect(left.locator('.fl-fb-card.is-selected')).to_have_count(1)
        await expect(card(left,MOVE)).to_have_attribute('aria-pressed','true')
        assert not await right.locator('.fl-fb-card.is-selected').count()
        return {'selection':2,'toggleTo':1,'oppositeSelection':0}

    async def create(is_dir):
        label='新建文件夹' if is_dir else '新建文件'
        name='新建 合成 Ω' if is_dir else '新建 合成 Ω.txt'
        await card(left,KEEP).click();await browser.get_by_role('button',name=label,exact=True).click()
        dialog=page.get_by_role('dialog',name=label)
        await dialog.get_by_role('textbox',name='名称').fill(name)
        await dialog.get_by_role('button',name='创建',exact=True).click()
        await expect(card(left,name)).to_be_visible(timeout=WAIT)
        if is_dir:assert (source/name).is_dir() and not list((source/name).iterdir())
        else:assert (source/name).read_bytes()==b''
        assert not (dest/name).exists()
        return {'kind':'empty-directory' if is_dir else 'empty-file','correctPane':True}

    async def rename():
        await card(left,RENAME).click();await page.keyboard.press('F2')
        field=left.locator('input.fl-fb-rename-input')
        await expect(field).to_be_visible();await field.fill(RENAMED);await field.press('Enter')
        await expect(card(left,RENAMED)).to_be_visible(timeout=WAIT)
        assert not (source/RENAME).exists()
        unchanged(source/RENAMED,originals[RENAME])
        return {'sha256Before':originals[RENAME],'sha256After':sha(source/RENAMED)}

    async def opposite(name,move=False,conflict=False):
        await card(left,name).click();await card(left,name).click(button='right')
        if move:
            action=page.get_by_role('button',name='移动到对侧栏',exact=True)
            if not await action.count():action=page.get_by_role('menuitem',name='移动到对侧栏',exact=True)
        else:action=page.get_by_role('menuitem',name='复制到对侧栏',exact=True)
        await action.click(timeout=8000)
        if conflict:
            skip=page.get_by_role('button',name='跳过',exact=True)
            await skip.click(timeout=10000);await expect(skip).to_have_count(0)
            unchanged(source/name,originals[name]);unchanged(dest/name,initial_dest)
            return {'sourceSha256':originals[name],'destSha256':initial_dest,'decision':'skip'}
        await expect(card(right,name)).to_be_visible(timeout=WAIT)
        unchanged(dest/name,originals[name])
        if move:
            await expect(card(left,name)).to_have_count(0,timeout=WAIT)
            assert not (source/name).exists()
        else: unchanged(source/name,originals[name])
        await page.screenshot(path=shots/('files-move.png' if move else 'files-copy.png'))
        return {'sourceSha256':originals[name],'destSha256':sha(dest/name),'sourceRemains':not move}

    async def permanent_delete():
        path=source/DELETE
        assert path.parent==source and path.is_file();unchanged(path,originals[DELETE])
        await card(left,DELETE).click()
        # Assert that the only selected item is the unique disposable source.
        await expect(left.locator('.fl-fb-card.is-selected')).to_have_count(1)
        await expect(card(left,DELETE)).to_have_attribute('aria-pressed','true')
        confirmed=asyncio.get_running_loop().create_future()
        async def handler(dialog):
            text=dialog.message
            if dialog.type=='confirm' and '永久删除选中的 1 项' in text:
                await dialog.accept();confirmed.set_result(text)
            else:
                await dialog.dismiss();confirmed.set_exception(AssertionError('Unexpected delete confirmation'))
        page.on('dialog',handler)
        try:
            await page.keyboard.press('Shift+Delete')
            await asyncio.wait_for(confirmed,timeout=8)
        finally: page.remove_listener('dialog',handler)
        await expect(card(left,DELETE)).to_have_count(0,timeout=WAIT)
        assert not path.exists()
        for key,digest in anchors.items(): unchanged(fixtures/key,digest)
        return {'deletedFixtureSha256':originals[DELETE],'confirmedOneItem':True,'survivorHashesIntact':True}

    async def live_thumbnail():
        await card(left,KEEP).click()
        selected=card(left,KEEP)
        await expect(selected).to_have_attribute('aria-pressed','true')
        tile=card(left,PIX)
        start=time.perf_counter()
        red=await colour_pixel(tile,'red',shots/'files-thumbnail-original.png')
        initial=round((time.perf_counter()-start)*1000,2)
        path=source/PIX;before_size=path.stat().st_size
        start=time.perf_counter();path.write_bytes(png('blue'))
        assert path.stat().st_size==before_size
        blue=await colour_pixel(tile,'blue',shots/'files-thumbnail-overwrite.png')
        overwritten=round((time.perf_counter()-start)*1000,2)
        await expect(selected).to_have_attribute('aria-pressed','true')
        start=time.perf_counter();new=source/NEW_IMAGE;new.write_bytes(png('green'))
        await expect(card(left,NEW_IMAGE)).to_be_visible(timeout=WAIT)
        green=await colour_pixel(card(left,NEW_IMAGE),'green',shots/'files-thumbnail-external-create.png')
        created=round((time.perf_counter()-start)*1000,2)
        await expect(selected).to_have_attribute('aria-pressed','true')
        unchanged(source/KEEP,anchors[str((source/KEEP).relative_to(fixtures))])
        return {'initialMs':initial,'inplaceSameSizeMs':overwritten,'newFileMs':created,'pixelFractions':[red,blue,green],
                'sameLength':True,'noRefreshButton':True,'selectionPreserved':True,'replacementSha256':sha(path),'newSha256':sha(new)}

    if not reference_only:
        await run('ctrl-selection',select)
        await run('create-file',lambda:create(False));await run('create-folder',lambda:create(True))
        await run('unicode-f2-rename',rename)
        await run('actual-copy-opposite',lambda:opposite(COPY))
        await run('actual-move-opposite',lambda:opposite(MOVE,True))
        await run('copy-conflict-skip',lambda:opposite(COLLISION,False,True))
        await run('permanent-delete-single-synthetic',permanent_delete)
        await run('actual-thumbnail-watch',live_thumbnail)

    async def canvas_reference_focus():
        # Use only the existing private baseline project, never choose an arbitrary project.
        saved=await page.evaluate("JSON.parse(localStorage.getItem('filelane:projects:v1')||'[]')")
        project=next((p for p in saved if p.get('id')=='architecture-acceptance-project'),None)
        assert project is not None,'Baseline private project unavailable'
        for key in ('rootPath','workspaceFilePath'):
            assert owner in Path(project[key]).resolve().parents,'Project not isolated'
        # Close only our previous transfer-result presentation (not its retry).
        transfer=page.locator('[aria-label="文件传输"]:visible')
        if await transfer.count():
            close=transfer.get_by_role('button',name='关闭',exact=True)
            if await close.count():await close.click()
        await api.switch(page,'项目')
        home=page.locator('.fl-project-home:visible')
        if not await home.count():
            h=page.locator('.fl-ws-tab-home:visible').first
            await expect(h).to_be_visible(timeout=WAIT);await h.click()
        # Project home mounts asynchronously after switching tabs. Never
        # silently skip the intended click based on an immediate is_visible().
        await expect(home).to_be_visible(timeout=WAIT)
        item=home.get_by_text(project['name'],exact=True).first
        await expect(item).to_be_visible(timeout=WAIT);await item.click()
        await expect(page.locator('[data-workspace=project]:visible').get_by_test_id('rf-workspace')).to_be_visible(timeout=WAIT)
        status=page.get_by_test_id('project-status-bar').locator('.fl-addr-path-display')
        await expect(status).to_have_attribute('title',project['rootPath'],timeout=WAIT)
        browser=await switch_browser()
        if await browser.locator('.fl-bw-pane').count()!=1:await browser.get_by_role('button',name='单栏',exact=True).click()
        pane=browser.locator('.fl-bw-pane').first
        await navigate(page,pane,ref,KEEP)
        await pane.locator('.fl-fb-scroll').focus();await page.keyboard.press('Escape')
        # Project operations owns this item in a real CommandMenu. Open
        # the visible disclosure; never force a hidden child.
        menu=browser.locator('summary').filter(has_text='项目操作')
        await expect(menu).to_be_visible(timeout=WAIT)
        await menu.click()
        add=browser.get_by_test_id('browser-add-folder-reference')
        await expect(add).to_be_visible(timeout=12000)
        await expect(add).to_be_enabled(timeout=12000);await add.click()
        result=browser.locator('.fl-bw-reference-status')
        await expect(result).to_contain_text('已添加到项目',timeout=WAIT)
        await expect(result).to_contain_text(project['name'])
        await page.screenshot(path=shots/'files-reference-browser-result.png')
        await api.switch(page,'项目')
        canvas=page.locator('[data-workspace=project]:visible').get_by_test_id('rf-workspace')
        await expect(canvas).to_be_visible(timeout=WAIT)
        # Assert persisted source path, not just a matching visual label.
        ws=Path(project['workspaceFilePath'])
        savebutton=page.get_by_test_id('project-status-bar').get_by_role('button',name='保存',exact=True)
        if await savebutton.is_visible():await savebutton.click()
        deadline=time.monotonic()+WAIT/1000;node_record=None
        while time.monotonic()<deadline:
            for docpath in (Path(str(ws)+'.v2'),ws):
                if not docpath.is_file():continue
                try:doc=json.loads(docpath.read_text(encoding='utf8'))
                except (OSError,ValueError):continue
                node_record=next((row for row in doc.get('items',[]) if row.get('sourcePath') and canonical(row['sourcePath'])==canonical(ref)),None)
                if node_record:break
            if node_record:break
            await asyncio.sleep(.2)
        assert node_record and node_record['kind']=='folder','Folder reference not persisted'
        assert node_record.get('metadata',{}).get('isRef') is True
        target=canvas.locator('.react-flow__node[data-id='+json.dumps(node_record['id'])+']')
        fit=canvas.locator('.react-flow__controls-fitview')
        if await fit.is_visible():await fit.click()
        await expect(target).to_be_visible(timeout=WAIT)
        await page.screenshot(path=shots/'files-canvas-reference.png')
        await target.locator('.fl-rf-folder-header .fl-rf-folder-title').first.click()
        focus=canvas.get_by_test_id('focus-folder-toolbar')
        await expect(focus).to_be_enabled(timeout=WAIT);await focus.click()
        overlay=page.get_by_test_id('focused-folder-browser')
        await expect(overlay).to_be_visible(timeout=WAIT)
        p=overlay.locator('.fl-bw-pane').first
        await expect(p.get_by_text('聚焦图.png',exact=True).first).to_be_visible(timeout=WAIT)
        view=p.locator('summary[aria-label^="视图模式"]')
        if not (await view.get_attribute('aria-label') or '').endswith('网格'):
            await view.click()
            await overlay.get_by_role('button',name='网格',exact=True).click()
        await colour_pixel(card(p,'聚焦图.png'),'green',shots/'files-focus-thumbnail.png')
        await page.screenshot(path=shots/'files-focus-browser.png')
        await page.get_by_role('button',name='关闭聚焦文件浏览器').click()
        await expect(overlay).to_have_count(0)
        for key,digest in anchors.items():unchanged(fixtures/key,digest)
        assert not (ref/'.filelane').exists()
        # Leave baseline project home, ready for the next business-module case.
        close=page.get_by_role('button',name='关闭 '+project['name'],exact=True)
        if await close.is_visible(): await close.click()
        return {'persistentNode':node_record['id'],'externalReference':True,'focusActualImage':True,'sourceSha256':sha(ref/'聚焦图.png')}
    await run('canvas-reference-and-focus',canvas_reference_focus)

    async def verify_after():
        for key,digest in anchors.items():unchanged(fixtures/key,digest)
        rows=(await api.native_ipc(page,'extension-host:list',{}))['extensions']
        current=[row['manifest']['id'] for row in rows if row.get('enabled') and row.get('active')]
        assert sorted(current)==sorted(active),'Package activity changed during ordinary file operations'
        return {'activeExtensionsUnchanged':True,'activeExtensions':current,'anchorsVerified':len(anchors)}
    await run('file-originals-and-package-status',verify_after)


async def rerun_reference(page,root,report,api):
    """Re-open the actual external node persisted by the preceding private run.
    No additional folder insertion; verify the previously saved source identity.
    """
    root=Path(root).resolve(strict=True)
    owner=next((p for p in [root,*root.parents] if p.name.startswith('filelane-architecture-acceptance-')),None)
    if owner is None:raise RuntimeError('Refusing non-private root')
    info=await api.native_ipc(page,'host:get-info')
    assert all(owner in Path(info[key]).resolve().parents for key in ('configDir','cacheDir'))
    shots=root/'screenshots';shots.mkdir(exist_ok=True)
    start=time.perf_counter()
    name='files-retest-canvas-reference-and-focus'
    row={'case':name,'status':'fail'}
    try:
        projects=await page.evaluate("JSON.parse(localStorage.getItem('filelane:projects:v1')||'[]')")
        project=next(p for p in projects if p.get('id')=='architecture-acceptance-project')
        assert all(owner in Path(project[key]).resolve().parents for key in ('rootPath','workspaceFilePath'))
        ws=Path(project['workspaceFilePath'])
        candidates=[]
        for docpath in (Path(str(ws)+'.v2'),ws):
            if not docpath.is_file():continue
            doc=json.loads(docpath.read_text(encoding='utf8'))
            for item in doc.get('items',[]):
                if item.get('kind')!='folder' or not item.get('metadata',{}).get('isRef'):continue
                disk=Path(item.get('sourcePath','')).resolve()
                if owner not in disk.parents or disk.name!='外联测试目录' or not disk.parent.name.startswith('file-interactions-'):continue
                if (disk/KEEP).is_file() and (disk/'聚焦图.png').is_file():
                    candidates.append((disk.parent.stat().st_mtime_ns,disk,item))
        assert candidates,'No previously persisted synthetic external reference'
        _,ref,node=max(candidates,key=lambda x:x[0])
        original={filename:sha(ref/filename) for filename in (KEEP,'聚焦图.png')}
        assert (ref/'聚焦图.png').read_bytes()==png('green')
        assert (ref/KEEP).read_bytes()==('guard:'+ref.name).encode('utf8')
        await api.switch(page,'项目')
        home=page.locator('.fl-project-home:visible')
        if not await home.count():await page.locator('.fl-ws-tab-home:visible').first.click()
        await expect(home).to_be_visible(timeout=WAIT)
        tile=home.get_by_text(project['name'],exact=True).first
        await expect(tile).to_be_visible(timeout=WAIT);await tile.click()
        canvas=page.locator('[data-workspace=project]:visible').get_by_test_id('rf-workspace')
        await expect(canvas).to_be_visible(timeout=WAIT)
        await expect(page.get_by_test_id('project-status-bar').locator('.fl-addr-path-display')).to_have_attribute('title',project['rootPath'])
        fit=canvas.locator('.react-flow__controls-fitview')
        if await fit.is_visible():await fit.click()
        target=canvas.locator('.react-flow__node[data-id='+json.dumps(node['id'])+']')
        await expect(target).to_be_visible(timeout=WAIT)
        await target.locator('.fl-rf-folder-header .fl-rf-folder-title').first.click()
        focus=canvas.get_by_test_id('focus-folder-toolbar')
        await expect(focus).to_be_visible(timeout=WAIT);await expect(focus).to_be_enabled()
        hit=await focus.evaluate("""e=>{
            const r=e.getBoundingClientRect(),t=e.closest('.fl-rf-node-toolbar').getBoundingClientRect(),c=e.closest('.react-flow').getBoundingClientRect();
            const points=[.2,.5,.8].flatMap(x=>[.2,.5,.8].map(y=>e.contains(document.elementFromPoint(r.x+r.width*x,r.y+r.height*y))));
            return {button:[r.x,r.y,r.width,r.height],toolbar:[t.left,t.top,t.right,t.bottom],
                canvas:[c.left,c.top,c.right,c.bottom],allPointerHits:points.every(Boolean)};
        }""")
        assert hit['allPointerHits'],hit
        left,top,right,bottom=hit['toolbar'];cl,ct,cr,cb=hit['canvas']
        assert left>=cl-1 and top>=ct-1 and right<=cr+1 and bottom<=cb+1,hit
        await page.screenshot(path=shots/'files-focus-toolbar-clamped.png')
        await focus.click()
        overlay=page.get_by_test_id('focused-folder-browser')
        await expect(overlay).to_be_visible(timeout=WAIT)
        pane=overlay.locator('.fl-bw-pane').first
        await expect(pane.get_by_text('聚焦图.png',exact=True).first).to_be_visible(timeout=WAIT)
        view=pane.locator('summary[aria-label^="视图模式"]')
        if not (await view.get_attribute('aria-label') or '').endswith('网格'):
            await view.click();await overlay.get_by_role('button',name='网格',exact=True).click()
        pixels=await colour_pixel(card(pane,'聚焦图.png'),'green',shots/'files-focus-thumbnail.png')
        await page.screenshot(path=shots/'files-focus-browser.png')
        await page.get_by_role('button',name='关闭聚焦文件浏览器').click()
        await expect(overlay).to_have_count(0)
        assert not (ref/'.filelane').exists()
        for filename,digest in original.items():assert sha(ref/filename)==digest
        source_after={filename:sha(ref/filename) for filename in original}
        row.update(status='pass',elapsedMs=round((time.perf_counter()-start)*1000,2),
            persistentNode=node['id'],sourcePathUnderPrivateOwner=True,externalReference=True,
            focusToolbarBounds=hit,focusActualImage=True,greenPixelFraction=pixels,sourceSha256Before=original,sourceSha256After=source_after,
            verifiedPreviousBrowseAddAndDiskDocument=True)
    except Exception as exc:
        row['reason']=str(exc).replace(str(owner),'<PRIVATE_ROOT>')[:900]
        try:await page.screenshot(path=shots/'files-fail-final-focus.png')
        except Exception:pass
    report['checks'].append(row)
    api.dump(root/'real-file-focus-retest.json',row)
    print(row['status'].upper(),name,row.get('reason',''),flush=True)
