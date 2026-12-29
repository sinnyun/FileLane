"""Windows acceptance of the shared settings/folder floating panel.

Uses only the existing independent Tauri dev identity, Vite/CDP ports and a
synthetic external folder fixture. It skips rather than touching a running
normal FileLane/Cargo process or another visible QuickLook window.
"""
import asyncio
import ctypes
from ctypes import wintypes
import importlib.util
import json
import re
from pathlib import Path
import shutil
import sys
import tempfile
import time

import psutil
from playwright.async_api import expect
from filelane_system_quicklook_acceptance import builtin_target, preview_action, quicklook_windows

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, HERE / path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


focus = load('floating_test_focus', 'test-folder-focus-browser-isolated.py')
launch = load('floating_test_launcher', 'test-folder-focus-isolated.py')
IDS = ('settings', 'focused-folder-browser')
DRAG = '[data-floating-panel-drag]'
PREF = 'filelane.floatingPanel.{}.v1'
EPS = 2.1  # WebView2 physical pixel quantization at per-monitor DPI 150%.


async def panel_rect(panel):
    r = await panel.bounding_box()
    assert r is not None, 'floating panel not visible'
    return dict(l=r['x'], t=r['y'], w=r['width'], h=r['height'])


def end(r, axis):
    return r['l'] + r['w'] if axis == 'x' else r['t'] + r['h']


def nearby(a, b, label):
    assert abs(a-b) <= EPS, (label, a, b)


def same_rect(a, b, label):
    for k in a:
        nearby(a[k], b[k], f'{label}:{k}')


async def bounds(page, panel_id):
    if panel_id == 'settings':
        s = await page.evaluate('()=>({w:document.documentElement.clientWidth,h:document.documentElement.clientHeight})')
        return dict(l=0, t=0, **s)
    return await panel_rect(page.locator(f'[data-floating-panel-layer="{panel_id}"]'))


def within(r, b, label):
    assert r['l'] >= b['l']-EPS and r['t'] >= b['t']-EPS, (label, r, b)
    assert end(r, 'x') <= end(b, 'x')+EPS and end(r, 'y') <= end(b, 'y')+EPS, (label, r, b)


async def stored(page, panel_id):
    return await page.evaluate('k=>localStorage.getItem(k)', PREF.format(panel_id))


async def settle(page):
    await page.wait_for_timeout(140)


async def pointer_hit(page, loc, can_drag=False):
    r = await loc.bounding_box()
    assert r is not None, f'missing pointer target {loc}'
    order = [(x,y) for y in (.5,.3,.7) for x in (.5,.22,.78,.12,.89,.04,.96)]
    for fx,fy in order:
        point = (r['x']+r['width']*fx, r['y']+r['height']*fy)
        valid = await loc.evaluate('''(target,[x,y,drag])=>{
          const e=document.elementFromPoint(x,y);
          return !!e && target.contains(e) && (!drag || !e.closest('input,button,textarea,select,a,[contenteditable],[data-floating-panel-resize]'));
        }''', [*point,can_drag])
        if valid:
            return point
    raise AssertionError(f'No physically hit-testable point: {loc}')


async def gesture(page, loc, dx, dy, *, title=False, cancel=False):
    x,y = await pointer_hit(page,loc,title)
    await page.mouse.move(x,y)
    await page.mouse.down()
    try:
        await page.mouse.move(x+dx,y+dy,steps=12)
        if cancel:
            active=page.locator('[data-floating-panel-dragging="true"]')
            await expect(active).to_have_count(1)
            panel_id=await active.get_attribute('data-floating-panel-id')
            panel=page.locator(f'[data-floating-panel-id="{panel_id}"]')
            print('CANCEL while real pointer down',panel_id, 'active focus',await page.evaluate('document.activeElement?.getAttribute("data-floating-panel-id")'),flush=True)
            await page.keyboard.press('Escape')
            await page.wait_for_timeout(90)
            print('CANCEL immediately after Escape, before mouseup',panel_id,'visible',await panel.is_visible(),'dragging',await active.count(),flush=True)
            assert await panel.is_visible(), 'Escape closed active floating panel before pointerup'
    finally:
        await page.mouse.up()
    await settle(page)


