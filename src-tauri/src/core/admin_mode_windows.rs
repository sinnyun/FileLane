//! Windows token and normal consent UI for FileLane startup; no arbitrary command
//! or elevation policy changes. The child is permitted to enter the GUI only after
//! validating the requested user's SID and the parent's one-shot commit signal.
use std::{
    ffi::{OsStr, OsString, c_void},
    io, mem,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::PathBuf,
    ptr::{from_mut, null_mut},
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_ALREADY_EXISTS, ERROR_CANCELLED, GetLastError, HANDLE, LocalFree, RPC_E_CHANGED_MODE,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    },
    Security::{Authorization::ConvertSidToStringSidW, *},
    Storage::FileSystem::SYNCHRONIZE,
    System::{
        Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoTaskMemFree,
            CoUninitialize,
        },
        Threading::*,
    },
    UI::{
        Shell::{
            FOLDERID_RoamingAppData, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC,
            SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, SHGetKnownFolderPath, ShellExecuteExW,
        },
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}
fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}
fn token() -> io::Result<OwnedHandle> {
    token_for(unsafe { GetCurrentProcess() })
}
pub(super) fn sid_for_process(process: HANDLE) -> io::Result<String> {
    sid(&token_for(process)?)
}
fn token_for(process: HANDLE) -> io::Result<OwnedHandle> {
    let mut t = null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut t) } == 0 {
        return Err(io::Error::last_os_error());
    }
    owned(t)
}
fn info<T: Default>(token: &OwnedHandle, kind: TOKEN_INFORMATION_CLASS) -> io::Result<T> {
    let mut data = T::default();
    let mut size = 0;
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            kind,
            from_mut(&mut data).cast(),
            mem::size_of::<T>() as u32,
            &mut size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(data)
}
fn sid(t: &OwnedHandle) -> io::Result<String> {
    let mut len = 0;
    unsafe {
        GetTokenInformation(t.as_raw_handle(), TokenUser, null_mut(), 0, &mut len);
    }
    if len == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut storage = vec![0usize; (len as usize).div_ceil(mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            t.as_raw_handle(),
            TokenUser,
            storage.as_mut_ptr().cast(),
            len,
            &mut len,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let user = unsafe { &*storage.as_ptr().cast::<TOKEN_USER>() };
    let mut ptr = null_mut();
    if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut ptr) } == 0 || ptr.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut n = 0;
    unsafe {
        while *ptr.add(n) != 0 {
            n += 1;
        }
    }
    let result = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(ptr, n) });
    unsafe {
        LocalFree(ptr.cast::<c_void>());
    }
    Ok(result)
}
pub(super) fn is_elevated() -> io::Result<bool> {
    Ok(info::<TOKEN_ELEVATION>(&token()?, TokenElevation)?.TokenIsElevated != 0)
}
pub(super) fn same_account_admin() -> io::Result<bool> {
    let t = token()?;
    if info::<TOKEN_ELEVATION>(&t, TokenElevation)?.TokenIsElevated != 0 {
        return Ok(true);
    }
    let kind = info::<TOKEN_ELEVATION_TYPE>(&t, TokenElevationType)?;
    if kind != TokenElevationTypeLimited {
        return Ok(false);
    }
    let linked = owned(info::<TOKEN_LINKED_TOKEN>(&t, TokenLinkedToken)?.LinkedToken)?;
    Ok(sid(&t)? == sid(&linked)?
        && info::<TOKEN_ELEVATION>(&linked, TokenElevation)?.TokenIsElevated != 0)
}
pub(super) fn profile(identifier: &str) -> io::Result<PathBuf> {
    let mut ptr = null_mut();
    let hr = unsafe { SHGetKnownFolderPath(&FOLDERID_RoamingAppData, 0, null_mut(), &mut ptr) };
    if hr < 0 || ptr.is_null() {
        return Err(io::Error::other(format!("SHGetKnownFolderPath ({hr:#x})")));
    }
    let mut n = 0;
    unsafe {
        while *ptr.add(n) != 0 {
            n += 1;
        }
    }
    let dir = PathBuf::from(OsString::from_wide(unsafe {
        std::slice::from_raw_parts(ptr, n)
    }));
    unsafe {
        CoTaskMemFree(ptr.cast());
    }
    if !dir.is_absolute() {
        return Err(io::Error::other("invalid user profile"));
    }
    Ok(dir.join(identifier))
}

