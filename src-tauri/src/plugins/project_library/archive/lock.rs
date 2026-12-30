//! Windows NTFS fine-grained archive protection lock (exact Win32 handle-based ACL editing).
//!
//! Design:
//! - Project directory gets non-inheritable `DENY *S-1-1-0:(DC)` (`FILE_DELETE_CHILD`),
//!   preventing parent permissions from bypassing child file delete protection while keeping
//!   normal working files and subfolders 100% creatable, editable, and deletable.
//! - Archive artifacts (`.zpaq`, `_backup.index`, `_backup.txt`) get
//!   `DENY *S-1-1-0:(DE,WD,AD,WEA,WA)` — blocking delete, rename, overwrite, and truncate
//!   WITHOUT denying `SYNCHRONIZE`, `READ`, or `WRITE_DAC` (owner / explicit change-permissions).
//! - A consented helper may update that exact policy for one operation. It never grants a lasting permission.
//!   Legacy locks without provenance are recognized only by their exact explicit ACE signature.

#[cfg(windows)]
#[path = "lock_acl.rs"]
mod acl;

use super::super::progress::{
    NextActionHint, WorkflowCounts, activate_step, begin_workflow, finish_workflow, push_issue,
    set_counts, update_step_progress,
};
use super::super::scan::scan_lock_projects;
use super::catalog::volumes;
#[cfg(test)]
use super::catalog::{read_catalog, store_catalog};
use super::engine::Result;
#[cfg(windows)]
use super::lock_paths::validate as validate_targets;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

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
    pub unknown: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[cfg(windows)]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ElevatedLockItem {
    id: String,
    root: PathBuf,
    artifacts: Vec<PathBuf>,
}

#[cfg(windows)]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ElevatedLockManifest {
    mode: String,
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

#[cfg(all(windows, test))]
fn run_icacls(args: &[&std::ffi::OsStr]) -> std::io::Result<std::process::Output> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    Command::new("icacls.exe")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x08000000)
        .output()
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
use crate::core::admin_mode::is_process_elevated;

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

        (
            false,
            Some(format!(
                "无法确认此卷支持本地 NTFS 权限，未修改：{}",
                std::io::Error::last_os_error()
            )),
        )
    }
}

#[cfg(all(windows, test))]
fn is_file_locked(path: &Path) -> bool {
    acl::inspect(path, false).unwrap()
}
#[cfg(all(windows, test))]
fn is_dir_locked(path: &Path) -> bool {
    acl::inspect(path, true).unwrap()
}

impl ArchiveLockStatus {
    fn unconfirmed(reason: impl ToString) -> Self {
        Self {
            supported: true,
            locked: false,
            locked_count: 0,
            total_count: 0,
            partial: false,
            unknown: true,
            reason: Some(reason.to_string()),
        }
    }
    fn confirmed(&self) -> Option<bool> {
        if self.supported && !self.unknown && !self.partial && self.total_count > 0 {
            Some(self.locked)
        } else {
            None
        }
    }
    fn verify(self, lock: bool) -> Result<Self> {
        if self.confirmed() == Some(lock) {
            Ok(self)
        } else {
            Err(format!(
                "{}未能完整核验：{}",
                if lock { "上锁" } else { "解锁" },
                self.reason.as_deref().unwrap_or("实际权限与请求不符")
            )
            .into())
        }
    }
}
#[cfg(all(windows,test))]
pub(super) fn set_journal_fixture_lock(root: &Path, files: &[PathBuf], on: bool) -> Result<()> {
    // Called only with a tempfile::TempDir by the non-elevating journal integration test.
    apply_item_direct(root,files,on)
}

// Read-only ACL preflight for a verified journal. A partly published archive can
// legitimately have a temporarily absent index; never infer ACL status from catalog counts.
pub(super) fn verify_journal_objects_unlocked(root: &Path, files: &[PathBuf]) -> Result<()> {
    super::lock_paths::check_root(root)?;
    #[cfg(windows)]
    {
        let (supported, reason) = is_ntfs_lock_supported(root);
        if !supported { return Err(reason.unwrap_or_else(|| "无法核实本地权限".into()).into()); }
        if acl::inspect(root,true)? || acl::inspect(&root.join(".filelane"),true)? {
            return Err("项目目录有防删保护，未写入".into());
        }
        for path in files {
            if path.parent()!=Some(root) && path != &root.join(".filelane/archive.json") {
                return Err("提交目标不属于项目归档".into());
            }
            if acl::inspect(path, false)? {return Err("归档文件有防删保护，未写入".into());}
        }
    }
    #[cfg(not(windows))] let _ = files;
    Ok(())
}