async def resize(page, panel, direction, dx, dy):
    await gesture(page,panel.locator(f'[data-floating-panel-resize="{direction}"]'),dx,dy)


async def eight_directions(page, panel, panel_id):
    """Use genuine pointer hits on each independently, preserving opposite edges."""
    for direction in ('n','ne','e','se','s','sw','w','nw'):
        handle = panel.locator(f'[data-floating-panel-resize="{direction}"]')
        await expect(handle).to_have_count(1)
        before,b = await panel_rect(panel),await bounds(page,panel_id)
        # Alternate shrinking/expanding, choose a 24px direction where enough
        # free room exists. Retry the inverse only if a minimum clamps that axis.
        horizontal = 'e' if 'e' in direction else 'w' if 'w' in direction else ''
        vertical = 'n' if 'n' in direction else 's' if 's' in direction else ''
        room_x = (end(b,'x')-end(before,'x')) if horizontal == 'e' else before['l']-b['l']
        room_y = (end(b,'y')-end(before,'y')) if vertical == 's' else before['t']-b['t']
        dx = (24 if horizontal=='e' else -24) * (1 if room_x>=36 else -1) if horizontal else 0
        dy = (24 if vertical=='s' else -24) * (1 if room_y>=36 else -1) if vertical else 0
        await resize(page,panel,direction,dx,dy)
        after = await panel_rect(panel)
        cx,cy = abs(after['w']-before['w']),abs(after['h']-before['h'])
        if (horizontal and cx<=EPS) or (vertical and cy<=EPS):
            # Revert any successful axis before retrying both directions.
            if cx>EPS or cy>EPS:
                await resize(page,panel,direction,-dx if cx>EPS else 0,-dy if cy>EPS else 0)
            before=await panel_rect(panel)
            await resize(page,panel,direction,-dx,-dy)
            after=await panel_rect(panel)
            cx,cy=abs(after['w']-before['w']),abs(after['h']-before['h'])
        if horizontal:
            assert cx>EPS,(panel_id,direction,'width did not change',before,after)
            if horizontal=='e': nearby(after['l'],before['l'],direction+' west anchor')
            else: nearby(end(after,'x'),end(before,'x'),direction+' east anchor')
        else:
            nearby(after['w'],before['w'],direction+' width')
            nearby(after['l'],before['l'],direction+' left')
        if vertical:
            assert cy>EPS,(panel_id,direction,'height did not change',before,after)
            if vertical=='s': nearby(after['t'],before['t'],direction+' north anchor')
            else: nearby(end(after,'y'),end(before,'y'),direction+' south anchor')
        else:
            nearby(after['h'],before['h'],direction+' height')
            nearby(after['t'],before['t'],direction+' top')
        within(after,b,panel_id+' '+direction)
        print('PHYSICAL resize',panel_id,direction,'from',before,'to',after,flush=True)
        # Restore the original before testing the next independent handle.
        mx = (end(before,'x')-end(after,'x')) if horizontal=='e' else before['l']-after['l'] if horizontal else 0
        my = (end(before,'y')-end(after,'y')) if vertical=='s' else before['t']-after['t'] if vertical else 0
        await resize(page,panel,direction,mx,my)
        same_rect(await panel_rect(panel),before,panel_id+' restored '+direction)


