//! Recognise only siblings of the current archive. Discovery never reads volume data.
//! Isolation accepts a fresh comparison against the exact pair the user reviewed.
use super::{engine::Result, lock_paths, tx};
use crate::core::fs_walk::{check_library_ancestors, existing_library_path};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, io, path::Path};

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    project: String,
    rel: String,
    original: String,
    digest: String,
}

// Some clients append another counter on each retry, e.g. " (1)（2）".
fn counters(mut text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    while !text.is_empty() {
        let Some((digits, tail)) = text
            .strip_prefix('(')
            .and_then(|s| s.split_once(')'))
            .or_else(|| text.strip_prefix('（').and_then(|s| s.split_once('）')))
        else {
            return false;
        };
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) {
            return false;
        }
        text = tail.trim_start();
    }
    true
}

fn canonical_stem<'a>(stem: &'a str, base: &str) -> Option<&'a str> {
    let suffix = stem.get(base.len()..)?;
    if !stem.get(..base.len())?.eq_ignore_ascii_case(base) {
        return None;
    }
    let len = if let Some(rest) = suffix.strip_prefix('_') {
        if rest
            .get(..5)
            .is_some_and(|s| s.eq_ignore_ascii_case("index"))
        {
            6
        } else {
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            if digits == 0 {
                return None;
            }
            1 + digits
        }
    } else {
        0
    };
    let extra = suffix[len..].trim_start();
    let numbered = counters(extra);
    let lower = extra.to_lowercase();
    let tagged = extra.starts_with(['-', '(', '（', '.', '_'])
        && (lower.contains("conflict")
            || lower.contains("冲突")
            || lower.contains("副本")
            || lower.starts_with("-pc")
            || lower.starts_with("-desktop-")
            || lower.starts_with("-laptop-")
            || (len > 0 && extra.starts_with('-') && extra.len() > 1));
    (numbered || tagged).then(|| &stem[..base.len() + len])
}

fn original_name(file: &str, base: &str, manifest: bool) -> Option<String> {
    let (stem, ext) = file.rsplit_once('.')?;
    // The synchronized backup indexes can conflict independently of data volumes.
    // Recognize only copies of the exact backup index stem, never arbitrary .txt files.
    if !manifest && (ext.eq_ignore_ascii_case("index") || ext.eq_ignore_ascii_case("txt")) {
        let prefix=stem.get(..base.len())?;
        if !prefix.eq_ignore_ascii_case(base) { return None; }
        let suffix=stem.get(base.len()..)?.strip_prefix('_')?;
        let (id, rest)=suffix.split_once('_')?;
        if id.is_empty() || !id.bytes().all(|c| c.is_ascii_digit()) || !rest.get(..6)?.eq_ignore_ascii_case("backup") { return None; }
        let backup_base=format!("{prefix}_{id}_{}", &rest[..6]);
        let canonical=canonical_stem(stem,&backup_base)?;
        if !canonical.eq_ignore_ascii_case(&backup_base) {return None;}
        return Some(format!("{canonical}.{}",ext.to_ascii_lowercase()));
    }
    let expected = if manifest { "json" } else { "zpaq" };
    if !ext.eq_ignore_ascii_case(expected) {
        return None;
    }
    let canonical = canonical_stem(stem, base)?;
    if manifest && !canonical.eq_ignore_ascii_case(base) {
        return None;
    }
    Some(format!("{canonical}.{expected}"))
}

fn pairs(root: &Path, name: &str) -> Result<Vec<(String, String)>> {
    let base = name
        .rsplit_once('.')
        .filter(|(s, ext)| {
            !s.is_empty() && !s.contains(['/', '\\', ':']) && ext.eq_ignore_ascii_case("zpaq")
        })
        .ok_or("归档名称无效")?
        .0;
    let mut result = vec![];
    for (prefix, stem) in [("", base), (".filelane/", "archive")] {
        let dir = root.join(prefix);
        if !existing_library_path(&dir)? {
            continue;
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let file = entry.file_name();
            let Some(file) = file.to_str() else { continue };
            if let Some(original) = original_name(file, stem, !prefix.is_empty()) {
                result.push((format!("{prefix}{file}"), format!("{prefix}{original}")));
            }
        }
    }
    result.sort();
    Ok(result)
}