pub fn inspect_project_lock(root: &Path, artifacts: &[PathBuf]) -> ArchiveLockStatus {
    let (supported, reason) = is_ntfs_lock_supported(root);
    let mut st = ArchiveLockStatus {
        supported,
        locked: false,
        locked_count: 0,
        total_count: artifacts.len(),
        partial: false,
        unknown: !supported,
        reason,
    };
    if !supported {
        return st;
    }
    #[cfg(windows)]
    if !artifacts.is_empty()
        && let Err(e) = validate_targets(root, artifacts)
    {
        st.unknown = true;
        st.reason = Some(e.to_string());
        return st;
    }
    #[cfg(windows)]
    {
        let directory = acl::inspect(root, true);
        let mut first_error = directory.as_ref().err().map(ToString::to_string);
        for artifact in artifacts {
            match acl::inspect(artifact, false) {
                Ok(true) => st.locked_count += 1,
                Ok(false) => {}
                Err(e) => {
                    first_error.get_or_insert_with(|| e.to_string());
                }
            }
        }
        st.unknown = first_error.is_some();
        let dir_locked = directory.unwrap_or(false);
        st.locked =
            !st.unknown && !artifacts.is_empty() && dir_locked && st.locked_count == st.total_count;
        st.partial = !st.locked && (dir_locked || st.locked_count > 0);
        st.reason = first_error.or_else(|| {
            st.partial.then(|| {
                format!(
                    "目录锁{}，{} / {} 个分卷带防删锁，不能视作已完整上锁或解锁",
                    if dir_locked { "已设置" } else { "未设置" },
                    st.locked_count,
                    st.total_count
                )
            })
        });
    }
    st
}

#[cfg(windows)]
fn apply_item_direct(root: &Path, artifacts: &[PathBuf], lock: bool) -> Result<()> {
    validate_targets(root, artifacts)?;
    // Fail before writing the first ACL if a project is incomplete or policy ambiguous.
    acl::inspect(root, true)?;
    for file in artifacts {
        acl::inspect(file, false)?;
    }
    if lock {
        acl::change(root, true, true)?;
    }
    for file in artifacts {
        acl::change(file, false, lock)?;
    }
    if !lock {
        acl::change(root, true, false)?;
    }
    inspect_project_lock(root, artifacts).verify(lock)?;
    Ok(())
}

#[cfg(windows)]
fn item_needs_elevation(root: &Path, artifacts: &[PathBuf], lock: bool) -> bool {
    std::iter::once((root, true))
        .chain(artifacts.iter().map(|p| (p.as_path(), false)))
        .any(|(p, dir)| acl::inspect(p, dir).ok() != Some(lock) && !can_write_dac(p))
}

