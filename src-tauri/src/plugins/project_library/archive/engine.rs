//! Pure zpaqfranz CLI runner & mount lifecycle manager.

use super::super::progress::{run_captured, set as progress};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{LazyLock, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveMountInfo {
    pub path: PathBuf,
    pub drive: Option<String>,
    pub all_versions: bool,
    pub pid: u32,
    pub started_at: u64,
}

struct MountSession {
    child: Child,
    info: ActiveMountInfo,
}

static MOUNTS: LazyLock<Mutex<HashMap<String, MountSession>>> = LazyLock::new(Default::default);

pub fn normalize_path_key(path: &Path) -> String {
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let s = canonical.to_string_lossy().replace('\\', "/");
    let stripped = s
        .strip_prefix("//?/UNC/")
        .map(|u| format!("//{u}"))
        .unwrap_or_else(|| s.trim_start_matches("//?/").to_owned());
    #[cfg(windows)]
    {
        stripped.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        stripped
    }
}

pub fn engine() -> Result<PathBuf> {
    super::super::tools::resolve_zpaq_engine().map(|(path, _)| path)
}

pub fn version() -> Option<String> {
    let (path, _) = super::super::tools::resolve_zpaq_engine().ok()?;
    super::super::tools::probe_zpaq_version(&path)
}

pub fn supports_chunks(version: &str) -> bool {
    let mut parts = version.split('.');
    let mut number = || {
        parts
            .next()
            .unwrap_or_default()
            .chars()
            .take_while(char::is_ascii_digit)
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(0)
    };
    (number(), number()) >= (65, 11)
}

pub fn command(cwd: &Path) -> Result<Command> {
    let mut c = Command::new(engine()?);
    c.current_dir(cwd).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    Ok(c)
}

pub fn active_mount_infos() -> Vec<ActiveMountInfo> {
    let mut mounts = MOUNTS.lock().unwrap();
    mounts.retain(|_, session| !matches!(session.child.try_wait(), Ok(Some(_))));
    mounts.values().map(|s| s.info.clone()).collect()
}

pub fn active_mounts() -> Vec<PathBuf> {
    active_mount_infos().into_iter().map(|i| i.path).collect()
}

pub fn get_mount_info(root: &Path) -> Option<ActiveMountInfo> {
    let key = normalize_path_key(root);
    let mut mounts = MOUNTS.lock().unwrap();
    mounts.retain(|_, session| !matches!(session.child.try_wait(), Ok(Some(_))));
    mounts.get(&key).map(|s| s.info.clone())
}

pub fn is_mounted(root: &Path) -> bool {
    get_mount_info(root).is_some()
}

pub fn mount_archive(
    root: &Path,
    target: &Path,
    drive: &str,
    all_versions: bool,
) -> Result<ActiveMountInfo> {
    let key = normalize_path_key(root);
    {
        let mut mounts = MOUNTS.lock().unwrap();
        if let Some(session) = mounts.get_mut(&key)
            && session.child.try_wait()?.is_none()
        {
            return Err("该项目已挂载只读虚拟盘，请先卸载后再重新挂载".into());
        }
    }

    let mut cmd = command(root)?;
    cmd.arg("mount").arg(target);
    let normalized_drive = if !drive.trim().is_empty() {
        let d = drive.trim().to_ascii_uppercase();
        if d.len() != 1 || !d.as_bytes()[0].is_ascii_alphabetic() {
            return Err("盘符无效，请输入单个英文字母（如 Z）".into());
        }
        cmd.arg(format!("{d}:"));
        Some(format!("{d}:\\"))
    } else {
        None
    };
    if all_versions {
        cmd.arg("-all");
    }

    let mut child = cmd.stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    std::thread::sleep(Duration::from_millis(1600));
    if let Some(exit) = child.try_wait()? {
        return Err(format!(
            "只读挂载启动失败 (exit={:?})，请检查是否已安装 WinFsp 驱动和 zpaqfranz-full",
            exit.code()
        )
        .into());
    }

    let started_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let info = ActiveMountInfo {
        path: root.to_path_buf(),
        drive: normalized_drive,
        all_versions,
        pid: child.id(),
        started_at,
    };
    MOUNTS
        .lock()
        .unwrap()
        .insert(key, MountSession { child, info: info.clone() });
    Ok(info)
}

/// Gracefully terminate a mounted WinFsp process before resorting to force kill,
/// avoiding lingering ghost drive letters on Windows.
fn terminate_mount_gracefully(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    #[cfg(windows)]
    {
        // Ask taskkill without /F first so zpaqfranz / WinFsp can cleanly dismount.
        let pid = child.id().to_string();
        let mut graceful = Command::new("taskkill.exe");
        graceful
            .args(["/PID", &pid, "/T"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        {
            use std::os::windows::process::CommandExt;
            graceful.creation_flags(0x08000000);
        }
        let _ = graceful.status();
        for _ in 0..15 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        // Fallback: force kill tree if still alive.
        let mut force = Command::new("taskkill.exe");
        force
            .args(["/PID", &pid, "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        {
            use std::os::windows::process::CommandExt;
            force.creation_flags(0x08000000);
        }
        let _ = force.status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn unmount_archive(root: &Path) -> bool {
    let key = normalize_path_key(root);
    if let Some(mut session) = MOUNTS.lock().unwrap().remove(&key) {
        terminate_mount_gracefully(&mut session.child);
        true
    } else {
        false
    }
}

pub fn shutdown_all_mounts() {
    if let Ok(mut mounts) = MOUNTS.lock() {
        for (_, mut session) in mounts.drain() {
            terminate_mount_gracefully(&mut session.child);
        }
    }
}

pub fn verify(root: &Path, target: &Path) -> Result<()> {
    run_captured(command(root)?.arg("t").arg(target), false, false)?;
    Ok(())
}

#[derive(Clone, Debug)]
pub struct ListedArchiveEntry {
    pub size: u64,
    pub mtime_ms: u64,
}

/// zpaqfranz formats byte counts for humans even in terse CSV mode
/// (e.g. "1.254.356"). Never salvage a malformed size by dropping punctuation.
fn parse_list_size(value: &str) -> Option<u64> {
    let value = value.trim();
    let sep = value.bytes().find(|c| !c.is_ascii_digit());
    if let Some(sep) = sep {
        if !matches!(sep, b'.' | b',') {
            return None;
        }
        let mut groups = value.split(char::from(sep));
        let first = groups.next()?;
        if !(1..=3).contains(&first.len()) || !first.bytes().all(|c| c.is_ascii_digit())
            || !groups.all(|g| g.len() == 3 && g.bytes().all(|c| c.is_ascii_digit()))
        {
            return None;
        }
    }
    if value.is_empty() {
        return None;
    }
    value.bytes().filter(|&c| Some(c) != sep).try_fold(0_u64, |v, digit| {
        v.checked_mul(10)?.checked_add(u64::from(digit - b'0'))
    })
}

/// This is the live list (no -all), not a progress log. Any unrecognized record
/// invalidates the entire snapshot; publishing a partial map loses file metadata.
pub fn parse_terse_csv_list(lines: &[String]) -> Result<BTreeMap<String, ListedArchiveEntry>> {
    let mut map = BTreeMap::new();
    for (i, raw) in lines.iter().enumerate() {
        let bad = |reason: &str| format!("归档清单第 {} 行{reason}，未采用部分清单", i + 1);
        let mut fields = raw.splitn(6, '\t');
        let [Some(date), Some(attr), Some(size), Some(ratio), Some(status), Some(path)] =
            std::array::from_fn(|_| fields.next())
        else {
            return Err(bad("字段不完整").into());
        };
        if path.is_empty() || path.chars().any(char::is_control)
            || attr.trim().is_empty() || ratio.trim().is_empty()
        {
            return Err(bad("字段无效").into());
        }
        let path = path.replace('\\', "/");
        let rel = path.trim_start_matches("./");
        let status = status.trim();
        let size = parse_list_size(size).ok_or_else(|| bad("文件大小不是有效的字节数"))?;
        if status == "-" {
            map.remove(rel);
            continue;
        }
        if !matches!(status, "+" | "#") {
            return Err(bad("条目状态无法识别").into());
        }
        if attr.contains('D') || ratio.trim() == "dir" || rel.ends_with('/') {
            continue;
        }
        if rel.is_empty() {
            return Err(bad("缺少文件路径").into());
        }
        let mtime_ms = parse_zpaq_timestamp_ms(date.trim()).ok_or_else(|| bad("文件时间无效"))?;
        if map.insert(rel.to_owned(), ListedArchiveEntry { size, mtime_ms }).is_some() {
            return Err(bad("重复列出同一文件").into());
        }
    }
    Ok(map)
}

fn parse_zpaq_timestamp_ms(s: &str) -> Option<u64> {
    // "2026-12-27 12:25:45"
    let (date, time) = s.split_once(' ')?;
    let mut d = date.split('-');
    let year: i64 = d.next()?.parse().ok()?;
    let month: u32 = d.next()?.parse().ok()?;
    let day: u32 = d.next()?.parse().ok()?;
    let mut t = time.split(':');
    let hour: u64 = t.next()?.parse().ok()?;
    let min: u64 = t.next()?.parse().ok()?;
    let sec: u64 = t.next()?.parse().ok()?;
    if s.len() != 19 || !s.is_ascii() || d.next().is_some() || t.next().is_some()
        || !(0..=9999).contains(&year) || !(1..=12).contains(&month)
        || hour > 23 || min > 59 || sec > 59
    {
        return None;
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days_in_month = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if day == 0 || day > days_in_month[(month - 1) as usize] {
        return None;
    }
    let days = days_from_civil(year, month, day);
    if days < 0 {
        return Some(0); // Existing catalog uses an unsigned Unix timestamp.
    }
    let secs = (days as u64) * 86_400 + hour * 3600 + min * 60 + sec;
    Some(secs * 1000)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Authoritatively list the current files stored in a `.zpaq` archive via `zpaqfranz l`.
pub fn list_archive_entries(root: &Path, target: &Path) -> Result<BTreeMap<String, ListedArchiveEntry>> {
    let mut cmd = command(root)?;
    cmd.arg("l")
        .arg(target)
        .arg("-terse")
        .arg("-csv")
        .arg(r"\t");
    let out = run_captured(&mut cmd, false, true)?;
    parse_terse_csv_list(&out.stdout_lines)
}

/// Format a relative path safely as a CLI argument for `zpaqfranz backup/a`.
/// Leading `-` or `@` are prefixed with `./` so zpaqfranz never mistakes them for flags.
pub fn cli_pack_arg(rel: &str) -> String {
    if rel.starts_with('-') || rel.starts_with('@') {
        format!("./{rel}")
    } else {
        rel.to_owned()
    }
}

/// Batch paths so each Windows CreateProcess command stays well under the 32,767-char limit.
pub fn batch_pack_args(items: &[String], max_chars: usize) -> Vec<Vec<String>> {
    let mut batches = Vec::new();
    let mut current = Vec::new();
    let mut current_len = 0usize;
    for item in items {
        let arg = cli_pack_arg(item);
        let cost = arg.len() + 3;
        if !current.is_empty() && current_len + cost > max_chars {
            batches.push(std::mem::take(&mut current));
            current_len = 0;
        }
        current_len += cost;
        current.push(arg);
    }
    if !current.is_empty() {
        batches.push(current);
    }
    batches
}

pub fn run_pack_batches(
    root: &Path,
    name: &str,
    single: bool,
    force_modified: bool,
    chunk_gb: f64,
    method: &str,
    rel_paths: &[String],
) -> Result<()> {
    pack_batches(root, name, single, force_modified, chunk_gb, method, rel_paths, false)
}

pub(super) fn pack_increment(root: &Path, name: &str, chunk_gb: f64, method: &str, rel_paths: &[String]) -> Result<()> {
    pack_batches(root, name, false, true, chunk_gb, method, rel_paths, true)
}

fn pack_batches(root: &Path, name: &str, single: bool, force_modified: bool, chunk_gb: f64, method: &str,
                rel_paths: &[String], keep_old: bool) -> Result<()> {
    // Keep plenty of headroom below Windows 32KB CreateProcess command line limit.
    let batches = batch_pack_args(rel_paths, 20_000);
    let total_batches = batches.len();
    for (idx, batch) in batches.into_iter().enumerate() {
        if total_batches > 1 {
            progress(format!(
                "写入 ZPAQ 归档分批 {} / {} ({} 个文件)…",
                idx + 1,
                total_batches,
                batch.len()
            ));
        }
        let mut c = command(root)?;
        c.arg(if single { "a" } else { "backup" })
            .arg(name)
            .args(&batch);
        if force_modified {
            // The planner already selected changed paths by SHA-256. Use the
            // full switch: "-f" can silently skip same-size, same-time edits.
            c.arg("-force");
        }
        if keep_old { c.arg("-notrim"); }
        if !single {
            c.arg("-chunk")
                .arg(format!("{}MB", (chunk_gb * 1024.).round() as u64));
        }
        if matches!(method, "m7" | "m9") {
            c.arg(format!("-{method}"));
        }
        c.args([
            "-longpath",
            "-not",
            ".folio-meta",
            "-not",
            ".folio-meta/*",
            "-not",
            ".filelane",
            "-not",
            ".filelane/*",
            "-not",
            "node_modules",
            "-not",
            "*/node_modules/*",
            "-not",
            "__pycache__",
            "-not",
            "*/__pycache__/*",
            "-not",
            "*.tmp",
            "-not",
            "*.spaz",
            "-not",
            "~$*",
            "-not",
            "Thumbs.db",
            "-not",
            "desktop.ini",
            "-not",
            ".DS_Store",
        ]);
        run_captured(&mut c, true, false)?;
    }
    Ok(())
}

/// Extract a single file from `target` to `dest_file` safely, even if `rel` starts with `-` or `@`.
pub fn extract_single_file(target: &Path, rel: &str, stage_dir: &Path, dest_file: &Path) -> Result<()> {
    if !rel.starts_with('-') && !rel.starts_with('@') {
        let res = run_captured(
            command(stage_dir)?
                .arg("x")
                .arg(target)
                .arg(rel)
                .arg("-to")
                .arg(dest_file),
            false,
            false,
        );
        if res.is_ok() && dest_file.is_file() && !dest_file.is_symlink() {
            return Ok(());
        }
    }
    // Fallback for leading `-`/`@` filenames or `-to` edge cases: extract into isolated stage dir.
    let sub = tempfile::tempdir_in(stage_dir)?;
    let mut cmd = command(sub.path())?;
    cmd.arg("x").arg(target);
    if !rel.starts_with('-') && !rel.starts_with('@') {
        cmd.arg("-only").arg(rel);
    }
    run_captured(&mut cmd, false, false)?;
    let extracted = sub.path().join(rel);
    if !extracted.is_file() || extracted.is_symlink() {
        return Err(format!("归档内未找到目标文件：{rel}").into());
    }
    std::fs::rename(extracted, dest_file)?;
    Ok(())
}

/// Strictly select one member. Automatic mode must never fall back to extracting
/// an entire multi-terabyte archive. A UTF-8 list keeps "-" and "@" names out of CLI options.
pub fn extract_exact_file(target: &Path, rel: &str, stage_dir: &Path, dest: &Path) -> Result<()> {
    if !super::catalog::safe(rel) || rel.contains(['\n','\r']) || dest.try_exists()? { return Err("工作文件路径或提取目标无效".into()); }
    let tmp = tempfile::tempdir_in(stage_dir)?;
    let list = tmp.path().join("select.txt");
    let one = tmp.path().join("data");
    std::fs::write(&list,format!("{rel}\n"))?;
    let mut cmd=command(tmp.path())?;
    cmd.arg("x").arg(target).arg("-listfrom").arg(list).arg("-to").arg(&one);
    run_captured(&mut cmd, false, false)?;
    super::conflicts::local_file(&one)?;
    // Same-volume, non-replacing installation inside the local staging area.
    let handle=super::conflicts::open_local(&one,true)?;
    super::conflicts::relocate(&handle,&one,dest)?;
    Ok(())
}

/// Extract a selected list of relative paths into `stage_dir` in batched zpaqfranz calls
/// (avoiding O(N) process spawns). Falls back to full extract if any path starts with `-`/`@`.
pub fn extract_selected_to_stage(
    target: &Path,
    rel_paths: &[String],
    stage_dir: &Path,
    sequential: bool,
) -> Result<()> {
    if rel_paths.is_empty() {
        return Ok(());
    }
    let has_flag_like = rel_paths
        .iter()
        .any(|r| r.starts_with('-') || r.starts_with('@'));
    if has_flag_like {
        return extract_all_to_stage(target, stage_dir, sequential, false);
    }
    let batches = batch_pack_args(rel_paths, 20_000);
    for batch in batches {
        let mut cmd = command(stage_dir)?;
        cmd.arg(if sequential { "xx" } else { "x" })
            .arg(target)
            .arg("-only")
            .args(&batch);
        run_captured(&mut cmd, false, false)?;
    }
    Ok(())
}

pub fn extract_all_to_stage(
    target: &Path,
    stage_dir: &Path,
    sequential: bool,
    recover: bool,
) -> Result<()> {
    let mut cmd = command(stage_dir)?;
    cmd.arg(if sequential && !recover { "xx" } else { "x" })
        .arg(target);
    if recover {
        cmd.arg("-recover");
    }
    let res = run_captured(&mut cmd, false, false);
    if !recover {
        res?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_terse_csv_output_including_spaces_cjk_and_leading_dash() {
        let lines = vec![
            "2026-12-27 12:25:45\tA....\t5\t>999%\t+\t-top.txt".to_owned(),
            "2026-12-27 12:25:45\tA....\t128\t50%\t+\tsub dir/中文 文件.psd".to_owned(),
            "2026-12-27 12:25:45\tD....\t0\t0%\t+\tsub dir".to_owned(),
            "2026-12-27 12:25:45\tA....\t10\t100%\t-\tdeleted.txt".to_owned(),
        ];
        let map = parse_terse_csv_list(&lines).unwrap();
        assert_eq!(map.len(), 2);
        assert_eq!(map["-top.txt"].size, 5);
        assert_eq!(map["sub dir/中文 文件.psd"].size, 128);
        assert!(!map.contains_key("deleted.txt"));
        assert!(!map.contains_key("sub dir"));
    }

    #[test]
    fn legacy_chunk_listing_preserves_large_updated_unicode_files_and_tombstones() {
        // zpaqfranz 65.23t real terse CSV uses dots in sizes and # for updated files.
        let row = |size: &str, status: &str, path: &str| {
            format!("2026-12-27 12:25:45\tA....\t{size}\t100%\t{status}\t{path}")
        };
        let mut rows = vec![
            row("70", "+", "tiny.txt"),
            row("1.000", "+", "0/临界.bin"),
            row("1.254.356", "#", "0/更新 设计稿.psd"),
            row("25,287,206,773", "+", "large-file"),
            row("0", "+", "empty"),
            row("1.024", "+", "gone"),
        ];
        rows.push("deleted/inacessible\t.....\t0\tdel\t-\tgone".into());
        let listing = parse_terse_csv_list(&rows).unwrap();
        assert_eq!(listing.len(), 5);
        assert_eq!(listing["0/临界.bin"].size, 1000);
        assert_eq!(listing["0/更新 设计稿.psd"].size, 1254356);
        assert_eq!(listing["large-file"].size, 25287206773);
        assert!(!listing.contains_key("gone"));
    }

    #[test]
    fn malformed_or_duplicate_rows_fail_the_whole_catalog() {
        let valid = "2026-12-27 12:25:45\tA....\t70\t100%\t+\ttiny.txt".to_string();
        for malformed in ["1.23", "1.000,123", "1e3", "18446744073709551616", "", "1..003"] {
            let bad = format!("2026-12-27 12:25:45\tA....\t{malformed}\t99%\t+\tbig.psd");
            assert!(parse_terse_csv_list(&[valid.clone(), bad]).is_err());
        }
        for bad in [valid.clone(), "short".into(), valid.replace("\t+\t", "\t?\t"),
                    valid.replace("12:25:45", "bad time"), format!("{valid}\tbad field")] {
            assert!(parse_terse_csv_list(&[valid.clone(), bad]).is_err());
        }
    }

    #[test]
    fn batches_large_path_lists_under_limit() {
        let items: Vec<String> = (0..100)
            .map(|i| format!("very/long/folder/path/file_{i:03}.psd"))
            .collect();
        let batches = batch_pack_args(&items, 400);
        assert!(batches.len() > 5);
        assert_eq!(batches.iter().map(Vec::len).sum::<usize>(), 100);
    }

    #[test]
    fn prefixes_dash_and_at_pack_args() {
        assert_eq!(cli_pack_arg("-素材/a.psd"), "./-素材/a.psd");
        assert_eq!(cli_pack_arg("@2x.png"), "./@2x.png");
        assert_eq!(cli_pack_arg("normal/a.psd"), "normal/a.psd");
    }
}
