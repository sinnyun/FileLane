//! Windows NTFS fine-grained archive protection lock (`icacls` ACL + native Win32 inspection).
//!
//! Design:
//! - Project directory gets non-inheritable `DENY *S-1-1-0:(DC)` (`FILE_DELETE_CHILD`),
//!   preventing parent permissions from bypassing child file delete protection while keeping
//!   normal working files and subfolders 100% creatable, editable, and deletable.
//! - Archive artifacts (`.zpaq`, `_backup.index`, `_backup.txt`) get
//!   `DENY *S-1-1-0:(DE,WD,AD,WEA,WA)` — blocking delete, rename, overwrite, and truncate
//!   WITHOUT denying `SYNCHRONIZE`, `READ`, or `WRITE_DAC` (owner / explicit change-permissions).
//! - Cross-PC / sync-service resilience: when a folder was created by a sync service (e.g.
//!   Huawei Home Storage / `BUILTIN\Administrators` / `SYSTEM`) or another PC so the current
//!   non-elevated user lacks `WRITE_DAC`, FileLane triggers a single UAC elevation pass that
//!   both applies the lock/unlock AND grants the current user non-inheritable `(WDAC)` on the
//!   locked targets so subsequent unlocks and `TempUnlockGuard` transactions work without UAC.

use super::super::progress::{
    NextActionHint, WorkflowCounts, activate_step, begin_workflow, finish_workflow, push_issue,
    set_counts, update_step_progress,
};
use super::super::scan::scan;
use super::catalog::{read_catalog, store_catalog, volumes};
use super::engine::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[cfg(windows)]
const EVERYONE_SID: &str = "*S-1-1-0";
#[cfg(windows)]
const FILE_DENY_SPEC: &str = "*S-1-1-0:(DE,WD,AD,WEA,WA)";
#[cfg(windows)]
const DIR_DENY_SPEC: &str = "*S-1-1-0:(DC)";
#[cfg(windows)]
const ELEVATED_CLI_FLAG: &str = "--elevated-ntfs-lock";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveLockStatus {
    pub supported: bool,
    pub locked: bool,
    pub locked_count: usize,
    pub total_count: usize,
    pub partial: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[cfg(windows)]
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ElevatedLockItem {
    id: String,
    root: PathBuf,
    artifacts: Vec<PathBuf>,
}

#[cfg(windows)]
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ElevatedLockManifest {
    mode: String,
    grant_wdac_sid: Option<String>,
    items: Vec<ElevatedLockItem>,
}

#[cfg(windows)]
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ElevatedLockOutcome {
    id: String,
    ok: bool,
    error: Option<String>,
}

#[cfg(windows)]
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ElevatedLockReport {
    outcomes: Vec<ElevatedLockOutcome>,
}

#[cfg(windows)]
fn to_wide_null(s: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn drive_root_for(path: &Path) -> Option<String> {
    let raw = path.to_string_lossy();
    let trimmed = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        Some(format!("{}:\\", bytes[0] as char))
    } else {
        None
    }
}

#[cfg(windows)]
fn run_icacls(args: &[&std::ffi::OsStr]) -> std::io::Result<std::process::Output> {
    use std::os::windows::process::CommandExt;
    Command::new("icacls.exe")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x08000000)
        .output()
}

#[cfg(windows)]
fn is_access_denied_output(out: &std::process::Output) -> bool {
    if out.status.code() == Some(5) {
        return true;
    }
    let combined = format!(
        "{} {}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    )
    .to_ascii_lowercase();
    combined.contains("access is denied") || combined.contains("拒绝访问")
}

#[cfg(windows)]
fn is_valid_user_sid(sid: &str) -> bool {
    sid.starts_with("S-1-5-")
        && sid.len() >= 10
        && sid.len() <= 128
        && sid
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'-' || b == b'S')
}

#[cfg(windows)]
fn has_everyone_deny_mask(path: &Path, required_mask: u32) -> bool {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{ERROR_SUCCESS, GENERIC_ALL, LocalFree};
    use windows_sys::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{
        ACCESS_DENIED_ACE, ACL, ACL_SIZE_INFORMATION, AclSizeInformation, CreateWellKnownSid,
        DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetAclInformation, WinWorldSid,
    };
    use windows_sys::Win32::System::SystemServices::ACCESS_DENIED_ACE_TYPE;

    let wide = to_wide_null(path.as_os_str());
    let mut dacl: *mut ACL = null_mut();
    let mut sd: *mut c_void = null_mut();
    let status = unsafe {
        GetNamedSecurityInfoW(
            wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut sd,
        )
    };
    if status != ERROR_SUCCESS {
        if !sd.is_null() {
            unsafe { LocalFree(sd) };
        }
        return false;
    }

    let mut matched = false;
    if !dacl.is_null() {
        let mut sid_buf = [0u8; 68];
        let mut sid_len = sid_buf.len() as u32;
        let sid_ok = unsafe {
            CreateWellKnownSid(
                WinWorldSid,
                null_mut(),
                sid_buf.as_mut_ptr() as *mut c_void,
                &mut sid_len,
            )
        };
        if sid_ok != 0 {
            let mut size_info: ACL_SIZE_INFORMATION = unsafe { std::mem::zeroed() };
            let info_ok = unsafe {
                GetAclInformation(
                    dacl,
                    &mut size_info as *mut _ as *mut c_void,
                    size_of::<ACL_SIZE_INFORMATION>() as u32,
                    AclSizeInformation,
                )
            };
            if info_ok != 0 {
                for i in 0..size_info.AceCount {
                    let mut ace_ptr: *mut c_void = null_mut();
                    if unsafe { GetAce(dacl, i, &mut ace_ptr) } == 0 || ace_ptr.is_null() {
                        continue;
                    }
                    let ace = unsafe { &*(ace_ptr as *const ACCESS_DENIED_ACE) };
                    if ace.Header.AceType != ACCESS_DENIED_ACE_TYPE as u8 {
                        continue;
                    }
                    let mask_matches = (ace.Mask & required_mask) == required_mask
                        || (ace.Mask & GENERIC_ALL) != 0;
                    if !mask_matches {
                        continue;
                    }
                    let ace_sid = std::ptr::addr_of!(ace.SidStart) as *mut c_void;
                    if unsafe { EqualSid(ace_sid, sid_buf.as_mut_ptr() as *mut c_void) } != 0 {
                        matched = true;
                        break;
                    }
                }
            }
        }
    }

    if !sd.is_null() {
        unsafe { LocalFree(sd) };
    }
    matched
}

