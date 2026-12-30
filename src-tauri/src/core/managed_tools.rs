//! Shared management utilities for externally downloaded desktop tools
//! (e.g. `zpaqfranz`, `WinFsp`, `TraceDraw`).
//!
//! Lives in `core` so multiple backend plugins can share download, mirror
//! prefixing, header validation, and `tools/config.json` persistence without
//! cross-plugin imports.

use serde_json::{Map, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tokio::io::AsyncWriteExt;

// One config transaction at a time: a concurrent app installation, settings
// change, or bridge update must not overwrite a just-saved exit policy.
static CONFIG_UPDATE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub type ToolResult<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub const OLE_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
pub const ZIP_MAGIC: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];
pub const TOOLS_USER_AGENT: &str = "FileLane-Tools";

/// Return the shared `%LOCALAPPDATA%\FileLane\tools` directory (with XDG fallback on Unix).
pub fn managed_tools_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let home = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .ok_or_else(|| "缺少 LOCALAPPDATA 环境变量".to_string())?;
        return Ok(home.join("FileLane").join("tools"));
    }
    #[cfg(not(windows))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            return Ok(PathBuf::from(xdg).join("FileLane").join("tools"));
        }
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "缺少 HOME 环境变量".to_string())?;
        Ok(home.join(".local").join("share").join("FileLane").join("tools"))
    }
}

pub fn tools_config_path() -> Result<PathBuf, String> {
    Ok(managed_tools_dir()?.join("config.json"))
}

/// Read the raw JSON object stored at `tools/config.json`.
/// Unknown keys owned by other plugins are preserved intact.
pub fn read_tools_config_at(path: &Path) -> Map<String, Value> {
    let Ok(bytes) = fs::read(path) else {
        return Map::new();
    };
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

pub fn read_tools_config() -> Map<String, Value> {
    let Ok(path) = tools_config_path() else {
        return Map::new();
    };
    read_tools_config_at(&path)
}

/// Atomically merge a patch into a JSON config file, preserving unrelated keys.
pub fn update_tools_config_at<F>(path: &Path, mutate: F) -> ToolResult<Map<String, Value>>
where
    F: FnOnce(&mut Map<String, Value>),
{
    try_update_tools_config_at(path, |map| { mutate(map); Ok(()) })
}

/// Fallible config transaction: on validation failure no new file is published.
pub(crate) fn try_update_tools_config_at<F>(path: &Path, mutate: F) -> ToolResult<Map<String, Value>>
where
    F: FnOnce(&mut Map<String, Value>) -> ToolResult<()>,
{
    let _transaction = CONFIG_UPDATE_LOCK.lock().map_err(|_| "工具配置事务不可用")?;
    let mut map = read_tools_config_at(path);
    mutate(&mut map)?;
    let dir = path
        .parent()
        .ok_or_else(|| "工具配置文件缺少父目录".to_string())?;
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut tmp, &Value::Object(map.clone()))?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(map)
}

pub fn update_tools_config<F>(mutate: F) -> ToolResult<Map<String, Value>>
where
    F: FnOnce(&mut Map<String, Value>),
{
    let path = tools_config_path()?;
    update_tools_config_at(&path, mutate)
}