async def move_and_clamp(page,panel,panel_id):
    b=await bounds(page,panel_id)
    initial=await panel_rect(panel)
    within(initial,b,panel_id+' default')
    # Create breathing room in the viewport before testing translation.
    await resize(page,panel,'se',-120,-110)
    compact=await panel_rect(panel)
    assert compact['w']<initial['w']-EPS or compact['h']<initial['h']-EPS,(panel_id,'cannot compact panel',initial,compact)
    dx=48 if end(b,'x')-end(compact,'x')>64 else -48
    dy=37 if end(b,'y')-end(compact,'y')>52 else -37
    await gesture(page,panel.locator(DRAG),dx,dy,title=True)
    moved=await panel_rect(panel)
    nearby(moved['w'],compact['w'],'drag width')
    nearby(moved['h'],compact['h'],'drag height')
    assert abs(moved['l']-compact['l'])>EPS or abs(moved['t']-compact['t'])>EPS,(panel_id,'title drag stayed fixed',compact,moved)
    print('PHYSICAL title drag',panel_id,compact,moved,flush=True)
    await eight_directions(page,panel,panel_id)

    # Escape restores a preview drag, does not close and does not persist it.
    saved=await stored(page,panel_id)
    baseline=await panel_rect(panel)
    await gesture(page,panel.locator(DRAG),-36 if baseline['l']-b['l']>50 else 36,
                  -31 if baseline['t']-b['t']>45 else 31,title=True,cancel=True)
    await expect(panel).to_be_visible()
    same_rect(await panel_rect(panel),baseline,panel_id+' cancelled move')
    assert await stored(page,panel_id)==saved,(panel_id,'cancel persisted')
    await gesture(page,panel.locator('[data-floating-panel-resize="se"]'),28,24,cancel=True)
    await expect(panel).to_be_visible()
    same_rect(await panel_rect(panel),baseline,panel_id+' cancelled resize')
    assert await stored(page,panel_id)==saved,(panel_id,'cancel resize persisted')

    # Move all the way past left/up, then right/down. The physical cursor never
    # leaves the webview; the clicked title point itself is inside the panel.
    x,y=await pointer_hit(page,panel.locator(DRAG),True)
    await gesture(page,panel.locator(DRAG),b['l']+2-x,b['t']+2-y,title=True)
    upper=await panel_rect(panel)
    within(upper,b,panel_id+' left/top clamp')
    assert upper['l']<=b['l']+38 and upper['t']<=b['t']+38,(panel_id,'failed upper clamp',upper,b)
    x,y=await pointer_hit(page,panel.locator(DRAG),True)
    await gesture(page,panel.locator(DRAG),end(b,'x')-2-x,end(b,'y')-2-y,title=True)
    lower=await panel_rect(panel)
    within(lower,b,panel_id+' right/bottom clamp')
    assert end(b,'x')-end(lower,'x')<=38 and end(b,'y')-end(lower,'y')<=38,(panel_id,'failed lower clamp',lower,b)
    # Return to the center and attempt much smaller than minimum.
    await gesture(page,panel.locator(DRAG), (b['l']+(b['w']-lower['w'])/2)-lower['l'],
                  (b['t']+(b['h']-lower['h'])/2)-lower['t'],title=True)
    center=await panel_rect(panel)
    await resize(page,panel,'se',-center['w']*.84,-center['h']*.84)
    minimum=await panel_rect(panel)
    assert 160<minimum['w']<=center['w']+EPS and 120<minimum['h']<=center['h']+EPS,(panel_id,'unusable minimum',minimum,center)
    within(minimum,b,panel_id+' minimum')
    # Drag more toward the same minimum; a minimum must stop further shrink.
    await resize(page,panel,'se',-min(90,minimum['w']*.30),-min(70,minimum['h']*.30))
    same_rect(await panel_rect(panel),minimum,panel_id+' repeated minimum clamp')
    # Restore enough size for real embedded actions, not necessarily defaults.
    await resize(page,panel,'se',center['w']-minimum['w'],center['h']-minimum['h'])
    after=await panel_rect(panel)
    within(after,b,panel_id+' restored size')
    assert await stored(page,panel_id),f'{panel_id} geometry not saved'
    print('PHYSICAL',panel_id,'Escape cancel/no persistence; bounds',b,'minimum',minimum,'custom',after,flush=True)
    return after


async def open_settings(page):
    await page.get_by_role('button',name='设置',exact=True).click(timeout=15000)
    panel=page.locator('[data-floating-panel-id="settings"]')
    await expect(panel).to_be_visible(timeout=15000)
    assert await panel.get_attribute('aria-label')=='设置'
    return panel


async def open_focus(page):
    folder=page.locator('.react-flow__node[data-id="external-focus"]')
    await folder.locator('[data-workbench-actions="external-focus"]').click(timeout=10000)
    await page.locator('[data-workbench-menu="external-focus"]').get_by_role('button',name='聚焦',exact=True).click()
    panel=page.get_by_test_id('focused-folder-overlay')
    await expect(panel).to_be_visible(timeout=20000)
    assert await panel.get_attribute('data-floating-panel-id')=='focused-folder-browser'
    await expect(focus.mq.full_marker(panel,'聚焦-02.txt')).to_be_visible(timeout=15000)
    return panel