#[cfg(windows)]
fn can_write_dac(path: &Path) -> bool {
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING, WRITE_DAC,
    };

    let wide = to_wide_null(path.as_os_str());
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            WRITE_DAC,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            null_mut(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            null_mut(),
        )
    };
    if handle != INVALID_HANDLE_VALUE {
        unsafe { CloseHandle(handle) };
        true
    } else {
        false
    }
}

#[cfg(windows)]
fn is_process_elevated() -> bool {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token: HANDLE = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return false;
    }
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut ret_len = 0u32;
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut _ as *mut c_void,
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
    };
    unsafe { CloseHandle(token) };
    ok != 0 && elevation.TokenIsElevated != 0
}

#[cfg(windows)]
fn current_user_sid() -> Option<String> {
    use std::ffi::c_void;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token: HANDLE = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }

    let mut len = 0u32;
    unsafe { GetTokenInformation(token, TokenUser, null_mut(), 0, &mut len) };
    if len == 0 {
        unsafe { CloseHandle(token) };
        return None;
    }

    let mut buf = vec![0u8; len as usize];
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            buf.as_mut_ptr() as *mut c_void,
            len,
            &mut len,
        )
    };
    unsafe { CloseHandle(token) };
    if ok == 0 {
        return None;
    }

    let token_user = unsafe { &*(buf.as_ptr() as *const TOKEN_USER) };
    let mut str_ptr: *mut u16 = null_mut();
    if unsafe { ConvertSidToStringSidW(token_user.User.Sid, &mut str_ptr) } == 0
        || str_ptr.is_null()
    {
        return None;
    }

    let mut wlen = 0usize;
    unsafe {
        while *str_ptr.add(wlen) != 0 {
            wlen += 1;
        }
    }
    let slice = unsafe { std::slice::from_raw_parts(str_ptr, wlen) };
    let sid = String::from_utf16_lossy(slice);
    unsafe { LocalFree(str_ptr as *mut c_void) };
    if is_valid_user_sid(&sid) {
        Some(sid)
    } else {
        None
    }
}

pub fn is_ntfs_lock_supported(path: &Path) -> (bool, Option<String>) {
    #[cfg(not(windows))]
    {
        let _ = path;
        (
            false,
            Some("仅 Windows NTFS 本地磁盘支持权限级防删锁".to_owned()),
        )
    }
    #[cfg(windows)]
    {
        use std::ptr::null_mut;
        use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeInformationW};
        use windows_sys::Win32::System::SystemServices::FILE_PERSISTENT_ACLS;
        const DRIVE_REMOTE: u32 = 4;

        let raw = path.to_string_lossy();
        if (raw.starts_with(r"\\") && !raw.starts_with(r"\\?\")) || raw.starts_with(r"\\?\UNC\") {
            return (
                false,
                Some("网络共享路径（SMB/UNC）不支持本地 NTFS 权限防删锁".to_owned()),
            );
        }

        if let Some(root) = drive_root_for(path) {
            let root_wide = to_wide_null(std::ffi::OsStr::new(&root));
            if unsafe { GetDriveTypeW(root_wide.as_ptr()) } == DRIVE_REMOTE {
                return (
                    false,
                    Some("网络映射驱动器不支持本地 NTFS 权限防删锁".to_owned()),
                );
            }
            let mut fs_flags = 0u32;
            let ok = unsafe {
                GetVolumeInformationW(
                    root_wide.as_ptr(),
                    null_mut(),
                    0,
                    null_mut(),
                    null_mut(),
                    &mut fs_flags,
                    null_mut(),
                    0,
                )
            };
            if ok != 0 {
                if (fs_flags & FILE_PERSISTENT_ACLS) != 0 {
                    return (true, None);
                }
                return (
                    false,
                    Some("当前磁盘文件系统不支持 NTFS ACL（如 exFAT / FAT32）".to_owned()),
                );
            }
        }

        // Fallback for volume GUID or non-drive-letter mount paths
        let target = path.as_os_str();
        match run_icacls(&[target]) {
            Ok(out) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout);
                if text.contains(":(") {
                    (true, None)
                } else {
                    (
                        false,
                        Some("当前磁盘文件系统不支持 NTFS ACL（如 exFAT / FAT32）".to_owned()),
                    )
                }
            }
            Ok(out) => {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_owned();
                (
                    false,
                    Some(if err.is_empty() {
                        "当前文件系统不支持 NTFS 权限锁".to_owned()
                    } else {
                        format!("无法读取 NTFS 权限：{err}")
                    }),
                )
            }
            Err(e) => (false, Some(format!("无法调用 icacls.exe：{e}"))),
        }
    }
}

pub fn is_file_locked(path: &Path) -> bool {
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_WRITE_DATA};
        has_everyone_deny_mask(path, DELETE | FILE_WRITE_DATA)
    }
}

#[cfg(windows)]
fn is_dir_locked(path: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::FILE_DELETE_CHILD;
    has_everyone_deny_mask(path, FILE_DELETE_CHILD)
}

