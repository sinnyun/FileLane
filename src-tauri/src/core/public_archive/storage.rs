use super::{PUBLIC_ARCHIVE_FILENAME, PublicArchiveStoreFile, default_store};
use crate::core::fs_walk::{check_library_ancestors, check_library_path, existing_library_path};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

const LOCATION: &str = "public-archive-location.json";
type Loaded = (PathBuf, PublicArchiveStoreFile);

fn prepare_json(
    path: &Path,
    value: &impl serde::Serialize,
) -> Result<tempfile::NamedTempFile, String> {
    checked_exists(path)?;
    if path.is_dir() {
        return Err(format!("预期文件而非文件夹：{}", path.display()));
    }
    let dir = path.parent().ok_or("资产库路径缺少父目录")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer_pretty(&mut tmp, value).map_err(|e| e.to_string())?;
    tmp.flush()
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    Ok(tmp)
}

fn publish_json(tmp: tempfile::NamedTempFile, path: &Path, create: bool) -> Result<(), String> {
    if create {
        tmp.persist_noclobber(path)
    } else {
        tmp.persist(path)
    }
    .map_err(|e| format!("无法保存资产库 {}：{}", path.display(), e.error))?;
    Ok(())
}

fn write_json(path: &Path, value: &impl serde::Serialize, create: bool) -> Result<(), String> {
    publish_json(prepare_json(path, value)?, path, create)
}

fn checked_exists(path: &Path) -> Result<bool, String> {
    existing_library_path(path).map_err(|e| format!("{}：{e}", path.display()))
}

// Serialize read/modify/write across windows and FileLane processes with the same profile.
// Reads need no lock: index and locator are always replaced atomically.
fn mutation_lock(config: &Path) -> Result<fs::File, String> {
    checked_exists(config)?;
    fs::create_dir_all(config).map_err(|e| e.to_string())?;
    let path = config.join(".public-archive.write-lock");
    checked_exists(&path)?;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|e| format!("无法打开档案写入锁：{e}"))?;
    file.try_lock()
        .map_err(|e| format!("资产库正在写入或无法上锁，请稍后重试：{e}"))?;
    Ok(file)
}

fn archive_lock(config: &Path, dir: &Path) -> Result<Option<fs::File>, String> {
    if config.canonicalize().map_err(|e| e.to_string())?
        == dir.canonicalize().map_err(|e| e.to_string())?
    {
        Ok(None) // same file as the caller's profile lock
    } else {
        mutation_lock(dir).map(Some)
    }
}

fn validate_ids(store: &PublicArchiveStoreFile) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    if store
        .entries
        .iter()
        .any(|entry| entry.id.trim().is_empty() || !ids.insert(&entry.id))
    {
        return Err("资产库含有空白或重复的条目标识；原清单未更改".into());
    }
    Ok(())
}

fn read_index(path: &Path) -> Result<PublicArchiveStoreFile, String> {
    check_library_ancestors(path).map_err(|e| e.to_string())?;
    let bytes = fs::read(path).map_err(|e| format!("无法读取资产库 {}：{e}", path.display()))?;
    let store: PublicArchiveStoreFile = serde_json::from_slice(&bytes)
        .map_err(|e| format!("资产库格式错误 {}：{e}", path.display()))?;
    if !matches!(store.version, 1 | 2) {
        return Err(format!("不支持的资产库版本 {}", store.version));
    }
    validate_ids(&store)?;
    Ok(store)
}

fn directory_entry(entry: &crate::shared::domain::PublicArchiveEntry) -> bool {
    entry.file_meta.as_ref().and_then(|m| m.is_directory) == Some(true)
}

// No overwrite, even if multiple stored entries use the same source name.
// Also never link the archive inode to a source inode (including hard-linked sources).
pub(crate) fn copy_new(source: &Path, dest: &Path) -> Result<u64, String> {
    let mut from =
        fs::File::open(source).map_err(|e| format!("无法读取 {}：{e}", source.display()))?;
    let mut to =
        fs::File::create_new(dest).map_err(|e| format!("无法新建 {}：{e}", dest.display()))?;
    let bytes = std::io::copy(&mut from, &mut to)
        .map_err(|e| format!("无法收录 {}：{e}", source.display()))?;
    to.sync_all()
        .map_err(|e| format!("无法保存 {}：{e}", dest.display()))?;
    Ok(bytes)
}

