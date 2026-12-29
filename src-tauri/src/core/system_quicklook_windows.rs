//! Windows-side transport for the QL-Win classic protocol. The implementation
//! follows the already pinned RustyFiles source: rf-app/src/quicklook.rs.
use crate::core::admin_mode::{account_sid_for_process, checked_process_elevation};
use std::{
    ffi::{OsStr, OsString},
    fs::{File, OpenOptions},
    io::{self, Write},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::null_mut,
    sync::Mutex,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, ERROR_PATH_NOT_FOUND, ERROR_PIPE_BUSY,
        ERROR_SUCCESS, HANDLE,
    },
    Storage::FileSystem::{GetDriveTypeW, SECURITY_IDENTIFICATION},
    System::{
        Com::CoTaskMemFree,
        Pipes::GetNamedPipeServerProcessId,
        Registry::{HKEY_CURRENT_USER, KEY_READ, RegCloseKey, RegEnumKeyExW, RegOpenKeyExW},
        Threading::{
            OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
    },
    UI::Shell::{
        FOLDERID_LocalAppData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, FOLDERID_Windows,
        SHGetKnownFolderPath,
    },
};
const STORE_AUMID: &str = "21090PaddyXu.QuickLook_egxr34yet59cg!Main";
const STORE_ROOT: &str = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
const PIPE_WAIT: Duration = Duration::from_millis(400);
const START_WAIT: Duration = Duration::from_secs(6);
static REQUEST: Mutex<()> = Mutex::new(());

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}
fn os_error() -> io::Error {
    io::Error::last_os_error()
}
fn get_profile_folder(root: &windows_sys::core::GUID) -> Option<PathBuf> {
    let mut p = null_mut();
    if unsafe { SHGetKnownFolderPath(root, 0, null_mut(), &mut p) } < 0 || p.is_null() {
        return None;
    }
    let mut n = 0;
    unsafe {
        while *p.add(n) != 0 {
            n += 1;
        }
    }
    let path = PathBuf::from(OsString::from_wide(unsafe {
        std::slice::from_raw_parts(p, n)
    }));
    unsafe {
        CoTaskMemFree(p.cast());
    }
    path.is_absolute().then_some(path)
}
fn owned(h: HANDLE) -> io::Result<OwnedHandle> {
    if h.is_null() {
        Err(os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(h) })
    }
}