pub fn names(root: &Path, meta: &Value) -> Result<Vec<String>> {
    Ok(detect(root, meta)?.into_iter().map(|p| p.0).collect())
}

fn detect(root: &Path, meta: &Value) -> Result<Vec<(String, String)>> {
    let default = format!(
        "{}.zpaq",
        root.file_name()
            .and_then(|n| n.to_str())
            .ok_or("项目名称无效")?
    );
    let name = meta["archive"]["archiveFileName"]
        .as_str()
        .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
        .unwrap_or(&default);
    pairs(root, name)
}

pub fn require_clear(root: &Path, meta: &Value) -> Result<()> {
    if let Some((file, _)) = detect(root, meta)?.first() {
        return Err(format!(
            "发现疑似同步冲突「{file}」，已暂停写入。请打开「归档冲突与同步」核对副本。"
        )
        .into());
    }
    Ok(())
}

pub(super) fn local_file(path: &Path) -> Result<fs::Metadata> {
    check_library_ancestors(path)?;
    let m = path.symlink_metadata()?;
    if !m.is_file() {
        return Err("不是常规文件".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        if m.file_attributes()
            & (FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
            != 0
        {
            return Err("云端文件未就绪，请先保留在本机".into());
        }
    }
    Ok(m)
}

pub(super) fn open_local(path: &Path, moving: bool) -> Result<fs::File> {
    local_file(path)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::{Foundation::GENERIC_READ, Storage::FileSystem::*};
        options
            .share_mode(FILE_SHARE_READ)
            .access_mode(GENERIC_READ | if moving { DELETE } else { 0 });
    }
    #[cfg(not(windows))]
    let _ = moving;
    Ok(options.open(path)?)
}

fn digest(mut file: &fs::File) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn inspect(
    root: &Path,
    rel: &str,
    original: &str,
    compare: bool,
    row: &mut Value,
    originals: &mut HashMap<String, (fs::File, String)>,
) -> Result<&'static str> {
    let copy = root.join(rel);
    let source = root.join(original);
    let len = local_file(&copy)?.len();
    row["bytes"] = json!(len);
    if !existing_library_path(&source)? {
        return Ok("missing");
    }
    let size = local_file(&source)?.len();
    row["originalBytes"] = json!(size);
    if len != size {
        return Ok("different");
    }
    if !compare {
        return Ok("pending");
    }
    // Keep the original open while its siblings are compared. A large volume
    // with many numbered copies only needs one full read during this scan.
    if !originals.contains_key(original) {
        let a = open_local(&source, false)?;
        let sha = digest(&a)?;
        originals.insert(original.into(), (a, sha));
    }
    let sha = &originals[original].1;
    let b = open_local(&copy, false)?;
    if *sha != digest(&b)? {
        return Ok("different");
    }
    row["digest"] = json!(sha);
    Ok("identical")
}

pub fn scan(library: &Path, compare: bool) -> Result<Value> {
    let mut rows = vec![];
    let mut errors = vec![];
    let projects = super::super::scan::scan_lock_projects(library)?;
    for (name, valid) in &projects {
        let root = library.join(name);
        let result = (|| -> Result<()> {
            valid.as_ref().map_err(|e| e.clone())?;
            let guard = tx::project_lock(&root);
            let _read = guard.try_read().map_err(|_| "正在写入归档")?;
            let meta = lock_paths::catalog_for_lock(&root)?;
            let mut originals = HashMap::new();
            for (rel, original) in detect(&root, &meta)? {
                let mut row = json!({"project":name,"rel":rel,"original":original});
                match inspect(&root, &rel, &original, compare, &mut row, &mut originals) {
                    Ok(status) => row["status"] = json!(status),
                    Err(e) => {
                        row["status"] = json!("unknown");
                        row["reason"] = json!(e.to_string());
                    }
                }
                rows.push(row);
            }
            Ok(())
        })();
        if let Err(e) = result {
            errors.push(format!("{name} · {e}"));
        }
    }
    Ok(json!({"rows":rows,"errors":errors,"projects":projects.len()}))
}

