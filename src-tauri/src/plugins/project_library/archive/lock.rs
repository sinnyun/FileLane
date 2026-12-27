//! Windows NTFS fine-grained archive protection lock (`icacls` ACL).
//!
//! Design:
//! - Project directory gets non-inheritable `DENY *S-1-1-0:(DC)` (`FILE_DELETE_CHILD`),
//!   preventing parent permissions from bypassing child file delete protection while keeping
//!   normal working files and subfolders 100% creatable, editable, and deletable.
//! - Archive artifacts (`.zpaq`, `_backup.index`, `_backup.txt`) get
//!   `DENY *S-1-1-0:(DE,WD,AD,WEA,WA)` — blocking delete, rename, overwrite, and truncate
//!   WITHOUT denying `SYNCHRONIZE`, `READ`, or `WRITE_DAC` (owner change-permissions).
//! - Result: sync software (OneDrive/Syncthing/坚果云/群晖Drive) and `zpaqfranz` read/verify/mount
//!   work seamlessly, external deletions fail with Access Denied even after reboot, and
//!   FileLane (or the exported `unlock-library.cmd`) can unlock anytime without UAC.

use super::catalog::{read_catalog, store_catalog, volumes};
use super::engine::Result;
use super::super::progress::{
    NextActionHint, WorkflowCounts, activate_step, begin_workflow, finish_workflow, push_issue,
    set_counts, update_step_progress,
};
use super::super::scan::scan;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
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
        let raw = path.to_string_lossy();
        if (raw.starts_with(r"\\") && !raw.starts_with(r"\\?\")) || raw.starts_with(r"\\?\UNC\") {
            return (
                false,
                Some("网络共享路径（SMB/UNC）不支持本地 NTFS 权限防删锁".to_owned()),
            );
        }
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
        let Ok(out) = run_icacls(&[path.as_os_str()]) else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        text.lines().any(|line| {
            let lower = line.to_ascii_lowercase();
            lower.contains("(deny)")
                && (lower.contains("de") || lower.contains(",d)") || lower.contains("(d,"))
                && (lower.contains("wd") || lower.contains("(w,") || lower.contains(",w)"))
        })
    }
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
        return Err(format!(
            "NTFS 权限设置失败（{}）：{} {}",
            path.display(),
            stderr.trim(),
            stdout.trim()
        )
        .into());
    }
    Ok(())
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
        apply_icacls(root, "/deny", DIR_DENY_SPEC)?;
        for file in artifacts {
            if file.is_file() {
                apply_icacls(file, "/deny", FILE_DENY_SPEC)?;
            }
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
        for file in artifacts {
            if file.exists() {
                let _ = apply_icacls(file, "/remove:d", EVERYONE_SID);
            }
        }
        let _ = apply_icacls(root, "/remove:d", EVERYONE_SID);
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
        let (_, artifacts) = volumes(root, archive_name).unwrap_or_else(|_| (root.join(archive_name), vec![]));
        let status = inspect_project_lock(root, &artifacts);
        let was_locked = status.locked || status.partial;
        if was_locked || force_unlock {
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
        {
            if let Ok(status) = lock_project_artifacts(&self.root, &artifacts) {
                persist_lock_flag(&self.root, status.locked);
            }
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
            ("apply", if lock { "逐项目锁定归档分卷（保留读同步权限）" } else { "逐项目解除归档防删锁" }),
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
        let base_path = PathBuf::from(
            scanned["path"]
                .as_str()
                .ok_or("无法读取项目库路径")?,
        );
        let project_names = scanned["projects"]
            .as_array()
            .ok_or("无法列出项目库目录")?;

        activate_step(
            1,
            format!("正在处理 {} 个项目目录…", project_names.len()),
        );
        let mut processed_projects = 0usize;
        let mut processed_files = 0usize;
        let mut skipped_projects = 0usize;
        let total_projects = project_names.len().max(1);

        for (i, item) in project_names.iter().enumerate() {
            let Some(p_name) = item.as_str() else {
                continue;
            };
            let pct = (((i + 1) as f64 / total_projects as f64) * 100.0).round() as u8;
            update_step_progress(
                Some(pct),
                format!(
                    "{} ({}/{})：{}",
                    if lock { "上锁" } else { "解锁" },
                    i + 1,
                    project_names.len(),
                    p_name
                ),
            );

            let project_dir = base_path.join(p_name);
            let meta = match read_catalog(&project_dir) {
                Ok(m) => m,
                Err(e) => {
                    skipped_projects += 1;
                    push_issue("warning", p_name.to_owned(), format!("读取清单失败已跳过：{e}"));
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
            let res = if lock {
                lock_project_artifacts(&project_dir, &artifacts)
            } else {
                unlock_project_artifacts(&project_dir, &artifacts)
            };
            match res {
                Ok(st) => {
                    persist_lock_flag(&project_dir, st.locked);
                    processed_projects += 1;
                    processed_files += if lock { st.locked_count } else { st.total_count };
                }
                Err(e) => {
                    skipped_projects += 1;
                    push_issue("error", p_name.to_owned(), e.to_string());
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

        let msg = if lock {
            format!(
                "已完成整库上锁：{processed_projects} 个归档项目共锁定 {processed_files} 个分卷文件（保留完整读取与同步上传权限）"
            )
        } else {
            format!(
                "已完成整库解锁：{processed_projects} 个归档项目共解锁 {processed_files} 个分卷文件，现在可安全迁移整个项目库"
            )
        };
        let next = Some(NextActionHint {
            message: if lock {
                "所有归档分卷已受 Windows NTFS 防删锁保护；日后如需整体迁移项目库，点「整库批量解锁」即可恢复可移动状态".to_owned()
            } else {
                "整库已解锁，你现在可以安全复制、剪切或迁移整个项目库文件夹；迁移完成后记得重新点「整库批量上锁」".to_owned()
            },
            action: String::new(),
            label: String::new(),
        });
        let snap = finish_workflow(
            if skipped_projects > 0 { "warning" } else { "succeeded" },
            &msg,
            next,
        );
        Ok(json!({
            "message": msg,
            "processedProjects": processed_projects,
            "processedFiles": processed_files,
            "skippedProjects": skipped_projects,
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
echo 正在解除所有归档分卷与项目目录的 NTFS 防删锁...\r\n\
for /d %%D in (\"%TARGET%\\*\") do (\r\n\
  icacls \"%%~fD\" /remove:d *S-1-1-0 >nul 2>&1\r\n\
  for %%F in (\"%%~fD\\*.zpaq\" \"%%~fD\\*_backup.index\" \"%%~fD\\*_backup.txt\") do (\r\n\
    if exist \"%%~fF\" (\r\n\
      icacls \"%%~fF\" /remove:d *S-1-1-0 >nul 2>&1\r\n\
      echo   已解锁: %%~nxD\\%%~nxF\r\n\
    )\r\n\
  )\r\n\
)\r\n\
echo.\r\n\
echo 全部解锁完成！现在你可以自由移动、迁移或整理项目库。\r\n\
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
        fs::remove_file(&zpaq).unwrap();
        assert!(!zpaq.exists());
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
    }
}