/// Check receiver identity before sending anything. SECURITY_IDENTIFICATION also prevents
/// the receiver from impersonating the FileLane token, especially when FileLane is elevated.
fn verify_server(pipe: &File, sid: &str) -> Result<(), String> {
    let mut pid = 0u32;
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return Err(format!("无法确认 QuickLook 进程：{}", os_error()));
    }
    let process = owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
        .map_err(|e| format!("无法验证 QuickLook 进程：{e}"))?;
    let actual = account_sid_for_process(process.as_raw_handle())
        .map_err(|e| format!("无法核验 QuickLook 用户身份：{e}"))?;
    if actual != sid {
        return Err("拒绝将选中文件发送给不同 Windows 账户的程序".into());
    }
    let mut path = vec![0u16; 32768];
    let mut n = path.len() as u32;
    if unsafe {
        QueryFullProcessImageNameW(
            process.as_raw_handle(),
            PROCESS_NAME_WIN32,
            path.as_mut_ptr(),
            &mut n,
        )
    } == 0
    {
        return Err(format!("无法核验 QuickLook 可执行文件：{}", os_error()));
    }
    let image = PathBuf::from(OsString::from_wide(&path[..n as usize]));
    if !image
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("QuickLook.exe"))
    {
        return Err("QuickLook 管道没有对应到经典 QuickLook.exe；已阻止发送".into());
    }
    Ok(())
}
fn pipe_name(sid: &str) -> Result<String, String> {
    if !sid.starts_with("S-1-")
        || !sid
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'S' || b == b'-')
    {
        return Err("无法确定当前 Windows 用户的 QuickLook 通道".into());
    }
    Ok(format!(r"\\.\pipe\QuickLook.App.Pipe.{sid}"))
}
fn send(pipe_name: &str, sid: &str, line: &str) -> Result<bool, String> {
    let until = Instant::now() + PIPE_WAIT;
    loop {
        match OpenOptions::new()
            .write(true)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(pipe_name)
        {
            Ok(mut pipe) => {
                verify_server(&pipe, sid)?;
                // One Toggle per requested keypress; never retry after a write that could have
                // been partially accepted, otherwise a retry might close the preview again.
                pipe.write_all(line.as_bytes())
                    .and_then(|_| pipe.flush())
                    .map_err(|e| format!("QuickLook 通道写入失败，未能确认预览请求：{e}"))?;
                return Ok(true);
            }
            Err(e) if matches!(e.raw_os_error(),Some(n) if n==ERROR_FILE_NOT_FOUND as i32 || n==ERROR_PATH_NOT_FOUND as i32) => {
                return Ok(false);
            }
            Err(e)
                if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && Instant::now() < until =>
            {
                std::thread::sleep(Duration::from_millis(20))
            }
            Err(e) => {
                return Err(format!(
                    "无法连接正在运行的 QuickLook：{e}。请检查软件是否属于当前 Windows 用户。"
                ));
            }
        }
    }
}
fn approved_exe(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let real = path.canonicalize().ok()?;
    if !real
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("QuickLook.exe"))
        || !real.is_file()
    {
        return None;
    }
    use std::path::{Component, Prefix};
    let drive = match real.components().next() {
        Some(Component::Prefix(p)) => match p.kind() {
            Prefix::Disk(n) | Prefix::VerbatimDisk(n) => n,
            _ => return None,
        },
        _ => return None,
    };
    // Never launch an executable on a remote/unrecognized volume from the registry.
    let drive_root = wide(OsStr::new(&format!("{}:\\", drive as char)));
    if unsafe { GetDriveTypeW(drive_root.as_ptr()) } != 3 {
        return None;
    } // DRIVE_FIXED
    Some(real)
}
fn desktop_exe() -> Option<PathBuf> {
    let mut places = Vec::new();
    if let Some(p) = get_profile_folder(&FOLDERID_LocalAppData) {
        places.push(p.join(r"Programs\QuickLook\QuickLook.exe"));
    }
    for id in [&FOLDERID_ProgramFiles, &FOLDERID_ProgramFilesX86] {
        if let Some(p) = get_profile_folder(id) {
            places.push(p.join(r"QuickLook\QuickLook.exe"));
        }
    }
    if let Some(found) = places.iter().find_map(|p| approved_exe(p)) {
        return Some(found);
    }
    // Use RustyFiles' installed-app lookup, not a user-provided command, PATH search,
    // registry uninstall command, or executable associated with the selected file.
    rf_win::editors::registered_program("QuickLook", "QuickLook.exe").and_then(|p| approved_exe(&p))
}
fn store_installed() -> bool {
    let mut key = null_mut();
    if unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            wide(OsStr::new(STORE_ROOT)).as_ptr(),
            0,
            KEY_READ,
            &mut key,
        )
    } != ERROR_SUCCESS
    {
        return false;
    }
    let mut found = false;
    let mut i = 0;
    loop {
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let rc = unsafe {
            RegEnumKeyExW(
                key,
                i,
                buf.as_mut_ptr(),
                &mut len,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            )
        };
        if rc == ERROR_NO_MORE_ITEMS {
            break;
        }
        if rc != ERROR_SUCCESS {
            break;
        }
        let name = String::from_utf16_lossy(&buf[..len as usize]);
        if name.starts_with("21090PaddyXu.QuickLook_") && name.ends_with("_egxr34yet59cg") {
            found = true;
            break;
        }
        i += 1;
    }
    unsafe {
        RegCloseKey(key);
    }
    found
}
fn start_existing_install() -> Result<(), String> {
    if checked_process_elevation().map_err(|e| format!("无法确认当前进程权限：{e}"))? {
        return Err("FileLane 当前是管理员模式。为避免以管理员权限启动其他程序，请先从 Windows 开始菜单正常打开 QuickLook，再按空格预览。".into());
    }
    if rf_win::look::win::process_running("QuickLook.exe") {
        // A startup is already under way: don't start the program a second time.
        return Ok(());
    }
    if let Some(exe) = desktop_exe() {
        let current_dir = exe.parent().ok_or("QuickLook 安装路径无效")?;
        return std::process::Command::new(&exe)
            .current_dir(current_dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| {
                format!("已找到 QuickLook，但无法启动：{e}。请在 Windows 中正常打开它后重试。")
            });
    }
    if store_installed() {
        let explorer = get_profile_folder(&FOLDERID_Windows)
            .ok_or("无法确定 Windows 目录")?
            .join("explorer.exe");
        if !explorer.is_file() {
            return Err("找不到 Windows 资源管理器，请从开始菜单打开 QuickLook。".into());
        }
        return std::process::Command::new(explorer)
            .arg(format!(r"shell:AppsFolder\{STORE_AUMID}"))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开已安装的 QuickLook 应用：{e}"));
    }
    Err("未找到已安装的经典 Windows QuickLook（QL-Win）。若使用便携版，请先正常运行 QuickLook 后重试。".into())
}
pub(super) fn toggle(path: &Path) -> Result<(), String> {
    let _exclusive = REQUEST
        .try_lock()
        .map_err(|_| "正在连接 QuickLook，请等待本次请求完成")?;
    let sid = rf_win::dock::startuser::current_sid().ok_or("无法读取 Windows 当前账户 SID")?;
    let pipe = pipe_name(&sid)?;
    let text = path.to_str().ok_or("文件名编码不能传递给 QuickLook")?;
    let line = super::toggle_line(text)?;
    if send(&pipe, &sid, &line)? {
        return Ok(());
    }
    start_existing_install()?;
    let until = Instant::now() + START_WAIT;
    while Instant::now() < until {
        std::thread::sleep(Duration::from_millis(150));
        if send(&pipe, &sid, &line)? {
            return Ok(());
        }
    }
    Err(
        "QuickLook 已启动或正在运行，但系统预览通道未就绪。请确认它属于当前账户，再按空格重试。"
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn system_quicklook_pipe_is_current_account_protocol_only() {
        assert_eq!(
            pipe_name("S-1-5-21-123").unwrap(),
            r"\\.\pipe\QuickLook.App.Pipe.S-1-5-21-123"
        );
        for bad in ["", r"S-1-5\Other", "S-1-5\nx", "anything"] {
            assert!(pipe_name(bad).is_err());
        }
        let sid = rf_win::dock::startuser::current_sid().unwrap();
        assert!(pipe_name(&sid).unwrap().ends_with(&sid));
    }
    #[test]
    fn arbitrary_file_or_network_executable_is_not_a_quicklook_install() {
        let temp = tempfile::tempdir().unwrap();
        let arbitrary = temp.path().join("other.exe");
        std::fs::write(&arbitrary, "fixture").unwrap();
        assert!(approved_exe(&arbitrary).is_none());
        assert!(approved_exe(Path::new("QuickLook.exe")).is_none());
    }
}