// A folder drag derives its source from the indexed file and its collection suffix.
fn validate_collections(store: &PublicArchiveStoreFile) -> Result<(), String> {
    let mut roots = std::collections::HashMap::new();
    let mut labels = std::collections::HashMap::new();
    for entry in &store.entries {
        match (
            &entry.collection,
            &entry.collection_path,
            &entry.source_path,
        ) {
            (None, None, _) if !directory_entry(entry) => continue,
            (Some(name), Some(suffix), Some(raw))
                if !name.trim().is_empty()
                    && !name.contains(['/', '\\'])
                    && name != "."
                    && name != ".."
                    && !suffix.contains('\\')
                    && ((suffix.is_empty() && directory_entry(entry))
                        || suffix.split('/').all(|s| !matches!(s, "" | "." | ".."))) =>
            {
                let mut components = Path::new(raw).components();
                if components.next() == Some(Component::Normal("files".as_ref()))
                    && matches!(components.next(), Some(Component::Normal(_)))
                    && matches!(components.next(), Some(Component::Normal(_)))
                    && components.as_path() == Path::new(suffix)
                    && Path::new(suffix)
                        .components()
                        .all(|c| matches!(c, Component::Normal(_)))
                {
                    let root: PathBuf = Path::new(raw).components().take(3).collect();
                    if roots
                        .insert(name, root.clone())
                        .is_some_and(|previous| previous != root)
                        || labels
                            .insert(root, name)
                            .is_some_and(|previous| previous != name)
                    {
                        return Err("同一资料夹的条目必须使用一致的实体目录与名称".into());
                    }
                    continue;
                }
            }
            _ => {}
        }
        return Err(format!("资料目录与文件路径不匹配：{}", entry.title));
    }
    Ok(())
}

// Desktop callers see absolute paths. The portable index only contains paths within this folder.
fn open_folder(dir: &Path) -> Result<Loaded, String> {
    let path = dir.join(PUBLIC_ARCHIVE_FILENAME);
    hydrate(dir, path.clone(), read_index(&path)?)
}

fn hydrate(dir: &Path, path: PathBuf, mut store: PublicArchiveStoreFile) -> Result<Loaded, String> {
    if store.version == 2 {
        validate_collections(&store)?;
        for entry in &mut store.entries {
            let is_dir = directory_entry(entry);
            if let Some(raw) = &mut entry.source_path {
                let relative = Path::new(raw);
                if !relative.starts_with("files")
                    || relative.components().count() < 3
                    || !relative
                        .components()
                        .all(|c| matches!(c, Component::Normal(_)))
                {
                    return Err(format!("资产库的文件路径无效：{raw}"));
                }
                let full = dir.join(relative);
                // Missing assets remain editable; redirected ancestors and a file
                // replaced by a directory must never reach directory-drag callers.
                if checked_exists(&full)?
                    && (is_dir != full.metadata().map_err(|e| e.to_string())?.is_dir())
                {
                    return Err(format!("档案条目类型与磁盘不符：{}", full.display()));
                }
                *raw = full.to_string_lossy().into_owned();
            }
        }
    }
    store.storage_dir = Some(dir.to_string_lossy().into_owned());
    Ok((path, store))
}

pub fn load_store(config_dir: &Path) -> Result<Loaded, String> {
    let location = config_dir.join(LOCATION);
    if checked_exists(&location)? {
        let dir: PathBuf = serde_json::from_slice(&fs::read(location).map_err(|e| e.to_string())?)
            .map_err(|e| format!("档案文件夹配置损坏：{e}"))?;
        return open_folder(&dir);
    }
    let path = config_dir.join(PUBLIC_ARCHIVE_FILENAME);
    if !checked_exists(&path)? {
        return Ok((path, default_store()));
    }
    let store = read_index(&path)?;
    if let Some(dir) = store.storage_dir.as_deref().filter(|s| !s.is_empty()) {
        return open_folder(Path::new(dir));
    }
    if store.version == 2 {
        return open_folder(config_dir);
    }
    Ok((path, store))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub directory: String,
    pub paths: Option<Vec<PathBuf>>,
    pub group: String,
    pub tags: Vec<String>,
    pub batch_id: String,
    pub timestamp: String,
}

