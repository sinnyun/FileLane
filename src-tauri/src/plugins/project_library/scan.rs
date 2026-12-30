use crate::core::fs_walk::{WalkPolicy, collect_files_parallel, list_direct_subdirs};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

pub(crate) fn scan(path: &Path, root: bool) -> std::io::Result<Value> {
    crate::core::fs_walk::check_library_ancestors(path)?;
    let base = path.canonicalize()?;
    let policy = WalkPolicy::library_project();

    let clean_path = base.to_string_lossy();
    let clean_path = if let Some(unc) = clean_path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        clean_path.trim_start_matches(r"\\?\").to_owned()
    };

    if root {
        let projects = list_direct_subdirs(&base, &policy)?;
        return Ok(json!({ "path": clean_path, "projects": projects }));
    }

    let thumbs = super::archive::scan_filelane_thumb_index(&base);
    let walked = collect_files_parallel(&base, policy)?;
    let mut items = Vec::with_capacity(walked.len());
    for entry in walked {
        let Ok(rel) = entry.path.strip_prefix(&base) else {
            continue;
        };
        let mut item = json!({
            "relPath": rel.to_string_lossy().replace('\\', "/"),
            "size": entry.size,
            "mtimeMs": entry.mtime_ms,
        });
        let (key, readable) = super::archive::tx::build_readable_thumb_for_scan(&base, &item);
        item["thumbKey"] = json!(key);
        if thumbs.contains(&readable) {
            item["cachedThumb"] = json!(readable);
        } else {
            let legacy = super::archive::thumb_name(&item);
            if thumbs.contains(&legacy) {
                item["cachedThumb"] = json!(legacy);
            }
        }
        items.push(item);
    }

    let mut meta = super::archive::catalog(&base)?;
    let conflicts = super::archive::conflict_names(&base, &meta).map_err(std::io::Error::other)?;
    if !conflicts.is_empty() { meta["conflicts"] = json!(conflicts); }
    Ok(json!({ "files": items, "meta": meta }))
}

/// Batch protection uses a non-recursive inventory; never silently presents
/// an unreadable or unclassified project directory as successfully processed.
pub(crate) fn scan_lock_projects(root: &Path) -> std::io::Result<Vec<(String, Result<(), String>)>> {
    scan_lock_projects_with(root, crate::core::fs_walk::library_entry_kind)
}

fn scan_lock_projects_with(
    root: &Path,
    inspect: impl Fn(&Path) -> std::io::Result<crate::core::fs_walk::LibraryEntryKind>,
) -> std::io::Result<Vec<(String, Result<(), String>)>> {
    use crate::core::fs_walk::{check_library_ancestors, LibraryEntryKind};
    check_library_ancestors(root)?;
    let policy = WalkPolicy::library_project();
    let mut candidates = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?; // a directory enumeration error has no reliable project name
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            candidates.push((name.to_string_lossy().into_owned(), Err("目录名称无法表示，未执行操作".to_owned())));
            continue;
        };
        if !policy.allows_entry_name(name, true, false) { continue; }
        let result = match entry.file_type() {
            Err(e) => Err(e.to_string()),
            Ok(ft) if ft.is_symlink() || !ft.is_dir() => continue,
            Ok(_) => match inspect(&entry.path()) {
                Ok(LibraryEntryKind::Allowed) => Ok(()),
                Ok(LibraryEntryKind::Redirect) => continue,
                Err(e) => Err(format!("无法核验项目目录，未执行操作：{e}")),
            }
        };
        candidates.push((name.to_owned(), result));
    }
    candidates.sort_by_cached_key(|entry| entry.0.to_lowercase());
    Ok(candidates)
}

