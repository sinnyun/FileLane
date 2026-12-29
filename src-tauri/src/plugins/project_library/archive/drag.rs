use super::*;
use crate::{
    core::{file_drag, win_path::to_os_path},
    shared::protocol::LibraryDragRequest,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

// A receiver can open the files asynchronously after OLE returns. Do not evict
// an earlier member of a batch when the next preview exceeds the cache limit.
static RECENT: std::sync::LazyLock<Mutex<HashMap<PathBuf, Instant>>> =
    std::sync::LazyLock::new(Default::default);

pub(super) fn protected(path: &Path) -> bool {
    RECENT
        .lock()
        .is_ok_and(|guard| guard.get(path).is_some_and(|until| *until > Instant::now()))
}

fn members(root: &Path, rels: &[String]) -> Result<Vec<PathBuf>> {
    if !root.is_absolute() || rels.iter().any(|rel| !safe(rel)) {
        return Err("无效的项目文件路径".into());
    }
    Ok(file_drag::paths_for_drag(
        rels.iter()
            .map(|rel| root.join(rel).to_string_lossy().into_owned())
            .collect(),
    )?)
}

fn live_or_missing(root: &Path, paths: &[PathBuf]) -> Result<Vec<usize>> {
    if !root.is_dir() {
        return Err("项目目录不可访问".into());
    }
    ensure_safe_dir(root)?;
    let base = root.canonicalize()?;
    let mut missing = vec![];
    for (index, path) in paths.iter().enumerate() {
        match path.canonicalize() {
            Ok(real) if real.starts_with(&base) => (),
            Ok(_) => return Err(format!("文件不在项目目录内：{}", path.display()).into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing.push(index),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(missing)
}

fn prepare(
    root: &Path,
    cache: &Path,
    mut paths: Vec<PathBuf>,
    cancel: &AtomicBool,
) -> Result<Vec<PathBuf>> {
    let lock = tx::project_lock(root);
    let _read = lock.try_read().map_err(|_| "项目正在写入，请稍后再试")?;
    let missing = live_or_missing(root, &paths)?;
    if missing.is_empty() {
        return Ok(paths);
    }
    let meta = read_catalog(root)?;
    if meta["archive"]["mode"] != "archived" {
        return Err("文件不存在，且未找到有效的归档清单".into());
    }
    if meta["catalogOutOfSync"] == true {
        return Err("归档已变更，请先重建清单再拖出文件".into());
    }
    let name = meta["archive"]["archiveFileName"]
        .as_str()
        .ok_or("归档缺少文件名")?;
    let (target, _) = volumes(root, name)?;
    let records = listed(&meta);
    let removed = catalog::removed_path_set(&meta);
    fs::create_dir_all(cache)?;
    ensure_safe_dir(cache)?;
    let mut todo = vec![];
    let mut protected = HashSet::new();
    for index in missing {
        let rel = paths[index]
            .strip_prefix(root)?
            .to_string_lossy()
            .replace('\\', "/");
        let entry = records
            .get(&rel)
            .filter(|_| !removed.contains(&rel))
            .ok_or_else(|| format!("归档清单中没有可用文件：{rel}"))?;
        let dest = preview_path(cache, &target, &rel, entry)?;
        let size = entry["size"].as_u64().ok_or("清单缺少文件大小")?;
        if !dest.is_file() || dest.metadata()?.len() != size {
            todo.push((rel, dest.clone(), size));
        }
        protected.insert(dest.clone());
        paths[index] = dest;
    }
    {
        let mut recent = RECENT.lock().map_err(|_| "预览缓存不可用")?;
        let now = Instant::now();
        recent.retain(|_, until| *until > now);
        recent.extend(
            protected
                .into_iter()
                .map(|path| (path, now + Duration::from_secs(600))),
        );
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消拖动".into());
    }
    if let [(rel, _, _)] = todo.as_slice() {
        cached_preview(cache, &target, rel, &records[rel])?;
    } else if !todo.is_empty() {
        let stage = tempfile::tempdir_in(cache)?;
        let rels = todo
            .iter()
            .map(|(rel, _, _)| rel.clone())
            .collect::<Vec<_>>();
        engine::extract_selected_to_stage(&target, &rels, stage.path(), false)?;
        let base = stage.path().canonicalize()?;
        for (rel, dest, size) in todo {
            if cancel.load(Ordering::Relaxed) {
                return Err("已取消拖动".into());
            }
            let src = stage.path().join(&rel);
            if src.is_symlink()
                || !src.is_file()
                || !src.canonicalize()?.starts_with(&base)
                || src.metadata()?.len() != size
            {
                return Err(format!("提取文件与清单不符：{rel}").into());
            }
            fs::rename(src, dest)?;
        }
    }
    cache_stats(cache, 512 * 1024 * 1024, None)?;
    Ok(paths)
}

/// Materialize only the indexed contents of mixed/offline folders. No check-out,
/// no writes to the project and no hard links from a temporary copy to an original.
fn prepare_selection(
    root: &Path,
    cache: &Path,
    mut paths: Vec<PathBuf>,
    folder_files: Vec<String>,
    cancel: &AtomicBool,
    stage: &Mutex<Option<tempfile::TempDir>>,
) -> Result<Vec<PathBuf>> {
    if folder_files.is_empty() {
        return prepare(root, cache, paths, cancel);
    }
    let children = members(root, &folder_files)?;
    let selected: HashSet<_> = paths.iter().cloned().collect();
    let mut folders = HashSet::new();
    for child in &children {
        let parent = child
            .ancestors()
            .skip(1)
            .find(|p| selected.contains(*p))
            .ok_or("文件不在所选目录下")?;
        folders.insert(parent.to_owned());
    }
    let mut files: Vec<_> = paths
        .iter()
        .filter(|p| !folders.contains(*p))
        .cloned()
        .collect();
    let first_child = files.len();
    files.extend(children.iter().cloned());
    let resolved = prepare(root, cache, files, cancel)?;
    fs::create_dir_all(cache)?;
    ensure_safe_dir(cache)?;
    let tmp = tempfile::tempdir_in(cache)?;
    for (child, src) in children.iter().zip(&resolved[first_child..]) {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消拖动".into());
        }
        let dest = tmp.path().join(child.strip_prefix(root)?);
        fs::create_dir_all(dest.parent().ok_or("目录路径无效")?)?;
        copy_new(src, &dest)?;
    }
    let mut standalone = resolved[..first_child].iter();
    for item in &mut paths {
        *item = if folders.contains(item) {
            tmp.path().join(item.strip_prefix(root)?)
        } else {
            standalone.next().ok_or("拖出文件数量不符")?.clone()
        };
    }
    *stage.lock().map_err(|_| "无法保留临时目录")? = Some(tmp);
    Ok(paths)
}

pub async fn handle(
    cache_dir: PathBuf,
    req: LibraryDragRequest,
) -> std::result::Result<bool, String> {
    let root = to_os_path(req.root);
    let mut rels = req.rels;
    let legacy = req.rel.is_some();
    rels.extend(req.rel);
    let paths = members(&root, &rels).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        if req.offline || legacy || !req.folder_files.is_empty() {
            let inputs = paths.clone();
            let stage = std::sync::Arc::new(Mutex::new(None));
            let output = stage.clone();
            let result = file_drag::run(
                paths,
                Some(Box::new(move |cancel| {
                    prepare_selection(
                        &root,
                        &cache_dir.join("library-extract"),
                        inputs,
                        req.folder_files,
                        &cancel,
                        &output,
                    )
                    .map_err(|e| e.to_string())
                })),
            )
            .await;
            if let Some(tmp) = stage.lock().ok().and_then(|mut guard| guard.take()) {
                let accepted = matches!(result, Ok(true));
                tokio::spawn(async move {
                    if accepted {
                        // Some receivers finish reading the folder after acknowledging the drop.
                        tokio::time::sleep(Duration::from_secs(600)).await;
                    }
                    let _ = tokio::task::spawn_blocking(move || drop(tmp)).await;
                });
            }
            return result;
        }
        let paths = tokio::task::spawn_blocking(move || {
            if !live_or_missing(&root, &paths)
                .map_err(|e| e.to_string())?
                .is_empty()
            {
                return Err("文件已不存在，请刷新项目后重试".to_string());
            }
            Ok(paths)
        })
        .await
        .map_err(|e| e.to_string())??;
        file_drag::run(paths, None).await
    }
    #[cfg(not(windows))]
    {
        let _ = (cache_dir, legacy, paths);
        Err("当前平台不支持原生文件拖放".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archived_and_live_files_keep_order_names_and_cache_leases() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let cache = root.join("cache");
        fs::create_dir(&cache).unwrap();
        let live = root.join("本地.txt");
        fs::write(&live, b"live").unwrap();
        let meta = json!({
            "archive":{"mode":"archived","archiveFileName":"files.zpaq"},
            "groups":[{"files":[
                {"relPath":"a/item.png","size":1,"mtimeMs":10},
                {"relPath":"b/item.png","size":1,"mtimeMs":11}
            ]}]
        });
        fs::create_dir(root.join(".filelane")).unwrap();
        fs::write(root.join(".filelane/archive.json"), meta.to_string()).unwrap();
        let mut expected = vec![];
        for (rel, entry) in listed(&meta) {
            let output = preview_path(&cache, &root.join("files.zpaq"), &rel, &entry).unwrap();
            fs::write(&output, b"x").unwrap();
            expected.push(output);
        }
        expected.insert(1, live);
        let inputs = members(
            root,
            &["a/item.png".into(), "本地.txt".into(), "b/item.png".into()],
        )
        .unwrap();
        let actual = prepare(root, &cache, inputs, &AtomicBool::new(false)).unwrap();
        assert_eq!(actual, expected);
        cache_stats(&cache, 0, None).unwrap();
        assert!(actual.iter().all(|p| p.exists()));

        fs::create_dir(root.join("a")).unwrap();
        fs::write(root.join("a/local.txt"), b"local").unwrap();
        let stage = Mutex::new(None);
        let folder = prepare_selection(
            root,
            &cache,
            members(root, &["a".into(), "本地.txt".into()]).unwrap(),
            vec!["a/item.png".into(), "a/local.txt".into()],
            &AtomicBool::new(false),
            &stage,
        )
        .unwrap();
        assert_eq!(folder[1], root.join("本地.txt"));
        assert_ne!(folder[0], root.join("a"));
        assert_eq!(fs::read(folder[0].join("item.png")).unwrap(), b"x");
        assert_eq!(fs::read(folder[0].join("local.txt")).unwrap(), b"local");
        assert!(!root.join("a/item.png").exists());
        assert!(
            prepare_selection(
                root,
                &cache,
                vec![root.join("a")],
                vec!["b/item.png".into()],
                &AtomicBool::new(false),
                &stage
            )
            .is_err()
        );
    }

    #[test]
    fn project_batch_is_confined_and_complete() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let cache = root.join("cache");
        fs::create_dir(root.join("folder")).unwrap();
        fs::write(root.join("文档.txt"), b"hello").unwrap();
        let cancel = AtomicBool::new(false);
        let paths = members(root, &["folder".into(), "文档.txt".into()]).unwrap();
        assert_eq!(
            prepare(root, &cache, paths.clone(), &cancel).unwrap(),
            paths
        );
        let paths = members(root, &["folder".into(), "gone".into()]).unwrap();
        assert!(prepare(root, &cache, paths, &cancel).is_err());
        for unsafe_name in ["../escape", "C:/outside", ".filelane/archive.json", ""] {
            assert!(members(root, &["folder".into(), unsafe_name.into()]).is_err());
        }
    }
}