fn stage_dir(dir: &Path) -> Result<tempfile::TempDir, String> {
    let files = dir.join("files");
    checked_exists(&files)?;
    fs::create_dir_all(&files)
        .and_then(|_| check_library_path(&files))
        .map_err(|e| e.to_string())?;
    tempfile::Builder::new()
        .prefix("item-")
        .tempdir_in(&files)
        .map_err(|e| e.to_string())
}

pub(crate) fn collect_files(path: &Path, output: &mut Vec<PathBuf>) -> Result<(), String> {
    check_library_path(path).map_err(|e| format!("{}：{e}", path.display()))?;
    if path.is_file() {
        output.push(path.to_path_buf());
    } else if path.is_dir() {
        let mut has_children = false;
        for child in fs::read_dir(path).map_err(|e| format!("{}：{e}", path.display()))? {
            let child = child.map_err(|e| e.to_string())?;
            if child.file_name() != ".filelane" && child.file_name() != ".git" {
                has_children = true;
                collect_files(&child.path(), output)?;
            }
        }
        if !has_children {
            output.push(path.to_path_buf());
        }
    } else {
        return Err(format!("不支持此文件系统条目：{}", path.display()));
    }
    Ok(())
}

pub fn import_files(config_dir: &Path, req: ImportRequest) -> Result<serde_json::Value, String> {
    use serde_json::json;
    let mut req = req;
    let paths = import_paths(&mut req);
    let _lock = mutation_lock(config_dir)?;
    let (_, active) = load_store(config_dir)?;
    if active.storage_dir.as_deref() != Some(&req.directory) || active.version != 2 {
        return Err("请重新选择档案文件夹".into());
    }
    let dir = Path::new(&req.directory);
    let _archive_lock = archive_lock(config_dir, dir)?;
    let (_, mut store) = open_folder(dir)?;
    let names: std::collections::BTreeSet<_> = store
        .entries
        .iter()
        .filter_map(|entry| entry.collection.clone())
        .collect();
    let (mut entries, staged) = stage_import(&req, paths, names)?;
    let count = entries.len();
    if count > 0 {
        entries.append(&mut store.entries);
        store.entries = entries;
        store.updated_at = revision_after(&store.updated_at)?;
        store = write_folder(dir, &store, false)?.1;
        for stage in staged {
            let _ = stage.keep();
        }
    }
    Ok(json!({"store":store,"count":count}))
}

pub(crate) fn import_paths(req: &mut ImportRequest) -> Vec<PathBuf> {
    match req.paths.take() {
        Some(paths) => paths,
        None => rfd::FileDialog::new()
            .set_title("选择要导入的素材（可多选）")
            .pick_files()
            .unwrap_or_default(),
    }
}

type StagedImport = (Vec<crate::shared::domain::PublicArchiveEntry>, Vec<tempfile::TempDir>);