async def close_settings(panel):
    await panel.get_by_role('button',name='关闭设置').click()
    await expect(panel).to_have_count(0)


async def close_focus(panel):
    await panel.get_by_role('button',name='关闭聚焦文件浏览器').click()
    await expect(panel).to_have_count(0)


def private_window():
    """Resolve only the test title supplied in the isolated Tauri configuration."""
    user32=ctypes.windll.user32
    found=[]
    func=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
    user32.GetWindowThreadProcessId.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowTextLengthW.argtypes=[wintypes.HWND]
    user32.GetWindowTextW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
    user32.GetWindowRect.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.RECT)]
    user32.EnumWindows.argtypes=[func,wintypes.LPARAM]
    @func
    def visit(hwnd,_):
        n=user32.GetWindowTextLengthW(hwnd)
        buf=ctypes.create_unicode_buffer(n+1)
        user32.GetWindowTextW(hwnd,buf,n+1)
        if buf.value!='FileLane focus acceptance':return True
        pid=wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd,ctypes.byref(pid))
        try:
            proc=psutil.Process(pid.value)
            exe=Path(proc.exe()).resolve()
            if exe!=(HERE.parent/'src-tauri'/'target'/'debug'/'filelane.exe').resolve():return True
            r=wintypes.RECT()
            if user32.GetWindowRect(hwnd,ctypes.byref(r)):
                found.append((int(hwnd),int(pid.value),proc.create_time(),r.right-r.left,r.bottom-r.top))
        except (psutil.NoSuchProcess,psutil.AccessDenied):pass
        return True
    user32.EnumWindows(visit,0)
    return found[0] if len(found)==1 else None


async def actual_viewport_change(page,panel,panel_id):
    private=private_window()
    if private is None:
        print('NATIVE viewport resize skipped: unique private HWND not verifiable',flush=True)
        return
    hwnd,pid,created,w,h=private
    old_bounds=await bounds(page,panel_id)
    old_rect=await panel_rect(panel)
    # Put the customized window by the lower/right side before reducing its
    # host, so this verifies bounds recomputation rather than centering alone.
    await gesture(page,panel.locator(DRAG),min(175,end(old_bounds,'x')-end(old_rect,'x')+30),
                  min(160,end(old_bounds,'y')-end(old_rect,'y')+30),title=True)
    before=await panel_rect(panel)
    user32=ctypes.windll.user32
    user32.SetWindowPos.argtypes=[wintypes.HWND,wintypes.HWND,ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_int,wintypes.UINT]
    def set_size(width,height):
        now=private_window()
        if now is None or now[:3] != (hwnd,pid,created):raise RuntimeError('Private HWND identity changed; no resize attempted')
        assert user32.SetWindowPos(hwnd,None,0,0,width,height,0x0002|0x0004|0x0010)
    try:
        set_size(max(760,w-300),max(560,h-220))
        await page.wait_for_timeout(650)
        reduced=await bounds(page,panel_id)
        if reduced['w']>=old_bounds['w']-EPS and reduced['h']>=old_bounds['h']-EPS:
            print('NATIVE viewport resize constrained by host minimum; gesture clamp already passed',flush=True)
        else:
            now=await panel_rect(panel)
            within(now,reduced,panel_id+' real native viewport shrink')
            print('NATIVE actual temporary host resize',panel_id,'bounds',old_bounds,reduced,'panel',before,now,flush=True)
    finally:
        set_size(w,h)
        await page.wait_for_timeout(600)
    within(await panel_rect(panel),await bounds(page,panel_id),panel_id+' native viewport restored')
    same_rect(await panel_rect(panel),before,panel_id+' preferred geometry restored on original host size')


