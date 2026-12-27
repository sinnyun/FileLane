//! Optional, explicit Eagle fallback. The current library is never used for imports.
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
struct Eagle(reqwest::Client);
impl Eagle {
    async fn api(&self, route: &str, body: Option<Value>) -> Result<Value> {
        let url = format!("http://127.0.0.1:41595/api/{route}");
        let req = if let Some(data) = body {
            self.0.post(url).json(&data)
        } else {
            self.0.get(url)
        };
        let v = req
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await?;
        if v["status"] != "success" {
            return Err(format!("Eagle 请求失败 {route}").into());
        }
        Ok(v["data"].clone())
    }
    async fn library(&self) -> Result<PathBuf> {
        let data = self.api("library/info", None).await?;
        Ok(PathBuf::from(
            data["library"]["path"]
                .as_str()
                .ok_or("未检测到 Eagle 资源库")?,
        ))
    }
    async fn switch(&self, path: &Path) -> Result<()> {
        self.api("library/switch", Some(json!({"libraryPath":path})))
            .await?;
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if let Ok(current) = self.library().await
                && current.canonicalize()? == path.canonicalize()?
            {
                return Ok(());
            }
        }
        Err("Eagle 切换资源库超时".into())
    }
    async fn generate(&self, source: &Path, library: &Path) -> Result<PathBuf> {
        let tag = format!(
            "fl_thumb_{}",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        );
        let result=self.api("item/addFromPath",Some(json!({"path":source,"name":source.file_name().unwrap().to_string_lossy(),"tags":[tag]}))).await?;
        let mut id = result
            .as_str()
            .or_else(|| result["id"].as_str())
            .map(String::from);
        for _ in 0..90 {
            tokio::time::sleep(Duration::from_millis(500)).await;
            if id.is_none() {
                let items = self
                    .api(&format!("item/list?tags={tag}&limit=5"), None)
                    .await?;
                id = items[0]["id"].as_str().map(String::from)
            }
            if let Some(ref token) = id
                && token
                    .bytes()
                    .all(|v| v.is_ascii_alphanumeric() || v == b'_')
                && let Ok(path) = self.api(&format!("item/thumbnail?id={token}"), None).await
                && let Some(encoded) = path.as_str()
            {
                let decoded = decode(encoded);
                let candidate = PathBuf::from(decoded.trim_start_matches("file:///"));
                if candidate.is_file()
                    && candidate
                        .canonicalize()?
                        .starts_with(library.canonicalize()?)
                {
                    return Ok(candidate);
                }
            }
        }
        Err("等待 Eagle 缩略图超时".into())
    }
}
fn decode(raw: &str) -> String {
    let mut bytes = raw.bytes().peekable();
    let mut out = vec![];
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let pair = bytes.by_ref().take(2).collect::<Vec<_>>();
            if let Ok(hex) = std::str::from_utf8(&pair)
                && let Ok(value) = u8::from_str_radix(hex, 16)
            {
                out.push(value);
                continue;
            }
            out.push(b);
            out.extend(pair)
        } else {
            out.push(b)
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
async fn execute(
    app: tauri::AppHandle,
    action: String,
    root: PathBuf,
    rel: String,
) -> Result<Value> {
    let _guard = BUSY.try_lock().map_err(|_| "Eagle 正在补图")?;
    let lib = app.path().app_cache_dir()?.join("FileLane-Eagle.library");
    let eagle = Eagle(
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()?,
    );
    let previous = eagle.library().await?;
    if action == "status" {
        return Ok(json!({"current":previous,"cache":lib}));
    }
    if lib.exists() && previous.canonicalize()? == lib.canonicalize()? {
        return Err("请先切换到正常 Eagle 资源库".into());
    }
    if action == "reset" {
        if lib.is_dir() && !lib.is_symlink() && lib.join(".filelane-owned").is_file() {
            fs::remove_dir_all(&lib)?
        }
        return Ok(json!({}));
    }
    if action != "generate" || !crate::library_archive::safe(&rel) {
        return Err("文件路径无效".into());
    }
    let live_source = root.join(&rel);
    let (_temp_guard, source, entry_size, entry_mtime) = if live_source.is_file()
        && live_source.canonicalize()?.starts_with(root.canonicalize()?)
    {
        let m = live_source.metadata()?;
        let mtime = m.modified()?.duration_since(UNIX_EPOCH)?.as_millis() as u64;
        (None, live_source, m.len(), mtime)
    } else {
        // Archive-aware Eagle fallback: isolate single-file extraction in temp dir, never touching worktree!
        let (guard, extracted, size, mtime) =
            crate::library_archive::extract_to_temp_for_eagle(&root, &rel)?;
        (Some(guard), extracted, size, mtime)
    };
    if !lib.exists() {
        fs::create_dir_all(lib.join("images"))?;
        fs::write(
            lib.join("metadata.json"),
            serde_json::to_vec(
                &json!({"folders":[],"smartFolders":[],"quickAccess":[],"tagsGroups":[],"modificationTime":SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64,"applicationVersion":"4.0.0"}),
            )?,
        )?;
        fs::write(lib.join(".filelane-owned"), b"FileLane")?;
    }
    if !lib.join(".filelane-owned").is_file() || lib.is_symlink() {
        return Err("Eagle 临时目录不属于 FileLane".into());
    }
    let result = async {
        eagle.switch(&lib).await?;
        let image = eagle.generate(&source, &lib).await?;
        crate::library_archive::make_thumb_for_entry(&root, &rel, entry_size, entry_mtime, &image)
    }
    .await;
    let restored = eagle.switch(&previous).await;
    restored.map_err(|_| "未能自动切回原 Eagle 资源库，请手动切换")?;
    result
}
#[tauri::command]
pub async fn library_eagle(
    app: tauri::AppHandle,
    action: String,
    root: PathBuf,
    rel: String,
) -> std::result::Result<Value, String> {
    execute(app, action, root, rel)
        .await
        .map_err(|e| e.to_string())
}