// Keep the file copies temporary until the caller commits its own index (JSON or SQLite).
pub(crate) fn stage_import(
    req: &ImportRequest,
    paths: Vec<PathBuf>,
    mut names: std::collections::BTreeSet<String>,
) -> Result<StagedImport, String> {
    use crate::shared::domain::{PublicArchiveEntry, PublicArchiveFileMeta, PublicArchiveKind};
    let dir = Path::new(&req.directory);
    let archive_root = dir.canonicalize().map_err(|e| e.to_string())?;
    let mut batches = std::collections::BTreeMap::<PathBuf, Vec<PathBuf>>::new();
    let mut folders = std::collections::BTreeSet::new();
    let mut selected = Vec::new();
    for path in paths {
        check_library_ancestors(&path).map_err(|e| e.to_string())?;
        let canonical = path
            .canonicalize()
            .map_err(|e| format!("{}：{e}", path.display()))?;
        if !path.is_absolute()
            || canonical.starts_with(&archive_root)
            || archive_root.starts_with(&canonical)
        {
            return Err("请从档案文件夹以外导入，不能导入档案库自身或它的上级目录".into());
        }
        selected.push((canonical, path));
    }
    selected.sort_by(|a, b| a.0.cmp(&b.0));
    let mut seen = std::collections::BTreeSet::<PathBuf>::new();
    for (canonical, path) in selected {
        if canonical.ancestors().any(|part| seen.contains(part)) {
            continue;
        }
        seen.insert(canonical);
        let root = if path.is_dir() {
            if path.file_name().is_none() {
                return Err("请选取具体资料文件夹".into());
            }
            folders.insert(path.clone());
            path.as_path()
        } else {
            path.parent().ok_or("文件缺少目录")?
        };
        collect_files(&path, batches.entry(root.to_owned()).or_default())?;
    }
    let mut staged = Vec::new();
    let mut entries = Vec::new();
    for (root, mut paths) in batches {
        if paths.is_empty() {
            continue;
        }
        paths.sort();
        paths.dedup();
        let stage = stage_dir(dir)?;
        let collection = folders.contains(&root).then(|| {
            let base = root.file_name().unwrap_or_default().to_string_lossy();
            let mut name = base.to_string();
            let mut suffix = 2;
            while !names.insert(name.clone()) {
                name = format!("{base} ({suffix})");
                suffix += 1;
            }
            name
        });
        let target = match &collection {
            Some(_) => stage.path().join(root.file_name().ok_or("缺少资料名称")?),
            None => stage.path().to_owned(),
        };
        for source in paths {
            let relative = source.strip_prefix(&root).map_err(|e| e.to_string())?;
            if !relative
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
            {
                return Err("文件路径无效".into());
            }
            let dest = if relative.as_os_str().is_empty() {
                target.clone()
            } else {
                target.join(relative)
            };
            fs::create_dir_all(dest.parent().ok_or("文件缺少目标目录")?)
                .map_err(|e| e.to_string())?;
            let is_dir = source.is_dir();
            let bytes = if is_dir {
                fs::create_dir(&dest)
                    .map_err(|e| format!("无法收录目录 {}：{e}", source.display()))?;
                None
            } else {
                Some(copy_new(&source, &dest)?)
            };
            let mtime_ms = source
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            entries.push(PublicArchiveEntry {
                id: format!("pub-{}-{}", req.batch_id, entries.len()),
                collection: collection.clone(),
                collection_path: collection
                    .as_ref()
                    .map(|_| relative.to_string_lossy().replace('\\', "/")),
                kind: PublicArchiveKind::Asset,
                title: (if is_dir {
                    source.file_name()
                } else {
                    source.file_stem()
                })
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
                category: req.group.clone(),
                tags: req.tags.clone(),
                source_path: Some(dest.to_string_lossy().into_owned()),
                file_meta: Some(PublicArchiveFileMeta {
                    ext: source
                        .extension()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_lowercase(),
                    is_directory: is_dir.then_some(true),
                    size_bytes: bytes,
                    mtime_ms,
                    ..Default::default()
                }),
                note: None,
                template_slots: None,
                template_scanned_at: None,
                palette_colors: None,
                origin_project: None,
                storage_mode: None,
                source_id: None,
                folder_ids: None,
                rating: None,
                source_url: None,
                dominant_colors: None,
                disk_identity: None,
                trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
                created_at: req.timestamp.clone(),
                updated_at: req.timestamp.clone(),
            });
        }
        staged.push(stage);
    }
    Ok((entries, staged))
}

// Keep each original basename, including when two projects contain different "logo.png" files.
// Dropping the staging directories rolls back all copies if any import or the index write fails.
fn write_folder(
    dir: &Path,
    store: &PublicArchiveStoreFile,
    create: bool,
) -> Result<Loaded, String> {
    write_folder_then(dir, store, create, None)
}