async def exercise(page,out,record):
    await focus.open_project(page,record,True)
    cam=await focus.stable_camera(page)
    await page.wait_for_timeout(700)
    before=focus.doc(record)
    assert not await stored(page,'settings') and not await stored(page,'focused-folder-browser'),'private profile not empty'
    settings=await open_settings(page)
    await settings.get_by_role('button',name='程序',exact=True).click()
    await expect(settings.get_by_text(re.compile(r'^当前进程：(普通权限|管理员权限)$'))).to_be_visible(timeout=15000)
    await move_and_clamp(page,settings,'settings')
    search=settings.get_by_role('searchbox',name='搜索设置')
    stable=await panel_rect(settings)
    await search.fill('管理员')
    await expect(settings.get_by_role('checkbox',name='以管理员身份运行程序')).to_be_visible()
    # Header input selection must not start a panel drag.
    await gesture(page,search,-24,0)
    same_rect(await panel_rect(settings),stable,'settings search is not title drag')
    await search.fill('')
    await settings.get_by_role('button',name='程序',exact=True).click()
    await actual_viewport_change(page,settings,'settings')
    settings_saved=await stored(page,'settings')
    settings_rect=await panel_rect(settings)
    await settings.screenshot(path=out/'floating-01-settings-custom.png')
    await close_settings(settings)
    reopened=await open_settings(page)
    same_rect(await panel_rect(reopened),settings_rect,'settings close/reopen')
    assert await stored(page,'settings')==settings_saved
    await close_settings(reopened)
    # Screen resize may independently cause a normal canvas relayout; compare
    # interaction stability only after the host has returned to original size.
    cam=await focus.stable_camera(page)
    before=focus.doc(record)

    folder=await open_focus(page)
    assert await stored(page,'focused-folder-browser') is None
    initial=await panel_rect(folder)
    assert Path(await folder.get_attribute('data-folder-path')).resolve()==record['linked'].resolve()
    await move_and_clamp(page,folder,'focused-folder-browser')
    assert await stored(page,'settings')==settings_saved,'focus geometry overwrote settings'
    pane=folder.locator('.fl-bw-pane').first
    await pane.get_by_role('button',name='详情',exact=True).click()
    await expect(pane.locator('.fl-fb-row[data-marquee-key$="聚焦-02.txt"]')).to_be_visible(timeout=15000)
    await pane.get_by_role('button',name='网格',exact=True).click()
    await expect(pane.locator('.fl-fb-card[data-marquee-key$="聚焦-02.txt"]')).to_be_visible(timeout=15000)
    # Verify the original live-folder navigation and marquee after resize.
    view=pane.locator('.fl-fb-scroll')
    try:
        plan=await focus.mq.plan_drag(view,'.fl-fb-card[data-marquee-key]',2)
    except AssertionError:
        # An unusually narrow window may not have two reachable cards; enlarge
        # the shared panel via its actual corner before continuing.
        await resize(page,folder,'se',170,120)
        plan=await focus.mq.plan_drag(view,'.fl-fb-card[data-marquee-key]',2)
    await focus.mq.gesture(page,plan)
    await focus.mq.wait_selected(view,'.fl-fb-card[data-marquee-key]','browser',plan['keys'])
    blank=await focus.mq.blank_point(view,'.fl-fb-card[data-marquee-key]')
    await page.mouse.dblclick(*blank,delay=90)
    await expect(focus.mq.full_marker(pane,'父级标记.txt')).to_be_visible(timeout=15000)
    assert Path(await folder.get_attribute('data-folder-path')).resolve()==record['parent'].resolve()
    await pane.locator('.fl-fb-card[data-marquee-key$="外联起点"]').dblclick()
    await expect(focus.mq.full_marker(pane,'聚焦-02.txt')).to_be_visible(timeout=15000)
    await folder.screenshot(path=out/'floating-02-focused-browser-custom.png')
    image=pane.locator('.fl-fb-card[data-marquee-key$="聚焦图片.png"]')
    await image.click(button='right')
    menu=page.get_by_test_id('browser-context-menu')
    await expect(menu.locator('[data-file-action="preview"]')).to_be_visible(timeout=10000)
    if '--skip-system-preview' in sys.argv or quicklook_windows():
        await page.keyboard.press('Escape')
        print('REAL QuickLook not triggered (requested skip or pre-existing preview); context menu normal',flush=True)
    else:
        async def action():await menu.locator('[data-file-action="preview"]').click()
        result=await preview_action(page,record['linked']/'聚焦图片.png',action,'resized-focused-folder-context')
        print('REAL QuickLook action inside shared panel',result['status'],flush=True)
        assert not await builtin_target(page)
    folder_rect=await panel_rect(folder)
    folder_saved=await stored(page,'focused-folder-browser')
    assert folder_saved is not None
    # Settings remains app-modal while the focused browser is stage-modal.
    # Confirm that showing one does not move or overwrite the other.
    settings=await open_settings(page)
    same_rect(await panel_rect(settings),settings_rect,'settings independent while focus open')
    await close_settings(settings)
    same_rect(await panel_rect(folder),folder_rect,'focus unchanged by settings')
    assert await stored(page,'focused-folder-browser')==folder_saved
    await close_focus(folder)
    reopened_folder=await open_focus(page)
    same_rect(await panel_rect(reopened_folder),folder_rect,'focused close/reopen')
    await close_focus(reopened_folder)
    assert await focus.stable_camera(page)==cam,'panel interactions changed canvas camera'
    assert focus.snapshot(focus.doc(record))==focus.snapshot(before),'items/positions changed'
    assert focus.target_item(focus.doc(record))['metadata']['workingFiles']==focus.target_item(before)['metadata']['workingFiles'],'manual focus mark changed'
    # Host viewport changes are a separate native test: they may resize the
    # normal canvas, so assert the panel restores its preferred geometry.
    folder=await open_focus(page)
    await actual_viewport_change(page,folder,'focused-folder-browser')
    folder_rect=await panel_rect(folder)
    folder_saved=await stored(page,'focused-folder-browser')
    await close_focus(folder)
    # A fresh page/kernel must read both independent geometry values from the
    # same isolated WebView2 profile, not merely React component state.
    await page.reload(wait_until='domcontentloaded')
    await focus.open_project(page,record)
    settings=await open_settings(page)
    same_rect(await panel_rect(settings),settings_rect,'settings reloaded geometry')
    await close_settings(settings)
    folder=await open_focus(page)
    same_rect(await panel_rect(folder),folder_rect,'focus reloaded geometry')
    assert await stored(page,'settings')==settings_saved and await stored(page,'focused-folder-browser')==folder_saved
    await folder.screenshot(path=out/'floating-03-focus-geometry-reloaded.png')
    await close_focus(folder)
    print('NATIVE both floating panels: independent persistent rect after close/reopen and full webview reload; real settings search, focused navigation, selection, context/QuickLook; original camera/items/source hash',flush=True)