#[cfg(windows)]
fn execute_elevated_manifest_file(manifest_path: &Path, result_path: &Path) -> Result<()> {
    use std::{
        io::{Seek, SeekFrom},
        os::windows::fs::OpenOptionsExt,
    };
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let dir = manifest_path.parent().ok_or("无效的管理员请求路径")?;
    if !dir.is_absolute()
        || dir.parent().map(Path::canonicalize).transpose()?
            != Some(std::env::temp_dir().canonicalize()?)
        || !dir
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.starts_with("filelane-lock-"))
        || manifest_path != dir.join("request.json")
        || result_path != dir.join("result.json")
    {
        return Err("拒绝写入非本次专用临时目录或任意结果路径".into());
    }
    super::lock_paths::check_root(dir)?;
    crate::core::fs_walk::check_library_path(manifest_path)?;
    let manifest: ElevatedLockManifest = serde_json::from_slice(&fs::read(manifest_path)?)?;
    let mut result = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .share_mode(FILE_SHARE_READ)
        .open(result_path)?;
    let mut publish = |bytes: &[u8]| -> Result<()> {
        result.seek(SeekFrom::Start(0))?;
        result.write_all(bytes)?;
        result.set_len(bytes.len() as u64)?;
        result.flush()?;
        Ok(())
    };
    if manifest.items.is_empty() {
        return Err("空的管理员任务，未修改文件".into());
    }
    let mut seen = std::collections::BTreeSet::new();
    let parent = manifest.items[0].root.parent();
    if manifest
        .items
        .iter()
        .any(|i| i.root.parent() != parent || !seen.insert(i.id.clone()))
    {
        return Err("项目重复或不属于同一次项目库操作".into());
    }
    let lock = match manifest.mode.as_str() {
        "lock" => true,
        "unlock" => false,
        other => return Err(format!("不支持的提权操作模式：{other}").into()),
    };
    let mut outcomes = Vec::with_capacity(manifest.items.len());
    for (index, item) in manifest.items.iter().enumerate() {
        // While running, the result contains the current zero-based project index.
        // Only after process exit does the caller consume the final JSON report.
        publish(index.to_string().as_bytes())?;
        match apply_item_direct(&item.root, &item.artifacts, lock) {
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
    publish(&data)?;
    Ok(())
}

/// Entrypoint invoked by `main.rs` when launched with `--elevated-ntfs-lock <manifest> <result>`.
#[cfg(windows)]
pub fn try_run_elevated_cli() -> Option<i32> {
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    if args.len() == 4 && args[1] == std::ffi::OsStr::new(ELEVATED_CLI_FLAG) {
        let manifest_path = PathBuf::from(&args[2]);
        let result_path = PathBuf::from(&args[3]);
        return Some(
            match execute_elevated_manifest_file(&manifest_path, &result_path) {
                Ok(()) => 0,
                Err(_) => 1,
            },
        );
    }
    None
}

#[cfg(windows)]
fn run_elevated_batch(
    lock: bool,
    items: &[ElevatedLockItem],
    on_progress: impl FnMut(usize, u64),
) -> Result<ElevatedLockReport> {
    if cfg!(test) {
        return Err("测试环境不触发 UAC 提权弹窗".into());
    }
    if is_process_elevated() {
        return Err("当前进程已处于管理员权限，但仍无法修改目标目录 NTFS 权限".into());
    }
    launch_elevated_batch(&std::env::current_exe()?, lock, items, on_progress)
}

#[cfg(windows)]
fn launch_elevated_batch(
    exe: &Path,
    lock: bool,
    items: &[ElevatedLockItem],
    mut on_progress: impl FnMut(usize, u64),
) -> Result<ElevatedLockReport> {
    use std::mem::size_of;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::time::Instant;
    use windows_sys::Win32::Foundation::{
        ERROR_CANCELLED, GetLastError, RPC_E_CHANGED_MODE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{
        SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
        ShellExecuteExW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let temp_dir = tempfile::Builder::new()
        .prefix("filelane-lock-")
        .tempdir()?;
    let manifest_path = temp_dir.path().join("request.json");
    let result_path = temp_dir.path().join("result.json");

    let manifest = ElevatedLockManifest {
        mode: if lock { "lock" } else { "unlock" }.to_owned(),
        items: items.to_vec(),
    };
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    // Keep both the request and its directory pinned during the consent/execute cycle.
    let _dir_guard = fs::OpenOptions::new()
        .access_mode(0)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(temp_dir.path())?;
    let mut request_guard = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(FILE_SHARE_READ)
        .open(&manifest_path)?;
    request_guard.write_all(&serde_json::to_vec(&manifest)?)?;
    request_guard.flush()?;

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
    // Tokio's blocking worker has no Shell message loop.
    sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    sei.lpVerb = verb.as_ptr();
    sei.lpFile = file.as_ptr();
    sei.lpParameters = params.as_ptr();
    sei.nShow = SW_HIDE;

    let flags = (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32;
    let hr = unsafe { CoInitializeEx(std::ptr::null(), flags) };
    if hr < 0 && hr != RPC_E_CHANGED_MODE {
        return Err(format!("无法初始化 Windows 管理员授权组件（{hr:#x}）").into());
    }
    let ok = unsafe { ShellExecuteExW(&mut sei) };
    let code = unsafe { GetLastError() };
    if hr >= 0 {
        unsafe { CoUninitialize() };
    }
    if ok == 0 {
        if code == ERROR_CANCELLED {
            return Err("已取消管理员授权，未修改需要授权的项目".into());
        }
        return Err(format!("无法请求管理员权限执行 NTFS 权限设置（错误码 {code}）").into());
    }

    let handle = sei.hProcess;
    if handle.is_null() {
        return Err("Windows 未返回管理员进程句柄，无法确认上锁或解锁结果".into());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(handle) };
    let started = Instant::now();
    let mut index = 0;
    on_progress(index, 0);
    loop {
        match unsafe { WaitForSingleObject(process.as_raw_handle(), 1000) } {
            WAIT_OBJECT_0 => break,
            WAIT_TIMEOUT => {
                let elapsed = started.elapsed().as_secs();
                if let Ok(value) = fs::read_to_string(&result_path)
                    && let Ok(current) = value.parse::<usize>()
                    && current < items.len()
                {
                    index = current;
                }
                // Continue waiting without killing or launching another helper. A slow provider
                // may still commit after a timeout; absence of a report is not proof of no changes.
                on_progress(index, elapsed);
            }
            _ => {
                return Err(
                    format!("等待管理员进程失败：{}", std::io::Error::last_os_error()).into(),
                );
            }
        }
    }
    let mut exit_code = 0;
    if unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut exit_code) } == 0 {
        return Err(format!(
            "无法读取管理员进程退出码：{}",
            std::io::Error::last_os_error()
        )
        .into());
    }
    if exit_code != 0 {
        return Err(
            format!("管理员进程异常退出（退出码 {exit_code}），请检查归档权限和临时目录").into(),
        );
    }
    let data = fs::read(&result_path).map_err(|e| format!("管理员进程未返回执行结果：{e}"))?;
    let report: ElevatedLockReport =
        serde_json::from_slice(&data).map_err(|e| format!("无法读取管理员进程的执行结果：{e}"))?;
    let expected = items
        .iter()
        .map(|i| &i.id)
        .collect::<std::collections::BTreeSet<_>>();
    let returned = report
        .outcomes
        .iter()
        .map(|i| &i.id)
        .collect::<std::collections::BTreeSet<_>>();
    if expected != returned || returned.len() != report.outcomes.len() {
        return Err("管理员报告缺项或重复，结果尚未完整核验".into());
    }
    Ok(report)
}

/// Apply NTFS delete/write protection lock to a project's archive artifacts while keeping
/// full read access (so sync tools and zpaqfranz verification/mounting keep working).
pub fn lock_project_artifacts(root: &Path, artifacts: &[PathBuf]) -> Result<ArchiveLockStatus> {
    set_project_protection(root, artifacts, true, |_, _| {})
}

pub fn unlock_project_artifacts(root: &Path, artifacts: &[PathBuf]) -> Result<ArchiveLockStatus> {
    set_project_protection(root, artifacts, false, |_, _| {})
}

fn set_project_protection(
    root: &Path,
    artifacts: &[PathBuf],
    lock: bool,
    mut progress: impl FnMut(&str, u64),
) -> Result<ArchiveLockStatus> {
    let (supported, reason) = is_ntfs_lock_supported(root);
    if !supported {
        return Err(reason
            .unwrap_or_else(|| "此磁盘不支持 NTFS 权限".into())
            .into());
    }
    if artifacts.is_empty() {
        return Err("没有可处理的归档分卷，未修改权限".into());
    }
    #[cfg(windows)]
    {
        validate_targets(root, artifacts)?;
        if item_needs_elevation(root, artifacts, lock) && !is_process_elevated() && !cfg!(test) {
            let id = root.to_string_lossy().into_owned();
            let item = ElevatedLockItem {
                id: id.clone(),
                root: root.into(),
                artifacts: artifacts.to_vec(),
            };
            progress(
                "正在请求 Windows 管理员授权；收到系统确认后将核验实际权限",
                0,
            );
            let report = run_elevated_batch(lock, &[item], |_, sec| {
                progress(
                    if sec == 0 {
                        "Windows 已启动管理员进程，正在等待项目回执"
                    } else {
                        "管理员进程正在处理此项目"
                    },
                    sec,
                )
            })?;
            match report.outcomes.as_slice() {
                [out] if out.id == id && out.ok => {}
                [out] if out.id == id => {
                    return Err(out
                        .error
                        .clone()
                        .unwrap_or_else(|| "管理员进程未成功处理该项目".into())
                        .into());
                }
                _ => return Err("管理员报告不完整，不能确认操作成功".into()),
            }
        } else {
            apply_item_direct(root, artifacts, lock)?;
        }
    }
    inspect_project_lock(root, artifacts).verify(lock)
}

/// Persist `archive.protectedLock` flag into `.filelane/archive.json` if archived.
pub fn persist_lock_flag(root: &Path, locked: bool) -> Result<()> {
    super::catalog::store_lock_flag(root, locked)
        .map_err(|e| format!("NTFS 权限已经核验，但项目清单未能保存：{e}").into())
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
        let (_, artifacts) = volumes(root, archive_name)?;
        let status = inspect_project_lock(root, &artifacts);
        if status.supported && status.unknown {
            return Err(status
                .reason
                .unwrap_or_else(|| "无法确认归档锁状态".into())
                .into());
        }
        let was_locked = status.locked || status.partial;
        if was_locked {
            unlock_project_artifacts(root, &artifacts)?;
        } else if force_unlock && status.supported && !artifacts.is_empty() {
            unlock_project_artifacts(root, &artifacts)?;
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
            let _ = persist_lock_flag(&self.root, status.locked);
        }
    }
}

/// Lock or unlock a single project explicitly (called from UI action `lock` / `unlock`).
static USER_LOCK_ACTION: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub fn execute_project_lock(root: &Path, lock: bool, persist: bool) -> Result<Value> {
    let _action = USER_LOCK_ACTION
        .try_lock()
        .map_err(|_| "另一个项目或整库锁操作正在执行，请等待结果")?;
    let name = root.file_name().unwrap_or_default().to_string_lossy();
    begin_workflow(
        if lock { "lock" } else { "unlock" },
        if lock { "项目上锁" } else { "项目解锁" },
        &name,
        &root.to_string_lossy(),
        &[
            ("apply", "核验归档并调整权限"),
            ("verify", "保存已确认的结果"),
        ],
    );
    let result = (|| -> Result<Value> {
        activate_step(0, "正在核验当前项目的归档与 NTFS 权限…");
        super::lock_paths::check_root(root)?;
        let meta = super::lock_paths::catalog_for_lock(root)?;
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
        let status = set_project_protection(root, &artifacts, lock, |phase, secs| {
            if secs == 0 {
                activate_step(0, phase);
            } else {
                let hint = if secs >= 60 {
                    "；仍在等待实际权限结果，请勿重复操作"
                } else {
                    ""
                };
                update_step_progress(None, format!("{phase} · {secs} 秒{hint}"));
            }
        })?;
        activate_step(1, "正在保存已核验的锁状态…");
        if persist { persist_lock_flag(root, status.locked)?; }
        Ok(json!({
            "message": if lock {
                format!("已核验：项目目录与 {} 个归档分卷已设置 FileLane 防删锁", status.locked_count)
            } else {
                format!("已核验：项目目录与 {} 个归档分卷已解除 FileLane 防删锁；其他 Windows 或同步盘限制仍适用", status.total_count)
            },
            "lockStatus": status,
        }))
    })();
    match result {
        Ok(mut value) => {
            let snap = finish_workflow(
                "succeeded",
                value["message"].as_str().unwrap_or_default(),
                None,
            );
            value["snapshot"] = json!(snap);
            Ok(value)
        }
        Err(e) => {
            push_issue("error", &*name, e.to_string());
            finish_workflow("failed", e.to_string(), None);
            Err(e)
        }
    }
}

/// Batch lock or unlock EVERY archived project inside a library root (designed for migrating
/// an entire project library to a new drive/NAS, or re-arming protection after migration).
pub fn execute_library_batch_lock(library_root: &Path, lock: bool, persist: bool) -> Result<Value> {
    let save_flag = |dir: &Path, locked| -> Result<()> {
        if persist && super::conflicts::names(dir, &super::lock_paths::catalog_for_lock(dir)?)?.is_empty() {
            persist_lock_flag(dir, locked)?;
        }
        Ok(())
    };
    let _action = USER_LOCK_ACTION
        .try_lock()
        .map_err(|_| "另一个项目或整库锁操作正在执行，请等待结果")?;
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
        super::lock_paths::check_root(library_root)?;
        let project_names = scan_lock_projects(library_root)?;
        let base_path = library_root;
        activate_step(1, format!("正在处理 {} 个项目目录…", project_names.len()));
        let mut processed_projects = 0usize;
        let mut processed_files = 0usize;
        let mut skipped_projects = 0usize;
        let mut project_lock_statuses: BTreeMap<String, ArchiveLockStatus> = BTreeMap::new();

        // Archive writes (pack/append/etc.) already use these same per-project guards.
        // Never block while owning a library guard: skip a busy child with an explicit issue.
        let child_locks: Vec<_> = project_names
            .iter()
            .map(|(name, _)| super::tx::project_lock(&base_path.join(name)))
            .collect();
        struct BatchCandidate<'a> {
            _guard: std::sync::RwLockWriteGuard<'a, ()>,
            name: String,
            dir: PathBuf,
            artifacts: Vec<PathBuf>,
        }
        let mut direct_items: Vec<BatchCandidate> = Vec::new();
        let mut elevated_items: Vec<BatchCandidate> = Vec::new();

        for ((p_name, entry_result), child_lock) in project_names.iter().zip(&child_locks) {
            let p_name = p_name.as_str();
            if let Err(e) = entry_result {
                project_lock_statuses.insert(
                    base_path.join(p_name).to_string_lossy().into_owned(),
                    ArchiveLockStatus::unconfirmed(e),
                );
                skipped_projects += 1;
                push_issue("error", p_name, e.to_string());
                continue;
            }
            let project_dir = base_path.join(p_name);
            let Ok(guard) = child_lock.try_write() else {
                let reason = "该项目正在执行其他归档操作；未修改，待完成后重试";
                skipped_projects += 1;
                project_lock_statuses.insert(
                    project_dir.to_string_lossy().into_owned(),
                    ArchiveLockStatus::unconfirmed(reason),
                );
                push_issue("error", p_name, reason);
                continue;
            };
            let meta = match super::lock_paths::catalog_for_lock(&project_dir) {
                Ok(m) => m,
                Err(e) => {
                    skipped_projects += 1;
                    project_lock_statuses.insert(
                        project_dir.to_string_lossy().into_owned(),
                        ArchiveLockStatus::unconfirmed(&e),
                    );
                    push_issue(
                        "error",
                        p_name.to_owned(),
                        format!("读取清单失败已跳过：{e}"),
                    );
                    continue;
                }
            };
            if lock && let Err(e) = super::conflicts::require_clear(&project_dir, &meta) {
                skipped_projects += 1;
                project_lock_statuses.insert(
                    project_dir.to_string_lossy().into_owned(),
                    ArchiveLockStatus::unconfirmed(&e),
                );
                push_issue("conflict", p_name, e.to_string());
                continue;
            }
            let archive_name = meta["archive"]["archiveFileName"]
                .as_str()
                .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{p_name}.zpaq"));
            let (_, artifacts) = match volumes(&project_dir, &archive_name) {
                Ok(v) => v,
                Err(e) => {
                    skipped_projects += 1;
                    project_lock_statuses.insert(
                        project_dir.to_string_lossy().into_owned(),
                        ArchiveLockStatus::unconfirmed(&e),
                    );
                    push_issue("error", p_name, format!("无法列出归档分卷：{e}"));
                    continue;
                }
            };
            if artifacts.is_empty() {
                if meta["archive"]["mode"] == "archived" {
                    skipped_projects += 1;
                    project_lock_statuses.insert(
                        project_dir.to_string_lossy().into_owned(),
                        ArchiveLockStatus::unconfirmed("已归档项目未找到分卷"),
                    );
                    push_issue("error", p_name, "未找到归档分卷，请检查同步状态");
                }
                continue;
            }
            #[cfg(windows)]
            if let Err(e) = validate_targets(&project_dir, &artifacts) {
                project_lock_statuses.insert(
                    project_dir.to_string_lossy().into_owned(),
                    ArchiveLockStatus::unconfirmed(&e),
                );
                skipped_projects += 1;
                push_issue("error", p_name, e.to_string());
                continue;
            }
            let cand = BatchCandidate {
                _guard: guard,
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

        let direct_count = direct_items.len();
        let total = direct_count + elevated_items.len();
        let percent = |done: usize| (done * 100 / total.max(1)) as u8;
        let action = if lock { "上锁" } else { "解锁" };
        for (index, cand) in direct_items.drain(..).enumerate() {
            update_step_progress(
                Some(percent(index)),
                format!("{action} ({}/{total})：{}", index + 1, cand.name),
            );
            #[cfg(windows)]
            let res = apply_item_direct(&cand.dir, &cand.artifacts, lock);
            #[cfg(not(windows))]
            let res = if lock {
                lock_project_artifacts(&cand.dir, &cand.artifacts)
            } else {
                unlock_project_artifacts(&cand.dir, &cand.artifacts)
            };
            let actual = inspect_project_lock(&cand.dir, &cand.artifacts);
            let confirmed = res
                .and_then(|_| actual.clone().verify(lock))
                .and_then(|_| save_flag(&cand.dir, actual.locked));
            let n = actual.total_count;
            project_lock_statuses.insert(cand.dir.to_string_lossy().into_owned(), actual);
            match confirmed {
                Ok(()) => {
                    processed_projects += 1;
                    processed_files += n;
                }
                Err(e) => {
                    skipped_projects += 1;
                    push_issue("error", &cand.name, e.to_string());
                }
            }
        }

        let mut elevation_error: Option<String> = None;
        #[cfg(windows)]
        if !elevated_items.is_empty() {
            // A phase change must bypass the throttling used for per-project updates.
            activate_step(
                1,
                format!(
                    "{} 个项目需要管理员权限才能{action}。正在请求授权，如 Windows 弹出确认窗口，请选择「是」。",
                    elevated_items.len(),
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

            let result = run_elevated_batch(lock, &req_items, |index, seconds| {
                let done = direct_count + index;
                let message = format!(
                    "管理员进程正在{action} ({}/{total})：{} · 已用 {seconds} 秒",
                    done + 1,
                    req_items[index].id
                );
                let message = if seconds == 0 {
                    format!(
                        "Windows 已启动管理员进程，等待首个项目的回执（共 {} 项）",
                        req_items.len()
                    )
                } else if seconds >= 60 {
                    format!("{message}；仍在等待核验，请勿重复提交")
                } else {
                    message
                };
                if seconds == 0 {
                    activate_step(1, &message);
                }
                update_step_progress(Some(percent(done)), message);
            });
            match result {
                Ok(report) => {
                    activate_step(1, "管理员进程已完成，正在核对各项目的实际权限…");
                    let mut by_id: BTreeMap<String, ElevatedLockOutcome> = report
                        .outcomes
                        .into_iter()
                        .map(|o| (o.id.clone(), o))
                        .collect();
                    for (index, cand) in elevated_items.iter().enumerate() {
                        update_step_progress(
                            Some(100),
                            format!(
                                "核对{action}结果 ({}/{})：{}",
                                index + 1,
                                elevated_items.len(),
                                cand.name
                            ),
                        );
                        let actual = inspect_project_lock(&cand.dir, &cand.artifacts);
                        let outcome = by_id.remove(&cand.name);
                        let confirmed = match outcome {
                            Some(o) if o.ok => actual
                                .clone()
                                .verify(lock)
                                .and_then(|_| save_flag(&cand.dir, actual.locked)),
                            other => Err(other
                                .and_then(|o| o.error)
                                .unwrap_or_else(|| "管理员报告不完整，未能确认此项目".into())
                                .into()),
                        };
                        let n = actual.total_count;
                        project_lock_statuses
                            .insert(cand.dir.to_string_lossy().into_owned(), actual);
                        match confirmed {
                            Ok(()) => {
                                processed_projects += 1;
                                processed_files += n;
                            }
                            Err(e) => {
                                skipped_projects += 1;
                                push_issue("error", &cand.name, e.to_string());
                            }
                        }
                    }
                }
                Err(e) => {
                    let err_str = e.to_string();
                    activate_step(1, &err_str);
                    elevation_error = Some(err_str.clone());
                    for cand in &elevated_items {
                        let actual = inspect_project_lock(&cand.dir, &cand.artifacts);
                        project_lock_statuses
                            .insert(cand.dir.to_string_lossy().into_owned(), actual);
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

        let (wf_status, msg) = if processed_projects == 0 && skipped_projects == 0 {
            (
                "warning",
                format!("未找到可{action}的归档分卷，请检查项目库路径和同步状态"),
            )
        } else if skipped_projects == 0 {
            (
                "succeeded",
                if lock {
                    format!(
                        "已完成整库上锁：{processed_projects} 个归档项目共锁定 {processed_files} 个分卷文件（已核验各项目目录和分卷的 FileLane 防删锁）"
                    )
                } else {
                    format!(
                        "已完成整库解锁：{processed_projects} 个归档项目共解锁 {processed_files} 个分卷文件，已核验 FileLane 防删锁解除；其他 Windows 或同步盘限制仍适用"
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

        let msg = match elevation_error {
            Some(error) => format!("{msg} · {error}"),
            None => msg,
        };
        let next = if wf_status == "warning" && skipped_projects == 0 {
            None
        } else if wf_status != "succeeded" {
            Some(NextActionHint {
                message: "请查看失败明细，确认项目文件在本机可用且有权限修改，处理后重试。"
                    .to_owned(),
                action: String::new(),
                label: String::new(),
            })
        } else {
            Some(NextActionHint {
                message: if lock {
                    "已核验 FileLane 防删锁。计划迁移时可点「整库批量解锁」；同步状态和其他权限需要单独确认。".to_owned()
                } else {
                    "已解除 FileLane 防删锁。迁移前仍需确认同步完成、源目录可用、目标目录可写。"
                        .to_owned()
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
            "projectLockStates": project_lock_statuses.iter().filter_map(|(p,s)|s.confirmed().map(|b|(p,b))).collect::<BTreeMap<_,_>>(),
            "projectLockStatuses": project_lock_statuses,
            "counts": counts,
            "snapshot": snap,
        }))
    })();

    if let Err(ref e) = run {
        finish_workflow("failed", e.to_string(), None);
    }
    run
}

#[path = "unlock_export.rs"]
mod unlock_export;

/// Export a standalone Windows recovery script, conservatively preserving ambiguous ACLs.
pub fn export_unlock_script(library_root: &Path, destination: &Path) -> Result<Value> {
    unlock_export::export_unlock_script(library_root, destination)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a freshly built debug filelane.exe and requests real Windows elevation"]
    fn elevated_batch_smoke() {
        let exe = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/debug/filelane.exe");
        let dir = tempfile::tempdir().unwrap();
        let items: Vec<_> = (0..12)
            .map(|i| {
                let id = format!("模拟项目 {i}");
                let root = dir.path().join(&id);
                fs::create_dir(&root).unwrap();
                let artifact = root.join(format!("{id}.zpaq"));
                fs::write(&artifact, b"test").unwrap();
                ElevatedLockItem {
                    id,
                    root,
                    artifacts: vec![artifact],
                }
            })
            .collect();
        let mut updates = Vec::new();
        let report = launch_elevated_batch(&exe, true, &items, |i, secs| {
            updates.push((i, secs));
        })
        .unwrap();
        eprintln!("Admin helper progress: {updates:?}");
        assert_eq!(updates.first(), Some(&(0, 0)));
        assert_eq!(report.outcomes.len(), items.len());
        for (item, outcome) in items.iter().zip(report.outcomes) {
            assert!(outcome.ok, "{:?}", outcome.error);
            assert!(is_file_locked(&item.artifacts[0]));
            apply_item_direct(&item.root, &item.artifacts, false).unwrap();
            assert!(!is_file_locked(&item.artifacts[0]));
        }
        dir.close().unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn ntfs_lock_blocks_delete_write_rename_while_allowing_reads_and_normal_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (supported, _) = is_ntfs_lock_supported(root);
        if !supported {
            return;
        }

        let zpaq = root.join(format!(
            "{}_00000001.zpaq",
            root.file_name().unwrap().to_string_lossy()
        ));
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
    fn elevated_manifest_runner_applies_lock_and_unlocks_unicode_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("20221208【 成研急救版面 全套】");
        fs::create_dir_all(&root).unwrap();
        let zpaq = root.join("20221208【 成研急救版面 全套】.zpaq");
        fs::write(&zpaq, b"payload").unwrap();

        let ipc = tempfile::Builder::new()
            .prefix("filelane-lock-")
            .tempdir()
            .unwrap();
        let manifest_path = ipc.path().join("request.json");
        let result_path = ipc.path().join("result.json");
        let manifest = ElevatedLockManifest {
            mode: "lock".to_owned(),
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
            items: vec![ElevatedLockItem {
                id: "proj1".to_owned(),
                root: root.clone(),
                artifacts: vec![zpaq.clone()],
            }],
        };
        fs::write(
            &manifest_path,
            serde_json::to_vec(&unlock_manifest).unwrap(),
        )
        .unwrap();
        fs::remove_file(&result_path).unwrap(); // next synthetic invocation creates its own result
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

        let ipc = tempfile::Builder::new()
            .prefix("filelane-lock-")
            .tempdir()
            .unwrap();
        let manifest_path = ipc.path().join("request.json");
        let result_path = ipc.path().join("result.json");
        let manifest = ElevatedLockManifest {
            mode: "lock".to_owned(),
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
    #[cfg(windows)]
    fn root_and_artifacts_must_agree_and_unreadable_is_not_unlocked() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let f = root.join(format!(
            "{}.zpaq",
            root.file_name().unwrap().to_string_lossy()
        ));
        fs::write(&f, b"fixture").unwrap();
        acl::change(root, true, true).unwrap();
        let root_only = inspect_project_lock(root, std::slice::from_ref(&f));
        assert!(root_only.partial && !root_only.unknown && root_only.confirmed().is_none());
        acl::change(root, true, false).unwrap();
        acl::change(&f, false, true).unwrap();
        let file_only = inspect_project_lock(root, std::slice::from_ref(&f));
        assert_eq!(file_only.locked_count, 1);
        assert!(file_only.partial && !file_only.locked && file_only.confirmed().is_none());
        acl::change(&f, false, false).unwrap();
        fs::remove_file(&f).unwrap();
        let unknown = inspect_project_lock(root, &[f]);
        assert!(unknown.unknown && unknown.verify(false).is_err());
    }

    #[test]
    #[cfg(windows)]
    fn unrelated_or_overlapping_policy_is_not_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let f = root.join(format!(
            "{}.zpaq",
            root.file_name().unwrap().to_string_lossy()
        ));
        fs::write(&f, b"fixture").unwrap();
        // The pre-existing policy denies write-attributes only. It must survive unlock,
        // and must not be silently collapsed/expanded into FileLane's own signature.
        let out = run_icacls(&[f.as_os_str(), "/deny".as_ref(), "*S-1-1-0:(WA)".as_ref()]).unwrap();
        assert!(out.status.success(), "{out:?}");
        let before = run_icacls(&[f.as_os_str()]).unwrap().stdout;
        assert!(unlock_project_artifacts(root, std::slice::from_ref(&f)).is_err());
        assert!(lock_project_artifacts(root, std::slice::from_ref(&f)).is_err());
        assert_eq!(before, run_icacls(&[f.as_os_str()]).unwrap().stdout);
        assert!(!is_dir_locked(root));
    }

    #[test]
    #[cfg(windows)]
    fn batch_empty_and_partial_unlock_report_only_verified_projects() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let empty = execute_library_batch_lock(root, false, true).unwrap();
        assert_eq!(empty["snapshot"]["status"], "warning");
        assert_eq!(empty["processedProjects"], 0);
        let mut good = None;
        for name in ["A", "B"] {
            let project = root.join(name);
            fs::create_dir(&project).unwrap();
            let f = project.join(format!("{name}.zpaq"));
            fs::write(&f, b"temporary test volume").unwrap();
            if name == "A" {
                lock_project_artifacts(&project, std::slice::from_ref(&f)).unwrap();
                good = Some((project, f));
            } else {
                let out = run_icacls(&[f.as_os_str(), "/deny".as_ref(), "*S-1-1-0:(WA)".as_ref()])
                    .unwrap();
                assert!(out.status.success(), "{out:?}");
            }
        }
        let report = execute_library_batch_lock(root, false, true).unwrap();
        assert_eq!(report["snapshot"]["status"], "warning", "{report}");
        assert_eq!(report["processedProjects"], 1);
        assert_eq!(report["skippedProjects"], 1);
        let (p, f) = good.unwrap();
        assert_eq!(report["projectLockStates"][p.to_str().unwrap()], false);
        assert!(
            report["projectLockStates"]
                .get(root.join("B").to_str().unwrap())
                .is_none()
        );
        assert_eq!(
            report["projectLockStatuses"][root.join("B").to_str().unwrap()]["unknown"],
            true
        );
        assert_eq!(inspect_project_lock(&p, &[f]).confirmed(), Some(false));
    }

    #[test]
    #[cfg(windows)]
    fn denied_metadata_replace_does_not_turn_a_verified_acl_into_success() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("同步盘模拟");
        fs::create_dir(&root).unwrap();
        let f = root.join("模拟.zpaq");
        fs::write(&f, b"archive").unwrap();
        store_catalog(&root,&json!({"archive":{"mode":"archived","archiveFileName":"模拟.zpaq","volumeCount":1,"protectedLock":false},"groups":[]})).unwrap();
        // Sharing denial is real Win32 behavior (no real sync provider or account needed).
        let reader = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(root.join(".filelane/archive.json"))
            .unwrap();
        let result = execute_library_batch_lock(dir.path(), true, true).unwrap();
        drop(reader);
        assert_eq!(result["snapshot"]["status"], "failed", "{result}");
        assert_eq!(result["processedProjects"], 0);
        assert_eq!(result["skippedProjects"], 1);
        assert_eq!(result["projectLockStates"][root.to_str().unwrap()], true);
        assert_eq!(
            inspect_project_lock(&root, std::slice::from_ref(&f)).confirmed(),
            Some(true)
        );
        unlock_project_artifacts(&root, &[f]).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn legacy_icacls_lock_is_recognized_and_unrelated_deny_survives_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("legacy");
        fs::create_dir(&root).unwrap();
        let f = root.join("legacy.zpaq");
        fs::write(&f, b"synthetic").unwrap();
        let install = |p: &Path, spec: &str| {
            let out = run_icacls(&[p.as_os_str(), "/deny".as_ref(), spec.as_ref()]).unwrap();
            assert!(out.status.success(), "{out:?}");
        };
        // The two icacls commands are exactly those used on existing libraries by legacy FileLane.
        install(&root, "*S-1-1-0:(DC)");
        install(&f, "*S-1-1-0:(DE,WD,AD,WEA,WA)");
        assert_eq!(
            inspect_project_lock(&root, std::slice::from_ref(&f)).confirmed(),
            Some(true)
        );
        assert_eq!(
            unlock_project_artifacts(&root, std::slice::from_ref(&f))
                .unwrap()
                .confirmed(),
            Some(false)
        );
        install(&f, "*S-1-1-0:(X)"); // independent existing deny-execute policy on an archive (not covered by the managed mask)
        let before = run_icacls(&[f.as_os_str()]).unwrap().stdout;
        lock_project_artifacts(&root, std::slice::from_ref(&f)).unwrap();
        unlock_project_artifacts(&root, std::slice::from_ref(&f)).unwrap();
        assert_eq!(before, run_icacls(&[f.as_os_str()]).unwrap().stdout);
    }

    #[test]
    #[cfg(windows)]
    fn library_skips_projects_with_an_active_archive_writer() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("busy");
        fs::create_dir(&root).unwrap();
        let f = root.join("busy.zpaq");
        fs::write(&f, b"fixture").unwrap();
        let gate = super::super::tx::project_lock(&root);
        let held = gate.try_write().unwrap();
        let res = execute_library_batch_lock(tmp.path(), true, true).unwrap();
        assert_eq!(res["snapshot"]["status"], "failed");
        assert_eq!(res["processedProjects"], 0);
        assert_eq!(res["skippedProjects"], 1);
        assert_eq!(
            inspect_project_lock(&root, std::slice::from_ref(&f)).confirmed(),
            Some(false)
        );
        drop(held);
    }

    #[test]
    fn exports_standalone_windows_unlock_script() {
        let dir = tempfile::tempdir().unwrap();
        let res = export_unlock_script(Path::new(r"D:\我的项目库"), dir.path()).unwrap();
        let script_path = PathBuf::from(res["path"].as_str().unwrap());
        assert!(script_path.is_file());
        let content = fs::read_to_string(&script_path).unwrap();
        assert!(content.contains("FindExact"));
        assert!(content.contains("S-1-1-0"));
        assert!(!content.contains(r"D:\我的项目库"));
        assert!(!content.contains("/remove:d"));
        assert!(content.contains("--self-test"));
        assert!(content.contains("以管理员身份运行"));
    }
}