pub fn inspect_project_lock(root: &Path, artifacts: &[PathBuf]) -> ArchiveLockStatus {
    let (supported, reason) = is_ntfs_lock_supported(root);
    if !supported {
        return ArchiveLockStatus {
            supported: false,
            locked: false,
            locked_count: 0,
            total_count: artifacts.len(),
            partial: false,
            reason,
        };
    }
    if artifacts.is_empty() {
        return ArchiveLockStatus {
            supported: true,
            locked: false,
            locked_count: 0,
            total_count: 0,
            partial: false,
            reason: None,
        };
    }
    let locked_count = artifacts.iter().filter(|p| is_file_locked(p)).count();
    ArchiveLockStatus {
        supported: true,
        locked: locked_count == artifacts.len(),
        locked_count,
        total_count: artifacts.len(),
        partial: locked_count > 0 && locked_count < artifacts.len(),
        reason: None,
    }
}

#[cfg(windows)]
fn apply_icacls(path: &Path, flag: &str, spec: &str) -> Result<()> {
    let out = run_icacls(&[
        path.as_os_str(),
        std::ffi::OsStr::new(flag),
        std::ffi::OsStr::new(spec),
    ])?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        let raw = format!("{} {}", stderr.trim(), stdout.trim()).trim().to_owned();
        if is_access_denied_output(&out) {
            return Err(format!(
                "NTFS 权限设置失败（{}）：权限不足（目标目录或文件所有者非当前用户、缺少 WRITE_DAC 修改权限，或同步盘处于云端占位符/受保护状态）。原始错误：{}",
                path.display(),
                raw
            )
            .into());
        }
        return Err(format!("NTFS 权限设置失败（{}）：{}", path.display(), raw).into());
    }
    Ok(())
}

#[cfg(windows)]
fn apply_item_direct(
    root: &Path,
    artifacts: &[PathBuf],
    lock: bool,
    grant_wdac_sid: Option<&str>,
) -> Result<()> {
    let wdac_spec = grant_wdac_sid
        .filter(|sid| is_valid_user_sid(sid))
        .map(|sid| format!("*{sid}:(WDAC)"));

    if lock {
        if let Some(ref spec) = wdac_spec {
            let _ = apply_icacls(root, "/grant", spec);
        }
        apply_icacls(root, "/deny", DIR_DENY_SPEC)?;
        for file in artifacts {
            if file.is_file() {
                if let Some(ref spec) = wdac_spec {
                    let _ = apply_icacls(file, "/grant", spec);
                }
                apply_icacls(file, "/deny", FILE_DENY_SPEC)?;
            }
        }
    } else {
        for file in artifacts {
            if file.exists() {
                if let Some(ref spec) = wdac_spec {
                    let _ = apply_icacls(file, "/grant", spec);
                }
                if is_file_locked(file) || can_write_dac(file) {
                    apply_icacls(file, "/remove:d", EVERYONE_SID)?;
                }
            }
        }
        if let Some(ref spec) = wdac_spec {
            let _ = apply_icacls(root, "/grant", spec);
        }
        if is_dir_locked(root) || can_write_dac(root) {
            apply_icacls(root, "/remove:d", EVERYONE_SID)?;
        }
    }
    Ok(())
}

#[cfg(windows)]
fn item_needs_elevation(root: &Path, artifacts: &[PathBuf], lock: bool) -> bool {
    if lock {
        if !can_write_dac(root) {
            return true;
        }
        artifacts
            .iter()
            .any(|file| file.is_file() && !can_write_dac(file))
    } else {
        if is_dir_locked(root) && !can_write_dac(root) {
            return true;
        }
        artifacts
            .iter()
            .any(|file| file.exists() && is_file_locked(file) && !can_write_dac(file))
    }
}

#[cfg(windows)]
struct TempFileGuard(PathBuf);

#[cfg(windows)]
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(windows)]
fn execute_elevated_manifest_file(manifest_path: &Path, result_path: &Path) -> Result<()> {
    let manifest: ElevatedLockManifest = serde_json::from_slice(&fs::read(manifest_path)?)?;
    let lock = match manifest.mode.as_str() {
        "lock" => true,
        "unlock" => false,
        other => return Err(format!("不支持的提权操作模式：{other}").into()),
    };
    let validated_sid = manifest
        .grant_wdac_sid
        .as_deref()
        .filter(|sid| is_valid_user_sid(sid));

    let mut outcomes = Vec::with_capacity(manifest.items.len());
    for item in &manifest.items {
        if !item.root.is_absolute() || !item.root.is_dir() {
            outcomes.push(ElevatedLockOutcome {
                id: item.id.clone(),
                ok: false,
                error: Some("无效的项目目录路径".to_owned()),
            });
            continue;
        }
        let valid_artifacts = item
            .artifacts
            .iter()
            .all(|a| a.is_absolute() && a.starts_with(&item.root));
        if !valid_artifacts {
            outcomes.push(ElevatedLockOutcome {
                id: item.id.clone(),
                ok: false,
                error: Some("归档分卷路径超出项目目录范围".to_owned()),
            });
            continue;
        }
        match apply_item_direct(&item.root, &item.artifacts, lock, validated_sid) {
            Ok(()) => outcomes.push(ElevatedLockOutcome {
                id: item.id.clone(),
                ok: true,
                error: None,
            }),
            Err(e) => outcomes.push(ElevatedLockOutcome {
                id: item.id.clone(),
                ok: false,
                error: Some(e.to_string()),
            }),
        }
    }

    let report = ElevatedLockReport { outcomes };
    let data = serde_json::to_vec(&report)?;
    fs::write(result_path, data)?;
    Ok(())
}

/// Entrypoint invoked by `main.rs` when launched with `--elevated-ntfs-lock <manifest> <result>`.
#[cfg(windows)]
pub fn try_run_elevated_cli() -> Option<i32> {
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    if args.len() == 4 && args[1] == std::ffi::OsStr::new(ELEVATED_CLI_FLAG) {
        let manifest_path = PathBuf::from(&args[2]);
        let result_path = PathBuf::from(&args[3]);
        return Some(match execute_elevated_manifest_file(&manifest_path, &result_path) {
            Ok(()) => 0,
            Err(_) => 1,
        });
    }
    None
}