// Rename the same open, write-denying handle whose content was just checked.
// The zeroed ReplaceIfExists flag disallows overwrites. No copy/delete fallback.
#[cfg(windows)]
pub(super) fn relocate(file: &fs::File, _src: &Path, dst: &Path) -> Result<()> {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    let name: Vec<u16> = dst.as_os_str().encode_wide().collect();
    let bytes = name.len() * 2;
    let len = std::mem::size_of::<FILE_RENAME_INFO>() + bytes;
    let mut buf = vec![0usize; len.div_ceil(std::mem::size_of::<usize>())];
    let info = buf.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // SAFETY: word-aligned storage holds the fixed header plus the entire UTF-16 tail.
    unsafe {
        (*info).FileNameLength = bytes as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            std::ptr::addr_of_mut!((*info).FileName).cast::<u16>(),
            name.len(),
        );
        if SetFileInformationByHandle(
            file.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            len as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error().into());
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn relocate(file: &fs::File, src: &Path, dst: &Path) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let opened = file.metadata()?;
    let current = local_file(src)?;
    if (opened.dev(), opened.ino()) != (current.dev(), current.ino()) || dst.try_exists()? {
        return Err("文件已变化或目标已存在".into());
    }
    fs::rename(src, dst)?;
    Ok(())
}

fn isolate_one(root: &Path, item: &Selection, out: &Path) -> Result<()> {
    let guard = tx::project_lock(root);
    let _write = guard.try_write().map_err(|_| "项目正在使用中")?;
    let meta = lock_paths::catalog_for_lock(root)?;
    if !detect(root, &meta)?.contains(&(item.rel.clone(), item.original.clone())) {
        return Err("副本名称或项目清单已变化，请重新扫描".into());
    }
    let src = root.join(&item.rel);
    let original = open_local(&root.join(&item.original), false)?;
    let copy = open_local(&src, true)?;
    if digest(&original)? != item.digest || digest(&copy)? != item.digest {
        return Err("内容发生变化，已保留副本".into());
    }
    let dst = out.join(&item.project).join(&item.rel);
    let parent = dst.parent().ok_or("隔离路径无效")?;
    fs::create_dir_all(parent)?;
    check_library_ancestors(parent)?;
    relocate(&copy, &src, &dst)
}

pub fn isolate(library: &Path, destination: &Path, items: &[Selection]) -> Result<Value> {
    if items.is_empty() || !destination.is_absolute() || !destination.is_dir() {
        return Err("请选择副本及隔离目录".into());
    }
    check_library_ancestors(destination)?;
    let dest = super::engine::normalize_path_key(destination);
    let lib = super::engine::normalize_path_key(library);
    if dest == lib || dest.starts_with(&format!("{}/", lib.trim_end_matches('/'))) {
        return Err("隔离目录必须位于项目库外，请选择同一磁盘上未参与同步的目录".into());
    }
    let projects = super::super::scan::scan_lock_projects(library)?;
    let out = tempfile::Builder::new()
        .prefix("FileLane-quarantine-")
        .tempdir_in(destination)?
        .keep();
    let mut errors = vec![];
    let mut moved = vec![];
    for item in items {
        if !projects
            .iter()
            .any(|(p, ok)| p == &item.project && ok.is_ok())
        {
            errors.push(format!("项目无法核验：{}", item.project));
            continue;
        }
        match isolate_one(&library.join(&item.project), item, &out) {
            Ok(()) => moved.push(item),
            Err(e) => errors.push(format!("{} / {} · {e}", item.project, item.rel)),
        }
    }
    Ok(json!({"path":out,"moved":moved,"errors":errors}))
}
