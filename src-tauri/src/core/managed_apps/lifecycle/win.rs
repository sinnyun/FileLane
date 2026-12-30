//! Optional Windows normal-close handling for independently launched processes.
//! The launcher returns an owned process handle, not a guessed PID or name.

use std::{
    mem,
    os::windows::io::{AsRawHandle, OwnedHandle},
    sync::Mutex,
};
use windows_sys::{
    Win32::{
        Foundation::{HWND, LPARAM, WAIT_TIMEOUT},
        System::Threading::{GetProcessId, WaitForSingleObject},
        UI::WindowsAndMessaging::{
            EnumWindows, GW_OWNER, GetWindow, GetWindowThreadProcessId, IsWindowVisible,
            PostMessageW, WM_CLOSE,
        },
    },
    core::BOOL,
};

trait ProcessIdentity {
    fn pid(&self) -> u32;
    fn alive(&mut self) -> bool;
}

struct VerifiedProcess {
    handle: OwnedHandle,
    pid: u32,
}
impl ProcessIdentity for VerifiedProcess {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn alive(&mut self) -> bool {
        let handle = self.handle.as_raw_handle();
        unsafe {
            GetProcessId(handle) == self.pid && WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
        }
    }
}
#[cfg(test)]
impl ProcessIdentity for std::process::Child {
    fn pid(&self) -> u32 {
        self.id()
    }
    fn alive(&mut self) -> bool {
        matches!(self.try_wait(), Ok(None))
    }
}

struct OwnedLaunch<P = VerifiedProcess> {
    app_id: String,
    child: P,
}
static LAUNCHES: Mutex<Vec<OwnedLaunch>> = Mutex::new(Vec::new());

fn alive(child: &mut impl ProcessIdentity) -> bool {
    // Holding this process handle prevents a recycled process ID being
    // mistaken for the original. An exited or unverifiable handle is refused.
    child.alive()
}

pub(super) fn record(app_id: String, handle: OwnedHandle, pid: u32) -> bool {
    let mut child = VerifiedProcess { handle, pid };
    if !alive(&mut child) {
        return false;
    }
    if let Ok(mut launches) = LAUNCHES.lock() {
        launches.retain_mut(|entry| alive(&mut entry.child));
        launches.push(OwnedLaunch { app_id, child });
        return true;
    }
    // If the registry is not available, the process remains independent.
    false
}

fn belongs_to_visible_window(hwnd: HWND, expected: u32) -> bool {
    // Only unowned top-level visible windows. Hidden/tray applications, modal
    // popups, and independent instances do not receive anything.
    let mut owner_process = 0;
    unsafe {
        IsWindowVisible(hwnd) != 0
            && GetWindow(hwnd, GW_OWNER).is_null()
            && GetWindowThreadProcessId(hwnd, &mut owner_process) != 0
            && owner_process == expected
    }
}

struct CloseContext<'a, P> {
    child: &'a mut P,
    pid: u32,
    posted: usize,
}
unsafe extern "system" fn close_window<P: ProcessIdentity>(hwnd: HWND, param: LPARAM) -> BOOL {
    let ctx = unsafe { &mut *(param as *mut CloseContext<'_, P>) };
    // Verify both the retained process handle and current HWND owner as close
    // as possible to posting. A dead or inaccessible process fails closed.
    if belongs_to_visible_window(hwnd, ctx.pid)
        && alive(ctx.child)
        && belongs_to_visible_window(hwnd, ctx.pid)
    {
        // Asynchronous normal close: application may display a save dialog,
        // refuse, minimize, or continue. Never wait for or force completion.
        if unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) } != 0 {
            ctx.posted += 1;
        }
    }
    1
}

fn request_close<P: ProcessIdentity>(child: &mut P) -> usize {
    if !alive(child) {
        return 0;
    }
    let mut ctx = CloseContext {
        pid: child.pid(),
        child,
        posted: 0,
    };
    unsafe {
        EnumWindows(
            Some(close_window::<P>),
            &mut ctx as *mut CloseContext<'_, P> as LPARAM,
        );
    }
    ctx.posted
}

fn close_owned<P: ProcessIdentity>(
    launches: &mut [OwnedLaunch<P>],
    mut enabled: impl FnMut(&str) -> bool,
) -> usize {
    launches
        .iter_mut()
        .filter(|launch| enabled(&launch.app_id))
        .map(|launch| request_close(&mut launch.child))
        .sum()
}

pub(super) fn close_on_exit(enabled: impl FnMut(&str) -> bool) {
    // Never hold up FileLane exit waiting for another launch to finish recording.
    let Ok(mut launches) = LAUNCHES.try_lock() else {
        return;
    };
    let mut owned = mem::take(&mut *launches);
    drop(launches);
    let posted = close_owned(&mut owned, enabled);
    if posted > 0 {
        tracing::debug!(posted, "requested normal close for managed launch windows");
    }
}

#[cfg(test)]
mod tests;