pub fn read_shared_mirror_prefix() -> String {
    read_tools_config()
        .get("mirrorPrefix")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

pub fn write_shared_mirror_prefix(prefix: &str) -> ToolResult<()> {
    let trimmed = prefix.trim().to_string();
    update_tools_config(|map| {
        map.insert("mirrorPrefix".to_string(), Value::String(trimmed));
    })?;
    Ok(())
}

/// Return the configured storage root for managed external apps, falling back
/// to the default `%LOCALAPPDATA%\FileLane\tools` directory.
pub fn read_apps_storage_dir() -> Result<PathBuf, String> {
    let custom = read_tools_config()
        .get("storageDir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    if let Some(dir) = custom {
        return Ok(dir);
    }
    managed_tools_dir()
}

/// Persist (or clear) the configured storage root in `tools/config.json`.
pub fn write_apps_storage_dir(dir: Option<&str>) -> ToolResult<()> {
    let trimmed = dir.map(str::trim).filter(|s| !s.is_empty()).map(ToOwned::to_owned);
    update_tools_config(|map| match trimmed {
        Some(value) => {
            map.insert("storageDir".to_string(), Value::String(value));
        }
        None => {
            map.remove("storageDir");
        }
    })?;
    Ok(())
}

/// Extract a `.zip` archive to `dest_dir` using the built-in `tar.exe` utility.
pub fn extract_zip_to_dir(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dest_dir).map_err(|e| format!("创建解压目录失败：{e}"))?;
    let mut cmd = Command::new("tar.exe");
    cmd.arg("-xf")
        .arg(zip_path)
        .arg("-C")
        .arg(dest_dir)
        .stdin(std::process::Stdio::null());
    hide_window(&mut cmd);
    let output = cmd
        .output()
        .map_err(|e| format!("调用 tar.exe 解压压缩包失败：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("解压压缩包失败：{stderr}"));
    }
    Ok(())
}

/// Apply an optional GitHub mirror prefix: trailing `/` concatenates directly,
/// otherwise inserts `/`.
pub fn apply_mirror_prefix(raw_url: &str, mirror_prefix: &str) -> String {
    let prefix = mirror_prefix.trim();
    if prefix.is_empty() {
        return raw_url.to_string();
    }
    if prefix.ends_with('/') {
        format!("{prefix}{raw_url}")
    } else {
        format!("{prefix}/{raw_url}")
    }
}

pub fn is_valid_pe_executable(path: &Path, min_bytes: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() < min_bytes {
        return false;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut header = [0u8; 2];
    file.read_exact(&mut header).is_ok() && header == [0x4D, 0x5A]
}

pub fn is_valid_msi_file(path: &Path, min_bytes: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() < min_bytes {
        return false;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut header = [0u8; 8];
    file.read_exact(&mut header).is_ok() && header == OLE_MAGIC
}

pub fn is_valid_zip_file(path: &Path, min_bytes: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() < min_bytes {
        return false;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut header = [0u8; 4];
    file.read_exact(&mut header).is_ok() && header == ZIP_MAGIC
}

pub fn replace_file_atomic(staged: &Path, target: &Path) -> ToolResult<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if target.exists() {
        let _ = fs::remove_file(target);
    }
    fs::rename(staged, target)?;
    Ok(())
}

pub fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub async fn download_file_with_progress<F>(
    url: &str,
    dest: &Path,
    label: &str,
    on_progress: F,
) -> ToolResult<u64>
where
    F: Fn(String),
{
    on_progress(format!("正在连接 {label}…"));
    let client = reqwest::Client::builder()
        .user_agent(TOOLS_USER_AGENT)
        .timeout(Duration::from_secs(300))
        .build()?;
    let mut resp = client.get(url).send().await.map_err(|e| {
        format!("下载 {label} 失败：{e}；可在工具管理中设置 GitHub 镜像前缀后重试")
    })?;
    if !resp.status().is_success() {
        return Err(format!(
            "下载 {label} 失败 (HTTP {})；可在工具管理中设置 GitHub 镜像前缀后重试",
            resp.status().as_u16()
        )
        .into());
    }
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let total = resp.content_length();
    let mut file = tokio::fs::File::create(dest).await?;
    let mut received: u64 = 0;

    let stream_res: ToolResult<()> = async {
        while let Some(chunk) = resp.chunk().await? {
            if chunk.is_empty() {
                continue;
            }
            file.write_all(&chunk).await?;
            received += chunk.len() as u64;
            let mb = received as f64 / (1024.0 * 1024.0);
            if let Some(total_bytes) = total
                && total_bytes > 0
            {
                let pct = ((received as f64 / total_bytes as f64) * 100.0).round() as u64;
                on_progress(format!("下载 {label}：{pct}% ({mb:.2} MB)"));
            } else {
                on_progress(format!("下载 {label}：{mb:.2} MB"));
            }
        }
        file.flush().await?;
        Ok(())
    }
    .await;

    drop(file);
    if let Err(err) = stream_res {
        let _ = tokio::fs::remove_file(dest).await;
        return Err(err);
    }
    if received == 0 {
        let _ = tokio::fs::remove_file(dest).await;
        return Err(format!("下载 {label} 得到空文件").into());
    }
    Ok(received)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mirror_prefix_formats_urls() {
        assert_eq!(
            apply_mirror_prefix("https://github.com/a/b", ""),
            "https://github.com/a/b"
        );
        assert_eq!(
            apply_mirror_prefix("https://github.com/a/b", "  "),
            "https://github.com/a/b"
        );
        assert_eq!(
            apply_mirror_prefix("https://github.com/a/b", "https://ghfast.top/"),
            "https://ghfast.top/https://github.com/a/b"
        );
        assert_eq!(
            apply_mirror_prefix("https://github.com/a/b", "https://ghfast.top"),
            "https://ghfast.top/https://github.com/a/b"
        );
    }

    #[test]
    fn validates_zip_header_and_size() {
        let dir = tempfile::tempdir().unwrap();
        let bad = dir.path().join("bad.zip");
        fs::write(&bad, vec![0u8; 1024]).unwrap();
        assert!(!is_valid_zip_file(&bad, 512));

        let good = dir.path().join("good.zip");
        let mut data = ZIP_MAGIC.to_vec();
        data.resize(1024, 0);
        fs::write(&good, data).unwrap();
        assert!(is_valid_zip_file(&good, 512));
    }

    #[test]
    fn update_tools_config_preserves_unknown_keys() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("config.json");
        update_tools_config_at(&cfg, |map| {
            map.insert("customZpaqPath".into(), Value::String("C:/zpaq.exe".into()));
            map.insert("mirrorPrefix".into(), Value::String("https://m.example/".into()));
        })
        .unwrap();

        update_tools_config_at(&cfg, |map| {
            map.insert(
                "customTracedrawPath".into(),
                Value::String("C:/tracedraw.exe".into()),
            );
        })
        .unwrap();

        let loaded = read_tools_config_at(&cfg);
        assert_eq!(loaded.get("customZpaqPath").and_then(Value::as_str), Some("C:/zpaq.exe"));
        assert_eq!(
            loaded.get("customTracedrawPath").and_then(Value::as_str),
            Some("C:/tracedraw.exe")
        );
        assert_eq!(
            loaded.get("mirrorPrefix").and_then(Value::as_str),
            Some("https://m.example/")
        );
    }
}