def safe_cleanup(path):
    if path.parent!=Path(tempfile.gettempdir()).resolve() or not path.name.startswith('filelane-focus-acceptance-'):
        raise RuntimeError('Refusing cleanup outside the unique floating-panel fixture')
    for _ in range(30):
        try:shutil.rmtree(path);return
        except PermissionError:time.sleep(.5)
    print('Private floating-panel fixture retained:',path,flush=True)


def main():
    # Shared target: do not contend or close/replace a normal app.
    if any((p.info.get('name') or '').lower() in ('filelane.exe','cargo.exe','rustc.exe') for p in psutil.process_iter(['name'])):
        raise SystemExit('Skip: normal FileLane or Rust build already running; no action taken.')
    launch.fixture=focus.fixture
    launch.fingerprints=focus.fingerprints
    launch.exercise=exercise
    launch.PASS_MESSAGE='PASS floating panels actual Windows GUI and all synthetic file hashes unchanged'
    try:
        asyncio.run(launch.main())
        if focus.RUN:
            evidence=HERE.parent/'docs'/'floating-panels-evidence'
            evidence.mkdir(exist_ok=True)
            for path in focus.RUN.glob('floating-*.png'):shutil.copy2(path,evidence/path.name)
    finally:
        if focus.RUN and focus.RUN.exists():
            if '--keep-fixture' in sys.argv:print('Private diagnostic fixture retained (not publishable):',focus.RUN,flush=True)
            else:safe_cleanup(focus.RUN)


if __name__=='__main__':main()
