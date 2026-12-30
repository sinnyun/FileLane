use std::path::{Path, PathBuf};

use super::{BackendKernel, IndexUpdateService};
use crate::shared::domain::{FsChangeEvent, FsChangeKind};
use crate::shared::protocol::{
    CreateDirRequest, DeleteEntryRequest, MoveEntryRequest, OpenEntryRequest, RenameEntryRequest,
    RevealEntryRequest,
};

/// Only requests explicitly bound to a project root use this preflight. In
/// particular, never follow a project junction out into another directory.
fn scoped_copy_destination(root: &Path, dir: &Path) -> Result<(), String> {
    use super::fs_walk::check_library_ancestors;
    check_library_ancestors(root).map_err(|e| e.to_string())?;
    check_library_ancestors(dir).map_err(|e| e.to_string())?;
    let base = root.canonicalize().map_err(|e| e.to_string())?;
    let dest = dir.canonicalize().map_err(|e| e.to_string())?;
    if !dest.starts_with(&base) {
        return Err("不能复制到项目范围以外".into());
    }
    if dest.components().any(|c| {
        let name = c.as_os_str();
        name.eq_ignore_ascii_case(".filelane") || name.eq_ignore_ascii_case(".lane")
    }) {
        return Err("不能复制到项目内部元数据目录".into());
    }
    Ok(())
}

