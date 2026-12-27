use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    time::{Duration, UNIX_EPOCH},
};
use tauri::command;

fn entries(path: &Path) -> std::io::Result<Vec<fs::DirEntry>> {
    let mut result = vec![];
    for entry in fs::read_dir(path)? {
        let e = entry?;
        let kind = e.file_type()?;
        let name = e.file_name().to_string_lossy().to_lowercase();
        if kind.is_symlink()
            || (kind.is_dir() && name.starts_with('.'))
            || matches!(
                name.as_str(),
                "node_modules"
                    | "__pycache__"
                    | ".ds_store"
                    | "thumbs.db"
                    | "desktop.ini"
                    | "$recycle.bin"
                    | "system volume information"
            )
            || name.starts_with("~$")
            || name.ends_with(".tmp")
        {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if e.metadata()?.file_attributes() & 0x400 != 0 {
                continue;
            }
        }
        result.push(e)
    }
    Ok(result)
}

pub(crate) fn scan(path: &Path, root: bool) -> std::io::Result<Value> {
    let base = path.canonicalize()?;
    let mut stack = vec![base.clone()];
    let thumbs = if root {
        None
    } else {
        Some(crate::library_archive::scan_filelane_thumb_index(&base))
    };
    let mut items = vec![];
    while let Some(dir) = stack.pop() {
        for e in entries(&dir)? {
            let p = e.path();
            let kind = e.file_type()?;
            if kind.is_dir() {
                if root {
                    items.push(json!(e.file_name().to_string_lossy()))
                } else {
                    stack.push(p)
                }
            } else if !root && kind.is_file() {
                let m = e.metadata()?;
                let mut item = json!({"relPath":p.strip_prefix(&base).unwrap().to_string_lossy().replace('\\',"/"),"size":m.len(),"mtimeMs":m.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64});
                let (key, readable) = crate::library_archive::tx::build_readable_thumb_for_scan(&base, &item);
                item["thumbKey"] = json!(key);
                if let Some(names) = &thumbs {
                    if names.contains(&readable) {
                        item["cachedThumb"] = json!(readable);
                    } else {
                        let legacy = crate::library_archive::thumb_name(&item);
                        if names.contains(&legacy) {
                            item["cachedThumb"] = json!(legacy);
                        }
                    }
                }
                items.push(item)
            }
        }
    }
    let path = base.to_string_lossy();
    let path = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        path.trim_start_matches(r"\\?\").to_owned()
    };
    if root {
        items.sort_by_cached_key(|v| v.as_str().unwrap_or_default().to_lowercase());
        return Ok(json!({"path":path,"projects":items}));
    }
    let meta = crate::library_archive::catalog(&base)?;
    Ok(json!({"files":items,"meta":meta}))
}

#[command]
pub async fn library_scan(path: String, root: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        scan(Path::new(&path), root).map_err(|e| format!("{path} — {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn library_extract(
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
                        let (_, parts) = crate::library_archive::catalog::volumes(&path, base).unwrap();
                        if let Err(error) = crate::library_archive::catalog::check_volumes(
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