fn write_folder_then(
    dir: &Path,
    store: &PublicArchiveStoreFile,
    create: bool,
    location: Option<(tempfile::NamedTempFile, &Path)>,
) -> Result<Loaded, String> {
    validate_ids(store)?;
    let path = dir.join(PUBLIC_ARCHIVE_FILENAME);
    let mut portable = store.clone();
    portable.version = 2;
    portable.storage_dir = None;
    let mut staged = Vec::new();
    let mut copied = std::collections::BTreeSet::new();
    let mut bundles = std::collections::BTreeMap::<PathBuf, tempfile::TempDir>::new();
    for entry in &mut portable.entries {
        let is_dir = directory_entry(entry);
        let Some(raw) = &mut entry.source_path else {
            continue;
        };
        let src = Path::new(raw);
        if store.version == 2
            && store.storage_dir.as_deref().map(Path::new) == Some(dir)
            && let Ok(relative) = src.strip_prefix(dir)
            && relative.starts_with("files")
            && relative.components().count() >= 3
            && relative
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            *raw = relative.to_string_lossy().into_owned();
            continue;
        }
        check_library_ancestors(src).map_err(|e| e.to_string())?;
        if (is_dir && (!src.is_dir() || entry.collection.is_none())) || (!is_dir && !src.is_file())
        {
            return Err(format!("无法收录，请检查源文件：{raw}"));
        }
        let name = src.file_name().ok_or("缺少文件名")?;
        let dest = if store.version == 2
            && let Some(old) = &store.storage_dir
            && let Ok(rel) = src.strip_prefix(Path::new(old).join("files"))
            && rel.components().all(|c| matches!(c, Component::Normal(_)))
            && let Some(bundle) = rel.components().next()
        {
            let key = PathBuf::from(bundle.as_os_str());
            if !bundles.contains_key(&key) {
                bundles.insert(key.clone(), stage_dir(dir)?);
            }
            bundles[&key]
                .path()
                .join(rel.strip_prefix(key).map_err(|e| e.to_string())?)
        } else {
            let stage = stage_dir(dir)?;
            let dest = stage.path().join(name);
            staged.push(stage);
            dest
        };
        fs::create_dir_all(dest.parent().ok_or("缺少目录")?).map_err(|e| e.to_string())?;
        if is_dir {
            fs::create_dir_all(&dest).map_err(|e| format!("无法收录目录 {raw}：{e}"))?;
        } else if copied.insert((src.to_owned(), dest.clone())) {
            copy_new(src, &dest)?;
        }
        *raw = dest
            .strip_prefix(dir)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .into_owned();
    }
    staged.extend(bundles.into_values());
    let loaded = hydrate(dir, path.clone(), portable.clone())?;
    // V1 index upgrades and the pointer live in different directories. Stage the
    // pointer first; if it cannot be published, undo only this operation's index.
    let previous = if location.is_some() && !create {
        let mut backup = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        std::io::copy(
            &mut fs::File::open(&path).map_err(|e| e.to_string())?,
            &mut backup,
        )
        .map_err(|e| e.to_string())?;
        backup.as_file().sync_all().map_err(|e| e.to_string())?;
        Some(backup)
    } else {
        None
    };
    write_json(&path, &portable, create)?;
    if let Some((pending, locator)) = location
        && let Err(e) = publish_json(pending, locator, false)
    {
        let restored = if let Some(backup) = previous {
            backup.persist(&path).map(|_| ()).map_err(|e| e.error)
        } else {
            fs::remove_file(&path)
        };
        if let Err(recovery) = restored {
            for stage in staged {
                let _ = stage.keep();
            }
            return Err(format!(
                "{e}；原位置未切换，目标清单仍保留以免丢失资料：{recovery}"
            ));
        }
        return Err(e);
    }
    for stage in staged {
        let _ = stage.keep();
    }
    Ok(loaded)
}

pub fn set_directory(config_dir: &Path, directory: &str) -> Result<Loaded, String> {
    let dir = Path::new(directory);
    if !checked_exists(dir)? || !dir.is_dir() {
        return Err("请选择可用的档案文件夹".into());
    }
    let _lock = mutation_lock(config_dir)?;
    let path = dir.join(PUBLIC_ARCHIVE_FILENAME);
    let locator = config_dir.join(LOCATION);
    let current = load_store(config_dir);
    if let Ok((_, active)) = &current
        && let Some(old) = &active.storage_dir
    {
        let old = Path::new(old).canonicalize().map_err(|e| e.to_string())?;
        let new = dir.canonicalize().map_err(|e| e.to_string())?;
        if new != old && (old.starts_with(&new) || new.starts_with(&old)) {
            return Err("不能将资产库切换到当前档案的上级或内部目录".into());
        }
    }
    let pointer = prepare_json(&locator, &directory)?;
    let _archive_lock = archive_lock(config_dir, dir)?;
    if checked_exists(&path)? {
        let existing = open_folder(dir)?;
        if existing.1.version == 1 {
            write_folder_then(dir, &existing.1, false, Some((pointer, &locator)))
        } else {
            publish_json(pointer, &locator, false)?;
            Ok(existing)
        }
    } else {
        write_folder_then(dir, &current?.1, true, Some((pointer, &locator)))
    }
}