pub async fn handle_scan(path: String, root: bool) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        scan(Path::new(&path), root).map_err(|e| format!("{path} — {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn handle_extract(
    endpoint: String,
    model: String,
    key: String,
    prompt: String,
    sample: String,
) -> Result<String, String> {
    let url = reqwest::Url::parse(&endpoint).map_err(|_| "模型地址无效")?;
    if !(url.scheme() == "https"
        || (url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    {
        return Err("请使用 HTTPS 或本机模型地址".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.post(url);
    if !key.is_empty() {
        request = request.bearer_auth(key)
    }
    let response=request.json(&json!({"model":model,"messages":[{"role":"system","content":prompt},{"role":"user","content":sample}]})).send().await.map_err(|e|e.to_string())?.error_for_status().map_err(|e|e.to_string())?.json::<Value>().await.map_err(|e|e.to_string())?;
    response
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| "模型未返回内容".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn indexes_only_projects_and_visible_files() {
        let root = tempfile::tempdir().unwrap();
        for d in ["A/sub", "A/.folio-meta", "A/node_modules", ".git"] {
            fs::create_dir_all(root.path().join(d)).unwrap()
        }
        for file in ["A/sub/a.txt", "A/node_modules/a", "A/~$test", "root.txt"] {
            fs::write(root.path().join(file), "abc").unwrap()
        }
        assert_eq!(scan(root.path(), true).unwrap()["projects"], json!(["A"]));
        let project = scan(&root.path().join("A"), false).unwrap();
        assert_eq!(project["files"].as_array().unwrap().len(), 1);
        assert_eq!(project["files"][0]["relPath"], "sub/a.txt");
        assert_eq!(project["files"][0]["size"], 3);
    }
    #[test]
    fn lock_scan_separates_unverifiable_candidates_from_excluded_redirects() {
        use crate::core::fs_walk::LibraryEntryKind;
        let tmp = tempfile::tempdir().unwrap();
        for name in ["A", "B", "C", ".git"] {
            fs::create_dir(tmp.path().join(name)).unwrap();
        }
        let items = scan_lock_projects_with(tmp.path(), |p| {
            match p.file_name().unwrap().to_str().unwrap() {
                "A" => Ok(LibraryEntryKind::Allowed),
                "B" => Ok(LibraryEntryKind::Redirect),
                "C" => Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
                _ => panic!("excluded directory should not be queried"),
            }
        }).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0], ("A".into(), Ok(())));
        assert_eq!(items[1].0, "C");
        assert!(items[1].1.is_err());
    }

    #[test]
    #[ignore = "requires FILELANE_READONLY_LIBRARY"]
    fn read_only_library_smoke() {
        let root = std::env::var("FILELANE_READONLY_LIBRARY").unwrap();
        let library = scan(Path::new(&root), true).unwrap();
        let projects = library["projects"].as_array().unwrap();
        let mut logical = 0;
        let mut covers = 0;
        let mut originals = 0u64;
        let mut files = 0;
        let mut bytes = 0u64;
        let mut manifests = 0;
        let mut archives = 0;
        let mut incomplete = 0;
        let mut indexed = 0;
        let mut errors = 0;
        let mut largest = 0;
        for (i, name) in projects.iter().enumerate() {
            let path = Path::new(library["path"].as_str().unwrap()).join(name.as_str().unwrap());
            match scan(&path, false) {
                Ok(data) => {
                    indexed += data["meta"]["groups"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|g| g["files"].as_array().unwrap().len())
                        .sum::<usize>();
                    let info = &data["meta"]["archive"];
                    if let Some(base) = info["archiveFileName"].as_str() {
                        let (_, parts) = super::super::archive::catalog::volumes(&path, base).unwrap();
                        if let Err(error) = super::super::archive::catalog::check_volumes(
                            &parts,
                            info["volumeCount"].as_u64().unwrap_or(1),
                            base,
                        ) {
                            incomplete += 1;
                            eprintln!("project {}: {error}", i + 1);
                        }
                    }
                    logical += data["meta"]["stats"]["fileCount"]
                        .as_u64()
                        .unwrap_or_default();
                    originals += data["meta"]["stats"]["totalBytes"]
                        .as_u64()
                        .unwrap_or_default();
                    covers += usize::from(
                        data["meta"]["coverThumbFile"]
                            .as_str()
                            .is_some_and(|s| path.join(".folio-meta").join(s).is_file()),
                    );
                    let entries = data["files"].as_array().unwrap();
                    largest = largest.max(entries.len());
                    files += entries.len();
                    bytes += entries
                        .iter()
                        .map(|f| f["size"].as_u64().unwrap())
                        .sum::<u64>();
                    manifests += usize::from(!data["meta"].is_null());
                    archives += usize::from(data["meta"]["archive"]["mode"] == "archived");
                }
                Err(e) => {
                    errors += 1;
                    eprintln!("project {}: {}", i + 1, e)
                }
            }
            if i % 10 == 0 || i + 1 == projects.len() {
                eprintln!(
                    "scanned {}/{} files={files} bytes={bytes} manifests={manifests} archives={archives} logical={logical} originals={originals} covers={covers} largest={largest} indexed={indexed} incomplete={incomplete} errors={errors}",
                    i + 1,
                    projects.len()
                );
            }
        }
        assert!(!projects.is_empty());
        assert_eq!(errors, 0);
    }
}