#[cfg(windows)]
fn run_elevated_batch(lock: bool, items: &[ElevatedLockItem]) -> Result<ElevatedLockReport> {
    use std::mem::size_of;
    use std::time::{SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, GetLastError};
    use windows_sys::Win32::System::Threading::{INFINITE, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{
        SEE_MASK_FLAG_NO_UI, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    if cfg!(test) {
        return Err("测试环境不触发 UAC 提权弹窗".into());
    }
    if is_process_elevated() {
        return Err("当前进程已处于管理员权限，但仍无法修改目标目录 NTFS 权限".into());
    }

    let exe = std::env::current_exe()?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let temp_dir = std::env::temp_dir();
    let manifest_path = temp_dir.join(format!("filelane-lock-req-{pid}-{stamp}.json"));
    let result_path = temp_dir.join(format!("filelane-lock-res-{pid}-{stamp}.json"));
    let _manifest_guard = TempFileGuard(manifest_path.clone());
    let _result_guard = TempFileGuard(result_path.clone());

    let manifest = ElevatedLockManifest {
        mode: if lock { "lock" } else { "unlock" }.to_owned(),
        grant_wdac_sid: current_user_sid(),
        items: items.to_vec(),
    };
    fs::write(&manifest_path, serde_json::to_vec(&manifest)?)?;

    let verb = to_wide_null(std::ffi::OsStr::new("runas"));
    let file = to_wide_null(exe.as_os_str());
    let params_str = format!(
        "{ELEVATED_CLI_FLAG} \"{}\" \"{}\"",
        manifest_path.display(),
        result_path.display()
    );
    let params = to_wide_null(std::ffi::OsStr::new(&params_str));

    let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    sei.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
    sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI;
    sei.lpVerb = verb.as_ptr();
    sei.lpFile = file.as_ptr();
    sei.lpParameters = params.as_ptr();
    sei.nShow = SW_HIDE;

    let ok = unsafe { ShellExecuteExW(&mut sei) };
    if ok == 0 {
        let code = unsafe { GetLastError() };
        if code == ERROR_CANCELLED {
            return Err(
                "已取消管理员权限授权，无法修改归档目录的 NTFS 权限（目标目录所有者非当前用户，缺少 WRITE_DAC 权限）"
                    .into(),
            );
        }
        return Err(format!("无法请求管理员权限执行 NTFS 权限设置（错误码 {code}）").into());
    }

    if !sei.hProcess.is_null() {
        unsafe {
            WaitForSingleObject(sei.hProcess, INFINITE);
            CloseHandle(sei.hProcess);
        }
    }

    if !result_path.is_file() {
        return Err("管理员权限子进程未返回执行结果，请确认未被安全软件拦截".into());
    }
    let report: ElevatedLockReport = serde_json::from_slice(&fs::read(&result_path)?)?;
    Ok(report)
}

/// Apply NTFS delete/write protection lock to a project's archive artifacts while keeping
/// full read access (so sync tools and zpaqfranz verification/mounting keep working).
pub fn lock_project_artifacts(root: &Path, artifacts: &[PathBuf]) -> Result<ArchiveLockStatus> {
    let (supported, reason) = is_ntfs_lock_supported(root);
    if !supported {
        return Err(reason
            .unwrap_or_else(|| "当前磁盘不支持 NTFS 防删锁".to_owned())
            .into());
    }
    if artifacts.is_empty() {
        return Err("该项目没有可锁定的归档分卷文件".into());
    }
    #[cfg(windows)]
    {
        if item_needs_elevation(root, artifacts, true) && !is_process_elevated() && !cfg!(test) {
            let item = ElevatedLockItem {
                id: root.to_string_lossy().into_owned(),
                root: root.to_path_buf(),
                artifacts: artifacts.to_vec(),
            };
            let report = run_elevated_batch(true, &[item])?;
            if let Some(outcome) = report.outcomes.into_iter().next()
                && !outcome.ok
            {
                return Err(outcome
                    .error
                    .unwrap_or_else(|| "管理员模式下 NTFS 上锁失败".to_owned())
                    .into());
            }
        } else {
            apply_item_direct(root, artifacts, true, None)?;
        }
    }
    Ok(inspect_project_lock(root, artifacts))
}

/// Remove FileLane's NTFS delete/write protection lock from archive artifacts and project root.
/// Idempotent — safe to call even if files are already unlocked.
pub fn unlock_project_artifacts(root: &Path, artifacts: &[PathBuf]) -> Result<ArchiveLockStatus> {
    let (supported, reason) = is_ntfs_lock_supported(root);
    if !supported {
        return Ok(ArchiveLockStatus {
            supported: false,
            locked: false,
            locked_count: 0,
            total_count: artifacts.len(),
            partial: false,
            reason,
        });
    }
    #[cfg(windows)]
    {
        if item_needs_elevation(root, artifacts, false) && !is_process_elevated() && !cfg!(test) {
            let item = ElevatedLockItem {
                id: root.to_string_lossy().into_owned(),
                root: root.to_path_buf(),
                artifacts: artifacts.to_vec(),
            };
            let report = run_elevated_batch(false, &[item])?;
            if let Some(outcome) = report.outcomes.into_iter().next()
                && !outcome.ok
            {
                return Err(outcome
                    .error
                    .unwrap_or_else(|| "管理员模式下 NTFS 解锁失败".to_owned())
                    .into());
            }
        } else {
            apply_item_direct(root, artifacts, false, None)?;
        }
    }
    Ok(inspect_project_lock(root, artifacts))
}

/// Persist `archive.protectedLock` flag into `.filelane/archive.json` if archived.
pub fn persist_lock_flag(root: &Path, locked: bool) {
    if let Ok(mut meta) = read_catalog(root)
        && meta["archive"]["mode"] == "archived"
    {
        meta["archive"]["protectedLock"] = json!(locked);
        let mut data = json!({
            "archive": meta["archive"].clone(),
            "groups": meta["groups"].clone(),
        });
        if meta["removedPaths"].is_array() {
            data["removedPaths"] = meta["removedPaths"].clone();
        }
        let _ = store_catalog(root, &data);
    }
}

/// RAII guard that temporarily unlocks a locked project's archive artifacts for an internal
/// FileLane write transaction (`append`, `unpack`, `leftover`) and automatically re-locks
/// all current volumes when dropped (including on error!), unless explicitly disarmed.
pub struct TempUnlockGuard {
    root: PathBuf,
    archive_name: String,
    should_relock: bool,
}

impl TempUnlockGuard {
    pub fn acquire(root: &Path, archive_name: &str, force_unlock: bool) -> Result<Self> {
        let (_, artifacts) =
            volumes(root, archive_name).unwrap_or_else(|_| (root.join(archive_name), vec![]));
        let status = inspect_project_lock(root, &artifacts);
        let was_locked = status.locked || status.partial;
        if was_locked {
            unlock_project_artifacts(root, &artifacts)?;
        } else if force_unlock {
            let _ = unlock_project_artifacts(root, &artifacts);
        }
        Ok(Self {
            root: root.to_path_buf(),
            archive_name: archive_name.to_owned(),
            should_relock: was_locked,
        })
    }

    pub fn was_locked(&self) -> bool {
        self.should_relock
    }

    pub fn set_relock(&mut self, relock: bool) {
        self.should_relock = relock;
    }

    pub fn disarm(&mut self) {
        self.should_relock = false;
    }
}

impl Drop for TempUnlockGuard {
    fn drop(&mut self) {
        if !self.should_relock {
            return;
        }
        if let Ok((_, artifacts)) = volumes(&self.root, &self.archive_name)
            && !artifacts.is_empty()
            && let Ok(status) = lock_project_artifacts(&self.root, &artifacts)
        {
            persist_lock_flag(&self.root, status.locked);
        }
    }
}

/// Lock or unlock a single project explicitly (called from UI action `lock` / `unlock`).
pub fn execute_project_lock(root: &Path, lock: bool) -> Result<Value> {
    let meta = read_catalog(root)?;
    let default_name = format!(
        "{}.zpaq",
        root.file_name().ok_or("项目没有名称")?.to_string_lossy()
    );
    let name = meta["archive"]["archiveFileName"]
        .as_str()
        .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
        .unwrap_or(&default_name);
    let (_, artifacts) = volumes(root, name)?;
    if artifacts.is_empty() {
        return Err("该项目尚未生成归档分卷，无需上锁/解锁".into());
    }
    let status = if lock {
        lock_project_artifacts(root, &artifacts)?
    } else {
        unlock_project_artifacts(root, &artifacts)?
    };
    persist_lock_flag(root, status.locked);
    Ok(json!({
        "message": if lock {
            format!("已锁定 {} 个归档分卷（只读可同步，禁止外部删除/修改/重命名）", status.locked_count)
        } else {
            format!("已解锁 {} 个归档分卷，现在可以自由移动或迁移该项目", status.total_count)
        },
        "lockStatus": status,
    }))
}

/// Batch lock or unlock EVERY archived project inside a library root (designed for migrating
/// an entire project library to a new drive/NAS, or re-arming protection after migration).
pub fn execute_library_batch_lock(library_root: &Path, lock: bool) -> Result<Value> {
    let lib_name = library_root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| library_root.to_string_lossy().into_owned());
    let wf_id = if lock { "lockLibrary" } else { "unlockLibrary" };
    let title = if lock {
        "整库归档批量上锁（NTFS 防删保护）"
    } else {
        "整库归档批量解锁（准备迁移项目库）"
    };

    begin_workflow(
        wf_id,
        title,
        &lib_name,
        &library_root.to_string_lossy(),
        &[
            ("check", "检查磁盘 NTFS 权限支持并扫描库内项目"),
            (
                "apply",
                if lock {
                    "逐项目锁定归档分卷（保留读同步权限）"
                } else {
                    "逐项目解除归档防删锁"
                },
            ),
            ("summary", "核对锁定结果"),
        ],
    );

    let run = (|| -> Result<Value> {
        activate_step(0, "正在检查文件系统并发现项目库内的所有项目…");
        let (supported, reason) = is_ntfs_lock_supported(library_root);
        if !supported {
            return Err(reason
                .unwrap_or_else(|| "当前项目库所在磁盘不支持 NTFS 权限防删锁".to_owned())
                .into());
        }
        let scanned = scan(library_root, true)?;
        let base_path = PathBuf::from(scanned["path"].as_str().ok_or("无法读取项目库路径")?);
        let project_names = scanned["projects"]
            .as_array()
            .ok_or("无法列出项目库目录")?;

        activate_step(1, format!("正在处理 {} 个项目目录…", project_names.len()));
        let mut processed_projects = 0usize;
        let mut processed_files = 0usize;
        let mut skipped_projects = 0usize;
        let mut project_lock_states: BTreeMap<String, bool> = BTreeMap::new();
        let total_projects = project_names.len().max(1);

        struct BatchCandidate {
            name: String,
            dir: PathBuf,
            artifacts: Vec<PathBuf>,
        }
        let mut direct_items: Vec<BatchCandidate> = Vec::new();
        let mut elevated_items: Vec<BatchCandidate> = Vec::new();

        for item in project_names {
            let Some(p_name) = item.as_str() else {
                continue;
            };
            let project_dir = base_path.join(p_name);
            let meta = match read_catalog(&project_dir) {
                Ok(m) => m,
                Err(e) => {
                    skipped_projects += 1;
                    push_issue(
                        "warning",
                        p_name.to_owned(),
                        format!("读取清单失败已跳过：{e}"),
                    );
                    continue;
                }
            };
            let archive_name = meta["archive"]["archiveFileName"]
                .as_str()
                .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{p_name}.zpaq"));
            let (_, artifacts) = match volumes(&project_dir, &archive_name) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if artifacts.is_empty() {
                continue;
            }
            let cand = BatchCandidate {
                name: p_name.to_owned(),
                dir: project_dir,
                artifacts,
            };
            #[cfg(windows)]
            {
                if item_needs_elevation(&cand.dir, &cand.artifacts, lock)
                    && !is_process_elevated()
                    && !cfg!(test)
                {
                    elevated_items.push(cand);
                } else {
                    direct_items.push(cand);
                }
            }
            #[cfg(not(windows))]
            {
                direct_items.push(cand);
            }
        }

        let mut handled_count = 0usize;
        for cand in &direct_items {
            handled_count += 1;
            let pct = (((handled_count as f64) / total_projects as f64) * 100.0).round() as u8;
            update_step_progress(
                Some(pct.min(100)),
                format!(
                    "{} ({}/{})：{}",
                    if lock { "上锁" } else { "解锁" },
                    handled_count,
                    direct_items.len() + elevated_items.len(),
                    cand.name
                ),
            );
            #[cfg(windows)]
            let res = apply_item_direct(&cand.dir, &cand.artifacts, lock, None)
                .map(|()| inspect_project_lock(&cand.dir, &cand.artifacts));
            #[cfg(not(windows))]
            let res = if lock {
                lock_project_artifacts(&cand.dir, &cand.artifacts)
            } else {
                unlock_project_artifacts(&cand.dir, &cand.artifacts)
            };
            match res {
                Ok(st) => {
                    persist_lock_flag(&cand.dir, st.locked);
                    project_lock_states.insert(cand.dir.to_string_lossy().into_owned(), st.locked);
                    processed_projects += 1;
                    processed_files += if lock { st.locked_count } else { st.total_count };
                }
                Err(e) => {
                    let actual = inspect_project_lock(&cand.dir, &cand.artifacts);
                    project_lock_states
                        .insert(cand.dir.to_string_lossy().into_owned(), actual.locked);
                    skipped_projects += 1;
                    push_issue("error", cand.name.clone(), e.to_string());
                }
            }
        }

        #[cfg(windows)]
        if !elevated_items.is_empty() {
            update_step_progress(
                Some(85),
                format!(
                    "检测到 {} 个项目目录所有者非当前用户，正在请求管理员权限统一{}并补齐本机解锁权限…",
                    elevated_items.len(),
                    if lock { "上锁" } else { "解锁" }
                ),
            );
            let req_items: Vec<ElevatedLockItem> = elevated_items
                .iter()
                .map(|c| ElevatedLockItem {
                    id: c.name.clone(),
                    root: c.dir.clone(),
                    artifacts: c.artifacts.clone(),
                })
                .collect();

            match run_elevated_batch(lock, &req_items) {
                Ok(report) => {
                    let mut by_id: BTreeMap<String, ElevatedLockOutcome> = report
                        .outcomes
                        .into_iter()
                        .map(|o| (o.id.clone(), o))
                        .collect();
                    for cand in &elevated_items {
                        let actual = inspect_project_lock(&cand.dir, &cand.artifacts);
                        let outcome = by_id.remove(&cand.name);
                        let succeeded = outcome.as_ref().is_some_and(|o| o.ok)
                            && if lock { actual.locked } else { !actual.locked };
                        project_lock_states
                            .insert(cand.dir.to_string_lossy().into_owned(), actual.locked);
                        if succeeded {
                            persist_lock_flag(&cand.dir, actual.locked);
                            processed_projects += 1;
                            processed_files += if lock {
                                actual.locked_count
                            } else {
                                actual.total_count
                            };
                        } else {
                            skipped_projects += 1;
                            let err_msg = outcome
                                .and_then(|o| o.error)
                                .unwrap_or_else(|| {
                                    "管理员权限执行后校验未生效，目录可能受同步盘驱动限制"
                                        .to_owned()
                                });
                            push_issue("error", cand.name.clone(), err_msg);
                        }
                    }
                }
                Err(e) => {
                    let err_str = e.to_string();
                    for cand in &elevated_items {
                        let actual = inspect_project_lock(&cand.dir, &cand.artifacts);
                        project_lock_states
                            .insert(cand.dir.to_string_lossy().into_owned(), actual.locked);
                        skipped_projects += 1;
                        push_issue("error", cand.name.clone(), err_str.clone());
                    }
                }
            }
        }

        activate_step(2, "正在汇总整库锁定状态…");
        let counts = WorkflowCounts {
            total: processed_projects + skipped_projects,
            processed: processed_projects,
            protected: if lock { processed_files } else { 0 },
            skipped: skipped_projects,
            ..Default::default()
        };
        set_counts(counts.clone());

        let (wf_status, msg) = if skipped_projects == 0 {
            (
                "succeeded",
                if lock {
                    format!(
                        "已完成整库上锁：{processed_projects} 个归档项目共锁定 {processed_files} 个分卷文件（保留完整读取与同步上传权限）"
                    )
                } else {
                    format!(
                        "已完成整库解锁：{processed_projects} 个归档项目共解锁 {processed_files} 个分卷文件，现在可安全迁移整个项目库"
                    )
                },
            )
        } else if processed_projects == 0 {
            (
                "failed",
                if lock {
                    format!(
                        "整库上锁失败：{skipped_projects} 个项目未能设置 NTFS 防删锁（请查看下方明细）"
                    )
                } else {
                    format!(
                        "整库解锁失败：{skipped_projects} 个项目未能解除 NTFS 防删锁（请查看下方明细）"
                    )
                },
            )
        } else {
            (
                "warning",
                if lock {
                    format!(
                        "整库上锁部分完成：{processed_projects} 个项目已锁定（{processed_files} 个分卷），{skipped_projects} 个失败"
                    )
                } else {
                    format!(
                        "整库解锁部分完成：{processed_projects} 个项目已解锁（{processed_files} 个分卷），{skipped_projects} 个失败"
                    )
                },
            )
        };

        let next = if wf_status == "failed" {
            Some(NextActionHint {
                message: "请确认在弹出的 Windows 管理员授权（UAC）窗口中点击「是」，或先将同步盘项目设为「始终保留在此设备上」后重试".to_owned(),
                action: String::new(),
                label: String::new(),
            })
        } else {
            Some(NextActionHint {
                message: if lock {
                    "已成功锁定的归档分卷受 Windows NTFS 防删锁保护；日后如需整体迁移项目库，点「整库批量解锁」即可恢复可移动状态".to_owned()
                } else {
                    "已解锁的项目现在可以安全复制、剪切或迁移；迁移完成后记得重新点「整库批量上锁」".to_owned()
                },
                action: String::new(),
                label: String::new(),
            })
        };
        let snap = finish_workflow(wf_status, &msg, next);
        Ok(json!({
            "message": msg,
            "processedProjects": processed_projects,
            "processedFiles": processed_files,
            "skippedProjects": skipped_projects,
            "projectLockStates": project_lock_states,
            "counts": counts,
            "snapshot": snap,
        }))
    })();

    if let Err(ref e) = run {
        finish_workflow("failed", e.to_string(), None);
    }
    run
}

/// Export a standalone, zero-dependency Windows CMD escape-hatch script (`FileLane-一键解锁归档库.cmd`)
/// so the user can ALWAYS unlock an entire project library even without FileLane installed.
pub fn export_unlock_script(library_root: &Path, destination: &Path) -> Result<Value> {
    if !destination.is_absolute() || !destination.is_dir() {
        return Err("请选择有效的脚本导出目录".into());
    }
    let lib_str = library_root.to_string_lossy().replace('/', "\\");
    let script = format!(
        "@echo off\r\n\
chcp 65001 >nul\r\n\
setlocal enabledelayedexpansion\r\n\
echo ============================================================\r\n\
echo   FileLane 归档防删锁 独立恢复脚本（纯 Windows 原生 icacls）\r\n\
echo ============================================================\r\n\
echo.\r\n\
set \"TARGET=%~1\"\r\n\
if \"%TARGET%\"==\"\" set \"TARGET={lib_str}\"\r\n\
echo 目标项目库目录：\"%TARGET%\"\r\n\
if not exist \"%TARGET%\" (\r\n\
  echo [错误] 找不到目标目录，可将项目库文件夹拖到本脚本图标上运行。\r\n\
  pause\r\n\
  exit /b 1\r\n\
)\r\n\
set \"FAILED=0\"\r\n\
echo 正在解除所有归档分卷与项目目录的 NTFS 防删锁...\r\n\
for /d %%D in (\"%TARGET%\\*\") do (\r\n\
  icacls \"%%~fD\" /remove:d *S-1-1-0 >nul 2>&1\r\n\
  if errorlevel 1 set /a FAILED+=1\r\n\
  for %%F in (\"%%~fD\\*.zpaq\" \"%%~fD\\*_backup.index\" \"%%~fD\\*_backup.txt\") do (\r\n\
    if exist \"%%~fF\" (\r\n\
      icacls \"%%~fF\" /remove:d *S-1-1-0 >nul 2>&1\r\n\
      if errorlevel 1 (\r\n\
        set /a FAILED+=1\r\n\
        echo   [失败] 权限不足: %%~nxD\\%%~nxF\r\n\
      ) else (\r\n\
        echo   已解锁: %%~nxD\\%%~nxF\r\n\
      )\r\n\
    )\r\n\
  )\r\n\
)\r\n\
echo.\r\n\
if %FAILED% GTR 0 (\r\n\
  echo [提示] 有 %FAILED% 项因权限不足未能解锁，请右键本脚本选择「以管理员身份运行」重试。\r\n\
) else (\r\n\
  echo 全部解锁完成！现在你可以自由移动、迁移或整理项目库。\r\n\
)\r\n\
pause\r\n"
    );
    let out_path = destination.join("FileLane-一键解锁归档库.cmd");
    let mut f = fs::File::create(&out_path)?;
    f.write_all(script.as_bytes())?;
    f.sync_all()?;
    Ok(json!({
        "message": format!("已导出独立解锁脚本：{}", out_path.display()),
        "path": out_path,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn ntfs_lock_blocks_delete_write_rename_while_allowing_reads_and_normal_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (supported, _) = is_ntfs_lock_supported(root);
        if !supported {
            return;
        }

        let zpaq = root.join("proj_00000001.zpaq");
        let normal = root.join("工作稿.psd");
        fs::write(&zpaq, b"zpaq-archive-payload").unwrap();
        fs::write(&normal, b"working-file").unwrap();

        // Lock archive artifact
        let st = lock_project_artifacts(root, &[zpaq.clone()]).unwrap();
        assert!(st.locked);
        assert_eq!(st.locked_count, 1);
        assert!(is_dir_locked(root));
        assert!(is_file_locked(&zpaq));

        // 1. Reading archive works seamlessly (sync software / zpaqfranz t / x / mount)!
        assert_eq!(fs::read(&zpaq).unwrap(), b"zpaq-archive-payload");

        // 2. Normal working files in the same project directory remain fully editable & deletable!
        fs::write(&normal, b"edited-working-file").unwrap();
        fs::remove_file(&normal).unwrap();
        assert!(!normal.exists());
        fs::write(root.join("新文件.txt"), b"new").unwrap();

        // 3. External delete, overwrite, and rename on locked `.zpaq` are ALL blocked!
        assert!(fs::remove_file(&zpaq).is_err());
        assert!(fs::write(&zpaq, b"corrupted").is_err());
        assert!(fs::rename(&zpaq, root.join("moved.zpaq")).is_err());
        assert_eq!(fs::read(&zpaq).unwrap(), b"zpaq-archive-payload");

        // 4. Unlock cleanly without UAC -> now deletable!
        let unlocked = unlock_project_artifacts(root, &[zpaq.clone()]).unwrap();
        assert!(!unlocked.locked);
        assert!(!is_dir_locked(root));
        assert!(!is_file_locked(&zpaq));
        fs::remove_file(&zpaq).unwrap();
        assert!(!zpaq.exists());
    }

    #[test]
    #[cfg(windows)]
    fn elevated_manifest_runner_applies_lock_grants_wdac_and_unlocks_unicode_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("20221208【 成研急救版面 全套】");
        fs::create_dir_all(&root).unwrap();
        let zpaq = root.join("20221208【 成研急救版面 全套】.zpaq");
        fs::write(&zpaq, b"payload").unwrap();

        let manifest_path = dir.path().join("manifest.json");
        let result_path = dir.path().join("result.json");
        let manifest = ElevatedLockManifest {
            mode: "lock".to_owned(),
            grant_wdac_sid: current_user_sid(),
            items: vec![ElevatedLockItem {
                id: "proj1".to_owned(),
                root: root.clone(),
                artifacts: vec![zpaq.clone()],
            }],
        };
        fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        execute_elevated_manifest_file(&manifest_path, &result_path).unwrap();

        let report: ElevatedLockReport =
            serde_json::from_slice(&fs::read(&result_path).unwrap()).unwrap();
        assert_eq!(report.outcomes.len(), 1);
        assert!(report.outcomes[0].ok, "{:?}", report.outcomes[0].error);
        assert!(is_dir_locked(&root));
        assert!(is_file_locked(&zpaq));
        assert!(can_write_dac(&root));
        assert!(can_write_dac(&zpaq));

        // Unlock via manifest runner as well
        let unlock_manifest = ElevatedLockManifest {
            mode: "unlock".to_owned(),
            grant_wdac_sid: current_user_sid(),
            items: vec![ElevatedLockItem {
                id: "proj1".to_owned(),
                root: root.clone(),
                artifacts: vec![zpaq.clone()],
            }],
        };
        fs::write(&manifest_path, serde_json::to_vec(&unlock_manifest).unwrap()).unwrap();
        execute_elevated_manifest_file(&manifest_path, &result_path).unwrap();
        let unlock_report: ElevatedLockReport =
            serde_json::from_slice(&fs::read(&result_path).unwrap()).unwrap();
        assert!(unlock_report.outcomes[0].ok);
        assert!(!is_dir_locked(&root));
        assert!(!is_file_locked(&zpaq));
    }

    #[test]
    #[cfg(windows)]
    fn elevated_manifest_rejects_artifacts_outside_project_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        let outside = dir.path().join("outside.zpaq");
        fs::create_dir_all(&root).unwrap();
        fs::write(&outside, b"outside").unwrap();

        let manifest_path = dir.path().join("manifest.json");
        let result_path = dir.path().join("result.json");
        let manifest = ElevatedLockManifest {
            mode: "lock".to_owned(),
            grant_wdac_sid: None,
            items: vec![ElevatedLockItem {
                id: "escape".to_owned(),
                root: root.clone(),
                artifacts: vec![outside.clone()],
            }],
        };
        fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        execute_elevated_manifest_file(&manifest_path, &result_path).unwrap();

        let report: ElevatedLockReport =
            serde_json::from_slice(&fs::read(&result_path).unwrap()).unwrap();
        assert!(!report.outcomes[0].ok);
        assert!(!is_file_locked(&outside));
    }

    #[test]
    #[cfg(windows)]
    fn read_catalog_reconciles_stale_synced_protected_lock_against_local_ntfs_acl() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (supported, _) = is_ntfs_lock_supported(root);
        if !supported {
            return;
        }

        let zpaq = root.join("proj.zpaq");
        fs::write(&zpaq, b"zpaq-payload").unwrap();
        let meta = json!({
            "archive": {
                "mode": "archived",
                "archiveFileName": "proj.zpaq",
                "volumeCount": 1,
                "versions": 1,
                "protectedLock": true
            },
            "groups": []
        });
        store_catalog(root, &meta).unwrap();

        // File is NOT actually locked on this machine yet -> catalog must report false!
        let loaded = read_catalog(root).unwrap();
        assert_eq!(loaded["archive"]["protectedLock"], json!(false));

        // After actually locking on disk -> catalog must report true!
        lock_project_artifacts(root, &[zpaq.clone()]).unwrap();
        let loaded_locked = read_catalog(root).unwrap();
        assert_eq!(loaded_locked["archive"]["protectedLock"], json!(true));

        // Cleanup lock before tempdir drops
        unlock_project_artifacts(root, &[zpaq]).unwrap();
    }

    #[test]
    fn exports_standalone_windows_unlock_script() {
        let dir = tempfile::tempdir().unwrap();
        let res = export_unlock_script(Path::new(r"D:\我的项目库"), dir.path()).unwrap();
        let script_path = PathBuf::from(res["path"].as_str().unwrap());
        assert!(script_path.is_file());
        let content = fs::read_to_string(&script_path).unwrap();
        assert!(content.contains("icacls"));
        assert!(content.contains("*S-1-1-0"));
        assert!(content.contains(r"D:\我的项目库"));
        assert!(content.contains("以管理员身份运行"));
    }
}