// Generate the store revision on the host, not on the client. It is a real UTC
// timestamp even when two processes edit in the same clock tick or the clock rolls back.
fn revision_after(previous: &str) -> Result<String, String> {
    use chrono::{DateTime, SecondsFormat, TimeDelta, Utc};
    let now = DateTime::<Utc>::from(std::time::SystemTime::now());
    let next = if let Ok(previous) = DateTime::parse_from_rfc3339(previous) {
        let next = previous
            .to_utc()
            .checked_add_signed(TimeDelta::nanoseconds(1))
            .ok_or("档案修订时间无效，请检查清单")?;
        now.max(next)
    } else {
        now
    };
    Ok(next.to_rfc3339_opts(SecondsFormat::Nanos, true))
}

#[cfg(test)]
pub(super) fn save_store(
    config_dir: &Path,
    store: &PublicArchiveStoreFile,
) -> Result<Loaded, String> {
    save_store_checked(config_dir, store, None)
}

pub fn save_store_checked(
    config_dir: &Path,
    store: &PublicArchiveStoreFile,
    expected: Option<&str>,
) -> Result<Loaded, String> {
    let _lock = mutation_lock(config_dir)?;
    let (path, active) = load_store(config_dir)?;
    let _archive_lock = active
        .storage_dir
        .as_ref()
        .map(|dir| archive_lock(config_dir, Path::new(dir)))
        .transpose()?;
    let current = match &active.storage_dir {
        Some(dir) => open_folder(Path::new(dir))?.1,
        None => active,
    };
    if current.storage_dir != store.storage_dir || current.version != store.version {
        return Err("档案文件夹或格式已切换，请刷新后重试".into());
    }
    if expected.is_some_and(|revision| revision != current.updated_at) {
        return Err("资产库已由其他窗口更新；请刷新后重试，未覆盖其他改动".into());
    }
    validate_ids(store)?;
    let mut next = store.clone();
    if expected.is_some() && next != current {
        next.updated_at = revision_after(&current.updated_at)?;
    }
    if let Some(dir) = &current.storage_dir {
        return write_folder(Path::new(dir), &next, false);
    }
    // Old installations may edit or remove stale links before choosing a folder.
    write_json(&path, &next, false)?;
    Ok((path, next))
}

#[cfg(test)]
mod publish_tests {
    use super::*;

    #[test]
    fn failed_location_publish_removes_its_new_index_or_restores_original_v1_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("new");
        fs::create_dir(&dir).unwrap();
        let forbidden_target = temp.path().join("existing-directory");
        fs::create_dir(&forbidden_target).unwrap();
        let mut source = default_store();
        source.updated_at = "old".into();
        let asset = temp.path().join("logo.svg");
        fs::write(&asset, "<svg/>").unwrap();
        source.entries.push(serde_json::from_value(serde_json::json!({"id":"one","kind":"asset","title":"logo","sourcePath":asset,"createdAt":"1","updatedAt":"1"})).unwrap());
        let previous = serde_json::to_vec_pretty(&source).unwrap();
        for create in [true, false] {
            let index = dir.join(PUBLIC_ARCHIVE_FILENAME);
            if !create {
                fs::write(&index, &previous).unwrap();
            }
            let staged = tempfile::NamedTempFile::new_in(temp.path()).unwrap();
            assert!(
                write_folder_then(&dir, &source, create, Some((staged, &forbidden_target)))
                    .is_err()
            );
            if create {
                assert!(!index.exists());
            } else {
                assert_eq!(fs::read(index).unwrap(), previous);
            }
            assert_eq!(fs::read_dir(dir.join("files")).unwrap().count(), 0);
            assert_eq!(fs::read(&asset).unwrap(), b"<svg/>");
        }
    }
}
