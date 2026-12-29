"""Observe only the installed QuickLook service's own synthetic preview windows.
No install, no UAC/settings change, no user files. Native Toggle closes only
a newly observed preview opened from the current synthetic action.
"""
import asyncio
import ctypes
from ctypes import wintypes
from pathlib import Path
import re
import time

import psutil


def quicklook_process_ids():
    return {p.info["pid"] for p in psutil.process_iter(["pid","name"])
            if str(p.info.get("name") or "").lower() in ("quicklook.exe","quicklook")}


def quicklook_windows():
    ids=quicklook_process_ids()
    if not ids:return []
    user32=ctypes.windll.user32
    found=[]
    callback_type=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
    user32.GetWindowThreadProcessId.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.DWORD)]
    user32.IsWindowVisible.argtypes=[wintypes.HWND]
    user32.GetWindowRect.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.RECT)]
    user32.GetWindowTextLengthW.argtypes=[wintypes.HWND]
    user32.GetWindowTextW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
    user32.EnumWindows.argtypes=[callback_type,wintypes.LPARAM]

    @callback_type
    def visit(hwnd,_):
        pid=wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd,ctypes.byref(pid))
        if pid.value not in ids or not user32.IsWindowVisible(hwnd):return True
        bounds=wintypes.RECT()
        if not user32.GetWindowRect(hwnd,ctypes.byref(bounds)):return True
        if bounds.right-bounds.left<120 or bounds.bottom-bounds.top<100:return True
        length=user32.GetWindowTextLengthW(hwnd)
        text=ctypes.create_unicode_buffer(length+1)
        user32.GetWindowTextW(hwnd,text,length+1)
        found.append(dict(hwnd=int(hwnd),pid=int(pid.value),title=text.value,
                          rect=[bounds.left,bounds.top,bounds.right,bounds.bottom]))
        return True
    user32.EnumWindows(visit,0)
    return found


async def builtin_target(page):
    return (await page.evaluate("""()=>window.__TAURI_INTERNALS__.invoke(
        'ipc_invoke',{command:'host:get-quicklook',payload:{}})""")).get("item")


async def system_toggle(page,path):
    return await page.evaluate("""path=>window.__TAURI_INTERNALS__.invoke(
        'ipc_invoke',{command:'host:system-quicklook',payload:{path}})""",str(path))


async def preview_action(page,path,action,tag):
    """Perform the actual UI gesture, then observe/close this synthetic preview.
    If the provider reports unavailable, verify no built-in pop-up was opened.
    """
    p=Path(path).resolve(strict=True)
    baseline=quicklook_windows()
    if baseline:
        raise RuntimeError("Existing visible QuickLook window; not interfering with a user preview")
    await action()
    observed=[]
    error=None
    for _ in range(70):
        observed=quicklook_windows()
        if observed:break
        notices=page.get_by_text(re.compile("无法使用系统 QuickLook"))
        if await notices.count():
            for loc in await notices.all():
                if await loc.is_visible():
                    error=await loc.inner_text()
                    break
        if error:break
        await page.wait_for_timeout(200)
    assert not await builtin_target(page), "System preview incorrectly opened FileLane's internal QuickLook"
    if error:
        print("SYSTEM QUICKLOOK unavailable",tag,error,flush=True)
        assert not observed
        await page.wait_for_timeout(4400) # Do not mistake this toast for the next action.
        return {"status":"unavailable","message":error}
    if len(observed)!=1:
        # Do not Toggle an unknown/other visible preview just to force evidence.
        raise AssertionError(f"Cannot confidently identify one new system QuickLook preview for {tag}: {observed}")
    window=observed[0]
    print("SYSTEM QUICKLOOK external visible",tag,"synthetic",p.name,"window",window,flush=True)
    returned=await system_toggle(page,p)
    assert returned.get("sent") is True,returned
    # Some QuickLook 4.x builds accept Toggle while leaving the external
    # preview visible (e.g. depending on foreground focus). Never confuse the
    # pipe receipt with actual closure; clean only the original synthetic HWND.
    for _ in range(20):
        if not any(x["hwnd"]==window["hwnd"] for x in quicklook_windows()):
            print("SYSTEM QUICKLOOK own preview closed by same-path Toggle",tag,flush=True)
            return {"status":"visible","path":str(p),"title":window["title"],"closedBy":"toggle"}
        await page.wait_for_timeout(150)
    current=quicklook_windows()
    if len(current)==1 and current[0]["hwnd"]==window["hwnd"] and current[0]["pid"]==window["pid"] and current[0]["title"]==window["title"] and p.name in current[0]["title"]:
        user32=ctypes.windll.user32
        user32.PostMessageW.argtypes=[wintypes.HWND,wintypes.UINT,wintypes.WPARAM,wintypes.LPARAM]
        if user32.PostMessageW(current[0]["hwnd"],0x10,0,0):
            for _ in range(30):
                if not any(x["hwnd"]==window["hwnd"] for x in quicklook_windows()):
                    print("SYSTEM QUICKLOOK Toggle accepted but still visible; exact own synthetic HWND closed normally",tag,flush=True)
                    return {"status":"visible","path":str(p),"title":window["title"],"closedBy":"verified-window-close"}
                await page.wait_for_timeout(100)
    raise AssertionError("Our own synthetic preview remained visible; refusing to close any other window")