/// Blocking filesystem work. Canvas labels never determine a disk filename.
pub(super) fn run(
    host: &BackendKernel,
    req: &MoveEntryRequest,
    copy: bool,
) -> Result<String, String> {
    let src = Path::new(&req.source_path);
    let dir = Path::new(&req.target_dir);
    let name = src.file_name().ok_or("无效的源文件名")?;
    if let Some(root) = req.target_root.as_deref() {
        if !copy {
            return Err("项目范围限定只适用于复制".into());
        }
        if name.eq_ignore_ascii_case(".filelane") || name.eq_ignore_ascii_case(".lane") {
            return Err("不能复制项目内部元数据".into());
        }
        scoped_copy_destination(Path::new(root), dir)?;
    }
    if !src.is_absolute() || !dir.is_absolute() || !dir.is_dir() {
        return Err("需要绝对路径和已存在的目标目录".into());
    }
    if req
        .entry_name
        .as_deref()
        .is_some_and(|n| !n.is_empty() && name != n)
    {
        return Err("移动时不能更改磁盘文件名".into());
    }
    let dest = dir.join(name);
    if !copy && src == dest && src.exists() {
        return Ok(req.source_path.clone());
    }
    match dest.symlink_metadata() {
        Ok(_) => return Err(format!("目标已存在，未覆盖：{}", dest.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    src.symlink_metadata().map_err(|e| e.to_string())?;
    transfer(src, &dest, copy)?;
    if dest.symlink_metadata().is_err()
        || (!copy
            && !matches!(src.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound))
    {
        return Err("文件操作未完全成功，请检查源和目标目录".into());
    }
    let new_path = dest.to_string_lossy().into_owned();
    if let Ok(updater) = host.ctx().try_service::<IndexUpdateService>() {
        let mut changes = Vec::with_capacity(2);
        if !copy {
            changes.push(FsChangeEvent {
                kind: FsChangeKind::Removed,
                path: req.source_path.clone(),
                entry: None,
            });
        }
        changes.push(FsChangeEvent {
            kind: FsChangeKind::Created,
            path: new_path.clone(),
            entry: None,
        });
        updater.0.apply_fs_changes(&req.target_dir, &changes);
    }
    Ok(new_path)
}

#[cfg(windows)]
fn transfer(src: &Path, dest: &Path, copy: bool) -> Result<(), String> {
    use rf_win::{
        fastcopy,
        fileops::{self, Tracker, Transfer},
    };
    use std::sync::Arc;

    let dir = dest.parent().ok_or("无效的目标目录")?;
    let sources = [src.to_path_buf()];
    fileops::refuse_into_own_folder(&sources, dir).map_err(|e| e.to_string())?;
    if !copy {
        match fileops::rename_no_replace(src, dest) {
            Ok(()) => return Ok(()),
            Err(e) if e.raw_os_error() == Some(17) => {} // ERROR_NOT_SAME_DEVICE
            Err(e) => return Err(e.to_string()),
        }
    }
    let mut tracker = Tracker::new(Box::new(|_, _, _| {}), Arc::default());
    tracker.ask = Some(Box::new(|_| None));
    let kind = if copy { Transfer::Copy } else { Transfer::Move };
    if !fastcopy::transfer(kind, &sources, dir, Arc::new(tracker)).map_err(|e| e.to_string())? {
        return Err("传输已取消或遇到同名文件".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn transfer(src: &Path, dest: &Path, copy: bool) -> Result<(), String> {
    use std::fs;
    if !copy {
        match fs::rename(src, dest) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    if !src.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err("当前平台仅支持复制普通文件".into());
    }
    let mut input = fs::File::open(src).map_err(|e| e.to_string())?;
    let mut output = fs::File::create_new(dest).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
    output.sync_all().map_err(|e| e.to_string())?;
    if !copy {
        fs::remove_file(src).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Rename a file or folder in place using RustyFiles validation and OS rename.
pub(super) fn rename(host: &BackendKernel, req: &RenameEntryRequest) -> Result<String, String> {
    let src = Path::new(&req.source_path);
    if !src.is_absolute() {
        return Err("需要绝对路径".into());
    }
    let new_name = req.new_name.trim();
    validate_name(new_name)?;

    let parent = src.parent().ok_or("无法确定父目录")?;
    let dest = parent.join(new_name);
    if src == dest {
        return Ok(req.source_path.clone());
    }
    src.symlink_metadata().map_err(|e| e.to_string())?;
    let case_only_change = src
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case(new_name));
    if !case_only_change {
        match dest.symlink_metadata() {
            Ok(_) => return Err(format!("目标已存在，未覆盖：{}", dest.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }

    rename_os(src, &dest, new_name)?;
    let new_path = dest.to_string_lossy().into_owned();
    if let Ok(updater) = host.ctx().try_service::<IndexUpdateService>() {
        let parent_str = parent.to_string_lossy().into_owned();
        updater.0.apply_fs_changes(
            &parent_str,
            &[
                FsChangeEvent {
                    kind: FsChangeKind::Removed,
                    path: req.source_path.clone(),
                    entry: None,
                },
                FsChangeEvent {
                    kind: FsChangeKind::Created,
                    path: new_path.clone(),
                    entry: None,
                },
            ],
        );
    }
    Ok(new_path)
}

/// Create a new subdirectory inside `parent_path` without overwriting existing entries.
pub(super) fn create_dir(host: &BackendKernel, req: &CreateDirRequest) -> Result<String, String> {
    let parent = Path::new(&req.parent_path);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("需要绝对路径和已存在的父目录".into());
    }
    let name = req.name.trim();
    validate_name(name)?;

    let dest = parent.join(name);
    match dest.symlink_metadata() {
        Ok(_) => return Err(format!("目标已存在，未覆盖：{}", dest.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }

    std::fs::create_dir(&dest).map_err(|e| format!("创建文件夹失败：{e}"))?;
    let new_path = dest.to_string_lossy().into_owned();
    if let Ok(updater) = host.ctx().try_service::<IndexUpdateService>() {
        updater.0.apply_fs_changes(
            &req.parent_path,
            &[FsChangeEvent {
                kind: FsChangeKind::Created,
                path: new_path.clone(),
                entry: None,
            }],
        );
    }
    Ok(new_path)
}

/// Delete files or folders to the Recycle Bin (`permanent = false`) or permanently.
pub(super) fn delete(
    host: &BackendKernel,
    req: &DeleteEntryRequest,
) -> Result<Vec<String>, String> {
    if req.paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut targets = Vec::with_capacity(req.paths.len());
    for raw in &req.paths {
        let p = crate::core::win_path::to_os_path(raw);
        if !p.is_absolute() {
            return Err(format!("需要绝对路径：{raw}"));
        }
        p.symlink_metadata().map_err(|e| format!("{raw}: {e}"))?;
        targets.push(p);
    }

    if !req.permanent {
        for p in &targets {
            if is_network_or_no_recycle_path(p) {
                return Err(format!(
                    "该位置无可用系统回收站（网络盘或已禁用回收站），已拒绝静默永久删除：{}",
                    p.display()
                ));
            }
        }
    }

    delete_os(&targets, req.permanent)?;

    let mut deleted = Vec::with_capacity(targets.len());
    let mut deleted_paths = Vec::with_capacity(targets.len());
    for (raw, path) in req.paths.iter().zip(targets.iter()) {
        if matches!(path.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            deleted.push(raw.clone());
            deleted_paths.push(path.clone());
        }
    }
    if deleted.is_empty() {
        return Err("未删除任何文件，操作可能已取消".into());
    }
    notify_index_removed(host.ctx(), &deleted_paths);
    Ok(deleted)
}

/// Only removes an empty, real directory. Never routes through shell recycling
/// or a recursive fallback; an intervening file creation makes cleanup fail.
pub(super) fn remove_empty_dir(host: &BackendKernel, raw: &str) -> Result<String, String> {
    let path = crate::core::win_path::to_os_path(raw);
    if !path.is_absolute()
        || path.parent().is_none()
        || path.components().any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("需要非根目录的绝对路径".into());
    }
    remove_empty_directory_os(&path).map_err(|err| format!("无法移除空文件夹，保留目录：{err}"))?;
    // If a new directory has already appeared at the same path, do not announce
    // an absent directory or clear the current user's references.
    match path.symlink_metadata() {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err("无法确认空文件夹已移除".into()),
    }
    notify_index_removed(host.ctx(), std::slice::from_ref(&path));
    Ok(raw.to_owned())
}

#[cfg(windows)]
fn remove_empty_directory_os(path: &Path) -> std::io::Result<()> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
        FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FileAttributeTagInfo,
        FileDispositionInfo, GetFileInformationByHandleEx, SetFileInformationByHandle,
    };
    // One handle, no following the final reparse point and no sharing DELETE:
    // nothing may exchange this directory for another between check and removal.
    let file = std::fs::OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut attributes = FILE_ATTRIBUTE_TAG_INFO::default();
    if unsafe { GetFileInformationByHandleEx(
        file.as_raw_handle(), FileAttributeTagInfo, std::ptr::from_mut(&mut attributes).cast(),
        std::mem::size_of_val(&attributes) as u32,
    ) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    if attributes.FileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
        || attributes.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "仅支持普通文件夹（不含连接或重解析点）"));
    }
    // NTFS checks directory emptiness as part of setting delete disposition.
    // No RemoveDirectory/recursive fallback is attempted on any error.
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe { SetFileInformationByHandle(
        file.as_raw_handle(), FileDispositionInfo, std::ptr::from_ref(&disposition).cast(),
        std::mem::size_of_val(&disposition) as u32,
    ) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    drop(file);
    Ok(())
}

#[cfg(not(windows))]
fn remove_empty_directory_os(path: &Path) -> std::io::Result<()> {
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "仅支持普通文件夹"));
    }
    std::fs::remove_dir(path)
}

/// Returns `true` for UNC / network paths where Windows Recycle Bin is unavailable.
pub fn is_network_or_no_recycle_path(path: &Path) -> bool {
    let s = path.to_string_lossy();
    if s.starts_with(r"\\") && !s.starts_with(r"\\?\") {
        return true;
    }
    if s.starts_with(r"\\?\UNC\") {
        return true;
    }
    false
}

/// Notify the active `IndexUpdateService` (if loaded) that `deleted_paths` were removed from disk.
pub fn notify_index_removed(ctx: &cordis::Context, deleted_paths: &[PathBuf]) {
    if deleted_paths.is_empty() {
        return;
    }
    if let Ok(updater) = ctx.try_service::<IndexUpdateService>() {
        for path in deleted_paths {
            if let Some(parent) = path.parent() {
                let parent_str = parent.to_string_lossy().into_owned();
                updater.0.apply_fs_changes(
                    &parent_str,
                    &[FsChangeEvent {
                        kind: FsChangeKind::Removed,
                        path: path.to_string_lossy().into_owned(),
                        entry: None,
                    }],
                );
            }
        }
    }
}

/// Safely delete files (reused by project library archive reclaim/unpack transactions):
/// - Recycle mode (`permanent == false`): NEVER silently falls back to permanent delete;
///   network paths or non-Windows platforms without a configured Recycle Bin are refused safely.
/// - Permanent mode (`permanent == true`): requires explicit `confirmed_permanent == true`.
/// Returns `(actually_deleted, failed_with_reason)`.
pub fn delete_paths_safe(
    paths: &[PathBuf],
    permanent: bool,
    confirmed_permanent: bool,
) -> Result<(Vec<PathBuf>, Vec<(PathBuf, String)>), String> {
    if paths.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    if permanent && !confirmed_permanent {
        return Err("永久删除必须经过明确清单确认，已中止操作".into());
    }

    let mut deleted = Vec::new();
    let mut failed = Vec::new();

    if permanent {
        for p in paths {
            match p.symlink_metadata() {
                Ok(m) if m.is_file() => match std::fs::remove_file(p) {
                    Ok(()) => deleted.push(p.clone()),
                    Err(e) => failed.push((p.clone(), format!("永久删除失败：{e}"))),
                },
                Ok(_) => failed.push((p.clone(), "目标不是普通文件，已跳过".to_owned())),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => deleted.push(p.clone()),
                Err(e) => failed.push((p.clone(), e.to_string())),
            }
        }
        return Ok((deleted, failed));
    }

    #[cfg(not(windows))]
    {
        for p in paths {
            failed.push((
                p.clone(),
                "当前平台未配置系统回收站，拒绝静默永久删除；已安全保留".to_owned(),
            ));
        }
        Ok((deleted, failed))
    }

    #[cfg(windows)]
    {
        let mut recyclable = Vec::new();
        for p in paths {
            if !p.exists() {
                deleted.push(p.clone());
                continue;
            }
            if is_network_or_no_recycle_path(p) {
                failed.push((
                    p.clone(),
                    "该位置无可用系统回收站（网络盘或已禁用回收站），已安全保留；如需释放请手动切换为「永久删除」并核对清单".to_owned(),
                ));
            } else {
                recyclable.push(p.clone());
            }
        }
        if !recyclable.is_empty() {
            let res = rf_win::fileops::delete(&recyclable, false);
            let err_text = res.as_ref().err().map(|e| e.to_string());
            for p in &recyclable {
                match p.symlink_metadata() {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => deleted.push(p.clone()),
                    _ => failed.push((
                        p.clone(),
                        err_text
                            .clone()
                            .unwrap_or_else(|| "未能移入回收站（文件可能被占用或取消操作），已安全保留".to_owned()),
                    )),
                }
            }
        }
        Ok((deleted, failed))
    }
}

#[cfg(windows)]
fn validate_name(name: &str) -> Result<(), String> {
    rf_core::rename::validate(name).map_err(|err| format!("无效文件名：{err:?}"))
}

#[cfg(not(windows))]
fn validate_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.contains('/') || name.contains('\0') || name == "." || name == ".." {
        return Err("无效文件名".into());
    }
    Ok(())
}

#[cfg(windows)]
fn rename_os(src: &Path, dest: &Path, new_name: &str) -> Result<(), String> {
    match rf_win::fileops::rename(src, new_name) {
        Ok(true) => Ok(()),
        Ok(false) => Err("重命名已取消".into()),
        // Some shells reject IFileOperation::RenameItem on ordinary, valid paths (E_INVALIDARG).
        // Keep shell undo/UI when supported. Do not retry a cancellation, ACL or sharing error.
        Err(err) if err.downcast_ref::<windows_core::Error>().is_some_and(|e|
            e.code().0 == windows_sys::Win32::Foundation::E_INVALIDARG
        ) => rf_win::fileops::rename_no_replace(src, dest).map_err(|e| e.to_string()),
        Err(err) => Err(err.to_string()),
    }
}

#[cfg(not(windows))]
fn rename_os(src: &Path, dest: &Path, _new_name: &str) -> Result<(), String> {
    std::fs::rename(src, dest).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn delete_os(paths: &[PathBuf], permanent: bool) -> Result<(), String> {
    if permanent {
        let tracker = std::sync::Arc::new(rf_win::fileops::Tracker::new(
            Box::new(|_, _, _| {}),
            std::sync::Arc::default(),
        ));
        let threads = rf_win::fastdelete::threads_for(paths);
        if !rf_win::fastdelete::delete_without_shell(paths, tracker, threads)
            .map_err(|e| e.to_string())?
        {
            return Err("永久删除未全部完成".into());
        }
        return Ok(());
    }
    if !rf_win::fileops::delete(paths, false).map_err(|e| e.to_string())? {
        return Err("删除已取消".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn delete_os(paths: &[PathBuf], _permanent: bool) -> Result<(), String> {
    for p in paths {
        if p.is_dir() {
            std::fs::remove_dir_all(p).map_err(|e| e.to_string())?;
        } else {
            std::fs::remove_file(p).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Open a folder or reveal/select a file in the system file manager.
pub(super) fn reveal(req: &RevealEntryRequest) -> Result<(), String> {
    let raw = req.path.trim();
    if raw.is_empty() {
        return Err("路径不能为空".into());
    }
    reveal_path(Path::new(raw))
}

/// Public helper to open a folder or select a file in the OS file manager.
pub fn reveal_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("需要绝对路径".into());
    }
    let meta = path
        .symlink_metadata()
        .map_err(|e| format!("路径不存在或无法访问：{e}"))?;
    reveal_os(path, meta.is_dir())
}

#[cfg(windows)]
fn reveal_os(path: &Path, is_dir: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let normalized = path.to_string_lossy().replace('/', "\\");
    if is_dir {
        Command::new("explorer.exe")
            .arg(&normalized)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器：{e}"))?;
    } else {
        Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{normalized}\""))
            .spawn()
            .map_err(|e| format!("无法在资源管理器中定位：{e}"))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn reveal_os(path: &Path, is_dir: bool) -> Result<(), String> {
    use std::process::Command;
    let mut cmd = Command::new("open");
    if !is_dir {
        cmd.arg("-R");
    }
    cmd.arg(path)
        .spawn()
        .map_err(|e| format!("无法打开访达：{e}"))?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_os(path: &Path, is_dir: bool) -> Result<(), String> {
    use std::process::Command;
    let target = if is_dir {
        path
    } else {
        path.parent().unwrap_or(path)
    };
    Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map_err(|e| format!("无法打开文件管理器：{e}"))?;
    Ok(())
}

/// Open a file or directory using the operating system's default associated application.
pub(super) fn open_entry(req: &OpenEntryRequest) -> Result<(), String> {
    let trimmed = req.path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".into());
    }
    open_path(Path::new(trimmed))
}

/// Public helper to launch a file or directory with the OS default application.
pub fn open_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("需要绝对路径".into());
    }
    path.symlink_metadata()
        .map_err(|e| format!("路径不存在或无法访问：{e}"))?;
    open_entry_os(path)
}

/// Public helper to open an HTTPS URL in the OS default browser.
pub fn open_https_url(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("非法链接地址".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("cmd")
            .args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{e}"))?;
        Ok(())
    }
}

#[cfg(windows)]
fn open_entry_os(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let normalized = path.to_string_lossy().replace('/', "\\");
    Command::new("cmd")
        .args(["/C", "start", "", &normalized])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("无法用系统默认程序打开：{e}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_entry_os(path: &Path) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(path)
        .spawn()
        .map_err(|e| format!("无法用系统默认程序打开：{e}"))?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_entry_os(path: &Path) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(path)
        .spawn()
        .map_err(|e| format!("无法用系统默认程序打开：{e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::BackendKernel;

    #[test]
    fn archive_copy_only_inside_the_selected_project_without_overwrite() {
        let t = tempfile::tempdir().unwrap();
        let project = t.path().join("项目");
        let child = project.join("资料");
        let adjacent = t.path().join("项目B");
        let managed = project.join(".filelane");
        for dir in [&project, &child, &adjacent, &managed] {
            std::fs::create_dir(dir).unwrap();
        }
        assert!(scoped_copy_destination(&project, &child).is_ok());
        assert!(scoped_copy_destination(&project, &adjacent).is_err());
        assert!(scoped_copy_destination(&project, &managed).is_err());
        assert!(scoped_copy_destination(&managed, &managed).is_err());
        assert!(scoped_copy_destination(&project, &project.join("../项目B")).is_err());
        let file = t.path().join("平面图.pdf");
        let collision = child.join("平面图.pdf");
        std::fs::write(&file, b"source").unwrap();
        std::fs::write(&collision, b"keep").unwrap();
        let host = BackendKernel::new(t.path().to_path_buf(), t.path().to_path_buf()).unwrap();
        let req = MoveEntryRequest {
            source_path: file.display().to_string(),
            target_dir: child.display().to_string(),
            target_root: Some(project.display().to_string()),
            entry_name: None,
        };
        assert!(run(&host, &req, true).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"source");
        assert_eq!(std::fs::read(&collision).unwrap(), b"keep");
        // A distinct source is physically copied, and remains readable at the source.
        let source = t.path().join("素材.txt");
        std::fs::write(&source, b"original").unwrap();
        let req = MoveEntryRequest { source_path: source.display().to_string(), ..req };
        run(&host, &req, true).unwrap();
        assert_eq!(std::fs::read(source).unwrap(), b"original");
        assert_eq!(std::fs::read(child.join("素材.txt")).unwrap(), b"original");
    }

    #[test]
    fn validates_rename_and_rejects_collision() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("alpha.txt");
        let b = dir.path().join("beta.txt");
        std::fs::write(&a, b"a").unwrap();
        std::fs::write(&b, b"b").unwrap();

        let kernel = BackendKernel::new(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();

        // Invalid Windows filename (invalid char)
        let bad = rename(
            &kernel,
            &RenameEntryRequest {
                source_path: a.to_string_lossy().into_owned(),
                new_name: "bad:name.txt".into(),
            },
        );
        assert!(bad.is_err());

        // Collision refused
        let clash = rename(
            &kernel,
            &RenameEntryRequest {
                source_path: a.to_string_lossy().into_owned(),
                new_name: "beta.txt".into(),
            },
        );
        assert!(clash.is_err());
        assert_eq!(std::fs::read(&b).unwrap(), b"b");

        // Valid rename
        let new_path = rename(
            &kernel,
            &RenameEntryRequest {
                source_path: a.to_string_lossy().into_owned(),
                new_name: "gamma.txt".into(),
            },
        )
        .unwrap();
        assert!(!a.exists());
        assert!(Path::new(&new_path).exists());
        assert_eq!(std::fs::read(&new_path).unwrap(), b"a");
    }

    #[cfg(windows)]
    #[test]
    fn rename_keeps_unicode_content_and_refuses_racing_targets() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("素材原稿.txt");
        let dst = dir.path().join("定稿 Final.txt");
        let kernel = BackendKernel::new(dir.path().to_owned(), dir.path().to_owned()).unwrap();
        std::fs::write(&src, b"unchanged bytes").unwrap();
        let request = RenameEntryRequest {
            source_path: src.to_string_lossy().into_owned(),
            new_name: "定稿 Final.txt".into(),
        };
        assert_eq!(Path::new(&rename(&kernel, &request).unwrap()), dst);
        assert!(!src.exists());
        assert_eq!(std::fs::read(&dst).unwrap(), b"unchanged bytes");

        // A second process may create the target after the preflight. The exact fallback
        // primitive must refuse this, not silently replace it as std::fs::rename can.
        std::fs::write(&src, b"second file").unwrap();
        assert!(rf_win::fileops::rename_no_replace(&src, &dst).is_err());
        assert_eq!(std::fs::read(&src).unwrap(), b"second file");
        assert_eq!(std::fs::read(&dst).unwrap(), b"unchanged bytes");
    }

    #[test]
    fn deletes_file_permanently_in_tempdir() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("remove_me.txt");
        std::fs::write(&target, b"temp").unwrap();
        let kernel = BackendKernel::new(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();

        let deleted = delete(
            &kernel,
            &DeleteEntryRequest {
                paths: vec![target.to_string_lossy().into_owned()],
                permanent: true,
            },
        )
        .unwrap();
        assert_eq!(deleted.len(), 1);
        assert!(!target.exists());
    }

    #[test]
    fn remove_empty_directory_never_removes_files_or_nonempty_folders() {
        let dir = tempfile::tempdir().unwrap();
        let host = BackendKernel::new(dir.path().to_owned(), dir.path().to_owned()).unwrap();
        let wrapper = dir.path().join("待提取");
        std::fs::create_dir(&wrapper).unwrap();
        let new_content = wrapper.join("未移出的文件.txt");
        std::fs::write(&new_content, b"preserve").unwrap();
        let remove = |p: &Path| remove_empty_dir(&host, &p.to_string_lossy());
        assert!(remove(&wrapper).is_err());
        assert!(remove(&new_content).is_err());
        assert_eq!(std::fs::read(&new_content).unwrap(), b"preserve");
        std::fs::remove_file(&new_content).unwrap();
        assert!(remove(&wrapper).is_ok());
        assert!(!wrapper.exists());
    }

    #[test]
    fn remove_empty_directory_does_not_follow_links() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("真实目录");
        let link = dir.path().join("链接目录");
        std::fs::create_dir(&original).unwrap();
        #[cfg(windows)]
        if let Err(err) = std::os::windows::fs::symlink_dir(&original, &link) {
            // Creating a symlink requires system-granted permission on Windows.
            eprintln!("Skipping link fixture: {err}");
            return;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&original, &link).unwrap();
        let host = BackendKernel::new(dir.path().to_owned(), dir.path().to_owned()).unwrap();
        assert!(remove_empty_dir(&host, &link.to_string_lossy()).is_err());
        assert!(link.symlink_metadata().is_ok());
        assert!(original.is_dir());
    }

    #[test]
    fn reveal_rejects_empty_relative_and_missing_paths() {
        assert!(reveal(&RevealEntryRequest { path: "   ".into() }).is_err());
        assert!(reveal(&RevealEntryRequest { path: "relative/file.txt".into() }).is_err());
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("does-not-exist.png");
        assert!(
            reveal(&RevealEntryRequest {
                path: missing.to_string_lossy().into_owned(),
            })
            .is_err()
        );
    }
}