const WAIT_MS: u32 = 15_000;
fn event_name(nonce: &str, part: &str) -> Vec<u16> {
    wide(OsStr::new(&format!(
        r"Local\FileLane.AdminStart.{nonce}.{part}"
    )))
}
fn create_event(nonce: &str, part: &str) -> io::Result<OwnedHandle> {
    let n = event_name(nonce, part);
    let raw = unsafe { CreateEventW(null_mut(), 1, 0, n.as_ptr()) };
    let code = unsafe { GetLastError() };
    let h = owned(raw)?;
    if code == ERROR_ALREADY_EXISTS {
        return Err(io::Error::other("startup handshake already exists"));
    }
    Ok(h)
}
fn open_event(nonce: &str, part: &str, access: u32) -> io::Result<OwnedHandle> {
    owned(unsafe { OpenEventW(access, 0, event_name(nonce, part).as_ptr()) })
}
fn validate_handshake_args(args: &[OsString]) -> Option<(&str, &str)> {
    if args.len() != 4 || args[1] != super::CHILD_FLAG {
        return None;
    }
    let requested_sid = args[2].to_str()?;
    let nonce = args[3].to_str()?;
    if !requested_sid.starts_with("S-1-")
        || requested_sid.len() > 128
        || !requested_sid
            .bytes()
            .all(|b| b.is_ascii_digit() || b == 'S' as u8 || b == '-' as u8)
        || nonce.len() != 24
        || !nonce.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return None;
    }
    Some((requested_sid, nonce))
}
pub(super) fn ack_child(args: &[OsString]) -> io::Result<()> {
    let (requested_sid, nonce) = validate_handshake_args(args)
        .ok_or_else(|| io::Error::other("invalid admin startup request"))?;
    if sid(&token()?)? != requested_sid || !is_elevated()? {
        return Err(io::Error::other(
            "admin startup refused for another Windows account",
        ));
    }
    // Open only these two named synchronization objects, never an arbitrary path
    // or command supplied on the command line.
    let ready = open_event(nonce, "Ready", EVENT_MODIFY_STATE)?;
    let proceed = open_event(nonce, "Proceed", SYNCHRONIZE)?;
    if unsafe { SetEvent(ready.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { WaitForSingleObject(proceed.as_raw_handle(), WAIT_MS) } != WAIT_OBJECT_0 {
        return Err(io::Error::other("parent did not authorize GUI handoff"));
    }
    Ok(())
}
pub(super) fn launch_self() -> Result<(), String> {
    let fail =
        |e: io::Error| format!("无法以管理员身份重新打开 FileLane，本次仍以普通模式启动：{e}");
    let exe = std::env::current_exe().map_err(fail)?;
    let user = sid(&token().map_err(fail)?).map_err(fail)?;
    // Unique random suffix is used only for two temporary event objects.
    let random = tempfile::Builder::new()
        .rand_bytes(24)
        .tempdir()
        .map_err(fail)?;
    let nonce = random
        .path()
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    // tempfile adds a '.tmp' prefix by default; extract the 24 random letters/digits.
    let nonce = nonce.strip_prefix(".tmp").unwrap_or(nonce);
    if nonce.len() != 24 || !nonce.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("无法初始化一次性管理员启动通道；本次以普通模式启动".into());
    }
    let ready = create_event(nonce, "Ready").map_err(fail)?;
    let proceed = create_event(nonce, "Proceed").map_err(fail)?;
    let verb = wide(OsStr::new("runas"));
    let file = wide(exe.as_os_str());
    let directory = wide(exe.parent().ok_or("无法确定程序目录")?.as_os_str());
    let params = wide(OsStr::new(&format!("{} {user} {nonce}", super::CHILD_FLAG)));
    let mut sh: SHELLEXECUTEINFOW = unsafe { mem::zeroed() };
    sh.cbSize = mem::size_of_val(&sh) as u32;
    sh.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    sh.lpVerb = verb.as_ptr();
    sh.lpFile = file.as_ptr();
    sh.lpDirectory = directory.as_ptr();
    sh.lpParameters = params.as_ptr();
    sh.nShow = SW_SHOWNORMAL;
    let hr = unsafe {
        CoInitializeEx(
            null_mut(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    };
    if hr < 0 && hr != RPC_E_CHANGED_MODE {
        return Err(format!(
            "Windows 授权组件无法初始化（{hr:#x}）；普通模式继续可用"
        ));
    }
    let ok = unsafe { ShellExecuteExW(&mut sh) };
    let code = unsafe { GetLastError() };
    if hr >= 0 {
        unsafe {
            CoUninitialize();
        }
    }
    if ok == 0 {
        if code == ERROR_CANCELLED {
            return Err(
                "本次已取消 Windows 管理员授权；FileLane 以普通权限继续启动。下次打开可再次授权。"
                    .into(),
            );
        }
        return Err(format!(
            "未获得 Windows 管理员启动授权（错误码 {code}）；本次以普通权限继续启动"
        ));
    }
    let child = owned(sh.hProcess).map_err(fail)?;
    let handles = [ready.as_raw_handle(), child.as_raw_handle()];
    match unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, WAIT_MS) } {
        WAIT_OBJECT_0 => {
            // Do not open the ordinary GUI as well; the same-account child can continue only
            // after this signal. On failure the child is left to exit without loading user data.
            if unsafe { SetEvent(proceed.as_raw_handle()) } == 0 {
                return Err(fail(io::Error::last_os_error()));
            }
            Ok(())
        }
        code if code == WAIT_OBJECT_0 + 1 => {
            Err("管理员子进程未通过同账户或启动检查；本次以原账户普通权限继续启动".into())
        }
        WAIT_TIMEOUT => {
            Err("管理员子进程未按时确认启动；本次以普通权限继续启动，未确认进程不会打开界面".into())
        }
        _ => Err(fail(io::Error::last_os_error())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn admin_start_internal_args_reject_arbitrary_paths_and_commands() {
        let make = |sid: &str, nonce: &str| {
            vec![
                "filelane.exe".into(),
                super::super::CHILD_FLAG.into(),
                sid.into(),
                nonce.into(),
            ]
        };
        assert!(
            validate_handshake_args(&make("S-1-5-21-1-2-3-1000", "Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa0"))
                .is_some()
        );
        assert!(validate_handshake_args(&make("S-1-5-21-1", "..\\other")).is_none());
        assert!(validate_handshake_args(&make("admin /cmd", "Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa0")).is_none());
        assert!(
            validate_handshake_args(&["filelane.exe".into(), super::super::CHILD_FLAG.into()])
                .is_none()
        );
    }
    #[test]
    fn admin_token_probe_uses_real_windows_token() {
        // A real read-only token probe. Never requests elevation.
        let t = token().unwrap();
        assert!(sid(&t).unwrap().starts_with("S-1-"));
        if is_elevated().unwrap() {
            assert!(same_account_admin().unwrap());
        }
    }
}
