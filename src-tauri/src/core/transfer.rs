use std::path::{Path, PathBuf};

use super::{BackendKernel, IndexUpdateService};
use crate::shared::domain::{FsChangeEvent, FsChangeKind};
use crate::shared::protocol::{
    DeleteEntryRequest, MoveEntryRequest, OpenEntryRequest, RenameEntryRequest, RevealEntryRequest,
};

/// Blocking filesystem work. Canvas labels never determine a disk filename.
pub(super) fn run(
    host: &BackendKernel,
    req: &MoveEntryRequest,
    copy: bool,
) -> Result<String, String> {
    let src = Path::new(&req.source_path);
    let dir = Path::new(&req.target_dir);
    let name = src.file_name().ok_or("无效的源文件名")?;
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
        let p = PathBuf::from(raw);
        if !p.is_absolute() {
            return Err(format!("需要绝对路径：{raw}"));
        }
        p.symlink_metadata().map_err(|e| format!("{raw}: {e}"))?;
        targets.push(p);
    }

    delete_os(&targets, req.permanent)?;

    let mut deleted = Vec::with_capacity(targets.len());
    for (raw, path) in req.paths.iter().zip(targets.iter()) {
        if matches!(path.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            deleted.push(raw.clone());
        }
    }
    if deleted.is_empty() {
        return Err("未删除任何文件，操作可能已取消".into());
    }
    if let Ok(updater) = host.ctx().try_service::<IndexUpdateService>() {
        for raw in &deleted {
            if let Some(parent) = Path::new(raw).parent() {
                let parent_str = parent.to_string_lossy().into_owned();
                updater.0.apply_fs_changes(
                    &parent_str,
                    &[FsChangeEvent {
                        kind: FsChangeKind::Removed,
                        path: raw.clone(),
                        entry: None,
                    }],
                );
            }
        }
    }
    Ok(deleted)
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
fn rename_os(src: &Path, _dest: &Path, new_name: &str) -> Result<(), String> {
    if !rf_win::fileops::rename(src, new_name).map_err(|e| e.to_string())? {
        return Err("重命名已取消".into());
    }
    Ok(())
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
    let path = Path::new(raw);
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
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err("需要绝对路径".into());
    }
    path.symlink_metadata()
        .map_err(|e| format!("路径不存在或无法访问：{e}"))?;
    open_entry_os(path)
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
