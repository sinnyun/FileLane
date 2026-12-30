//! Managed TraceDraw binary discovery, GitHub Release installation, and settings.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::LazyLock;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::core::{EventBus, managed_tools, transfer};
use crate::shared::protocol::events;

pub const TRACEDRAW_RELEASE_API_URL: &str =
    "https://api.github.com/repos/tracedraw/tracedraw/releases/latest";
pub const TRACEDRAW_HOMEPAGE_URL: &str = "https://github.com/tracedraw/tracedraw/releases";
const MIN_PE_BYTES: u64 = 40 * 1024;
const MIN_ZIP_BYTES: u64 = 1024;
const CONFIG_KEY_CUSTOM_PATH: &str = "customTracedrawPath";

static INSTALL_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct TraceDrawToolsRequest {
    pub action: String,
    pub mirror_prefix: Option<String>,
    pub custom_tracedraw_path: Option<String>,
}

fn managed_tracedraw_dir() -> Result<PathBuf, String> {
    Ok(managed_tools::managed_tools_dir()?.join("tracedraw"))
}

fn managed_tracedraw_exe() -> Result<PathBuf, String> {
    #[cfg(windows)]
    let name = "tracedraw.exe";
    #[cfg(not(windows))]
    let name = "tracedraw";
    Ok(managed_tracedraw_dir()?.join(name))
}

pub fn read_custom_path() -> Option<String> {
    managed_tools::read_tools_config()
        .get(CONFIG_KEY_CUSTOM_PATH)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn write_custom_path(path: Option<&str>) -> Result<(), String> {
    let owned = path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    managed_tools::update_tools_config(|map| match owned {
        Some(value) => {
            map.insert(CONFIG_KEY_CUSTOM_PATH.to_string(), Value::String(value));
        }
        None => {
            map.remove(CONFIG_KEY_CUSTOM_PATH);
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn system_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                out.push(dir.join("tracedraw.exe"));
            }
        }
        for key in ["ProgramFiles", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(key).map(PathBuf::from) {
                out.push(base.join("TraceDraw").join("tracedraw.exe"));
                out.push(base.join("Programs").join("TraceDraw").join("tracedraw.exe"));
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                out.push(dir.join("tracedraw"));
            }
        }
    }
    out
}

fn is_valid_binary(path: &Path) -> bool {
    #[cfg(windows)]
    {
        managed_tools::is_valid_pe_executable(path, MIN_PE_BYTES)
    }
    #[cfg(not(windows))]
    {
        path.is_file()
    }
}

pub fn resolve_tracedraw_with_candidates(
    custom: Option<&Path>,
    managed: Option<&Path>,
    system: &[PathBuf],
) -> Option<(PathBuf, &'static str)> {
    if let Some(p) = custom
        && is_valid_binary(p)
    {
        return Some((p.to_path_buf(), "custom"));
    }
    if let Some(p) = managed
        && is_valid_binary(p)
    {
        return Some((p.to_path_buf(), "managed"));
    }
    for p in system {
        if is_valid_binary(p) {
            return Some((p.clone(), "system"));
        }
    }
    None
}

fn installed_tracedraw() -> Option<PathBuf> {
    crate::core::managed_apps::portable_tracedraw().or_else(|| managed_tracedraw_exe().ok())
}

pub fn resolve_tracedraw() -> Result<(PathBuf, &'static str), String> {
    let custom = read_custom_path().map(PathBuf::from);
    let managed = installed_tracedraw();
    let system = system_candidates();
    resolve_tracedraw_with_candidates(custom.as_deref().filter(|p| Some(*p) != managed.as_deref()), managed.as_deref(), &system).ok_or_else(
        || {
            "尚未安装 TraceDraw，请在「设置 → CDR / TraceDraw 工具」中一键下载安装或指定本地 tracedraw.exe"
                .to_string()
        },
    )
}

pub fn parse_tracedraw_version(raw: &str) -> Option<String> {
    for token in raw.split_whitespace() {
        let cleaned = token
            .trim_start_matches('v')
            .trim_matches(|c: char| matches!(c, ',' | ';' | '(' | ')'));
        let mut parts = cleaned.split('.');
        if let (Some(a), Some(b)) = (parts.next(), parts.next())
            && !a.is_empty()
            && !b.is_empty()
            && a.chars().all(|c| c.is_ascii_digit())
            && b.chars().all(|c| c.is_ascii_digit())
        {
            return Some(cleaned.to_string());
        }
    }
    None
}

pub fn probe_version(_path: &Path) -> Option<String> {
    // TraceDraw 0.57+ is a GUI binary whose `--version` flag opens the window
    // instead of printing to stdout; authoritative version comes from MCP
    // `initialize.serverInfo.version`.
    None
}

pub fn detect_status() -> Value {
    let custom_path = read_custom_path();
    let managed_path = installed_tracedraw();
    let mirror_prefix = managed_tools::read_shared_mirror_prefix();
    let tracedraw = match resolve_tracedraw() {
        Ok((path, source)) => {
            let version = probe_version(&path);
            json!({
                "installed": true,
                "source": source,
                "path": path,
                "version": version,
                "managedPath": managed_path,
                "customPath": custom_path,
                "homepage": TRACEDRAW_HOMEPAGE_URL,
            })
        }
        Err(_) => json!({
            "installed": false,
            "source": "none",
            "path": Value::Null,
            "version": Value::Null,
            "managedPath": managed_path,
            "customPath": custom_path,
            "homepage": TRACEDRAW_HOMEPAGE_URL,
        }),
    };

    json!({
        "tracedraw": tracedraw,
        "settings": {
            "mirrorPrefix": mirror_prefix,
            "customTracedrawPath": custom_path,
        },
    })
}

/// Prefer a Windows x64 portable `.zip` asset from the TraceDraw GitHub release JSON.
pub fn extract_windows_zip_asset(release_json: &Value) -> Option<(String, String)> {
    let assets = release_json.get("assets")?.as_array()?;
    let mut fallback: Option<(String, String)> = None;
    for asset in assets {
        let Some(name) = asset.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Some(url) = asset.get("browser_download_url").and_then(Value::as_str) else {
            continue;
        };
        let lower = name.to_lowercase();
        if !lower.ends_with(".zip") {
            continue;
        }
        if (lower.contains("win") || lower.contains("windows"))
            && (lower.contains("x64") || lower.contains("amd64") || lower.contains("x86_64"))
        {
            return Some((name.to_string(), url.to_string()));
        }
        if (lower.contains("win") || lower.contains("windows")) && fallback.is_none() {
            fallback = Some((name.to_string(), url.to_string()));
        }
    }
    fallback
}

fn find_exe_recursive(dir: &Path, depth: usize) -> Option<PathBuf> {
    if depth > 3 {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_lowercase();
            if name == "tracedraw.exe" && is_valid_binary(&path) {
                return Some(path);
            }
        } else if path.is_dir()
            && let Some(found) = find_exe_recursive(&path, depth + 1)
        {
            return Some(found);
        }
    }
    None
}

fn extract_zip_to_dir(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dest_dir).map_err(|e| format!("创建解压目录失败：{e}"))?;
    let mut cmd = Command::new("tar.exe");
    cmd.arg("-xf")
        .arg(zip_path)
        .arg("-C")
        .arg(dest_dir)
        .stdin(std::process::Stdio::null());
    managed_tools::hide_window(&mut cmd);
    let output = cmd
        .output()
        .map_err(|e| format!("调用 tar.exe 解压 TraceDraw 失败：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("解压 TraceDraw 安装包失败：{stderr}"));
    }
    Ok(())
}

fn emit_progress(events: &EventBus, message: impl Into<String>) {
    events.emit(
        events::TRACEDRAW_PROGRESS,
        &json!({ "message": message.into() }),
    );
}

async fn install_tracedraw(
    events: &EventBus,
    mirror_override: Option<String>,
) -> Result<Value, String> {
    let mirror = mirror_override
        .unwrap_or_else(managed_tools::read_shared_mirror_prefix)
        .trim()
        .to_string();

    emit_progress(events, "正在获取 TraceDraw 最新版本信息…");
    let api_url = managed_tools::apply_mirror_prefix(TRACEDRAW_RELEASE_API_URL, &mirror);
    let client = reqwest::Client::builder()
        .user_agent(managed_tools::TOOLS_USER_AGENT)
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("无法访问 TraceDraw Release 信息：{e}；可在设置中配置镜像前缀"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "无法访问 TraceDraw Release 信息 (HTTP {})；可在设置中配置镜像前缀后重试",
            resp.status().as_u16()
        ));
    }
    let release_json: Value = resp.json().await.map_err(|e| e.to_string())?;
    let (asset_name, raw_url) = extract_windows_zip_asset(&release_json)
        .ok_or_else(|| "TraceDraw 最新 Release 中未找到 Windows 便携压缩包 (.zip)".to_string())?;
    let download_url = managed_tools::apply_mirror_prefix(&raw_url, &mirror);

    let tools_dir = managed_tools::managed_tools_dir()?;
    fs::create_dir_all(&tools_dir).map_err(|e| e.to_string())?;
    let zip_staging = tools_dir.join(format!("tracedraw-{}.zip.tmp", std::process::id()));
    let extract_staging = tools_dir.join(format!("tracedraw-extract-{}.tmp", std::process::id()));

    let dl_res = managed_tools::download_file_with_progress(
        &download_url,
        &zip_staging,
        &asset_name,
        |msg| emit_progress(events, msg),
    )
    .await;
    if let Err(err) = dl_res {
        let _ = fs::remove_file(&zip_staging);
        return Err(err.to_string());
    }
    if !managed_tools::is_valid_zip_file(&zip_staging, MIN_ZIP_BYTES) {
        let _ = fs::remove_file(&zip_staging);
        return Err("下载的文件不是有效的 ZIP 压缩包".to_string());
    }

    emit_progress(events, "正在解压 TraceDraw 便携包…");
    let _ = fs::remove_dir_all(&extract_staging);
    let zip_clone = zip_staging.clone();
    let extract_clone = extract_staging.clone();
    let extract_res =
        tokio::task::spawn_blocking(move || extract_zip_to_dir(&zip_clone, &extract_clone))
            .await
            .map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&zip_staging);
    if let Err(err) = extract_res {
        let _ = fs::remove_dir_all(&extract_staging);
        return Err(err);
    }

    let exe_in_staging = find_exe_recursive(&extract_staging, 0).ok_or_else(|| {
        let _ = fs::remove_dir_all(&extract_staging);
        "压缩包内未找到有效的 tracedraw.exe".to_string()
    })?;

    let target_dir = managed_tracedraw_dir()?;
    let target_exe = managed_tracedraw_exe()?;
    fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    managed_tools::replace_file_atomic(&exe_in_staging, &target_exe).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&extract_staging);

    write_custom_path(None)?;
    emit_progress(events, "TraceDraw 安装完成");

    let mut snap = tokio::task::spawn_blocking(detect_status)
        .await
        .map_err(|e| e.to_string())?;
    snap["message"] = json!("TraceDraw 安装完成");
    Ok(snap)
}

pub async fn handle_tools(
    events: &EventBus,
    request: TraceDrawToolsRequest,
) -> Result<Value, String> {
    match request.action.as_str() {
        "status" => tokio::task::spawn_blocking(detect_status)
            .await
            .map_err(|e| e.to_string()),
        "saveSettings" => {
            if let Some(mirror) = request.mirror_prefix {
                managed_tools::write_shared_mirror_prefix(&mirror).map_err(|e| e.to_string())?;
            }
            if let Some(custom) = request.custom_tracedraw_path {
                write_custom_path(Some(&custom))?;
            }
            let mut snap = tokio::task::spawn_blocking(detect_status)
                .await
                .map_err(|e| e.to_string())?;
            snap["message"] = json!("已保存 TraceDraw 工具设置");
            Ok(snap)
        }
        "setCustomPath" => {
            let raw = request.custom_tracedraw_path.unwrap_or_default();
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !is_valid_binary(Path::new(trimmed)) {
                return Err("所选文件不是有效的 tracedraw.exe 可执行程序".to_string());
            }
            write_custom_path(if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            })?;
            let mut snap = tokio::task::spawn_blocking(detect_status)
                .await
                .map_err(|e| e.to_string())?;
            snap["message"] = json!("已更新自定义 TraceDraw 路径");
            Ok(snap)
        }
        "clearCustomPath" => {
            write_custom_path(None)?;
            let mut snap = tokio::task::spawn_blocking(detect_status)
                .await
                .map_err(|e| e.to_string())?;
            snap["message"] = json!("已清除自定义 TraceDraw 路径");
            Ok(snap)
        }
        "pickCustomPath" => {
            let chosen: Option<PathBuf> = tokio::task::spawn_blocking(|| {
                rfd::FileDialog::new()
                    .set_title("选择 tracedraw.exe")
                    .add_filter("可执行程序", &["exe"])
                    .pick_file()
            })
            .await
            .map_err(|e| e.to_string())?;
            let Some(path) = chosen else {
                let mut snap = tokio::task::spawn_blocking(detect_status)
                    .await
                    .map_err(|e| e.to_string())?;
                snap["cancelled"] = json!(true);
                return Ok(snap);
            };
            if !is_valid_binary(&path) {
                return Err("所选文件不是有效的 tracedraw.exe 可执行程序".to_string());
            }
            write_custom_path(Some(&path.to_string_lossy()))?;
            let mut snap = tokio::task::spawn_blocking(detect_status)
                .await
                .map_err(|e| e.to_string())?;
            snap["cancelled"] = json!(false);
            snap["message"] = json!("已关联本地 TraceDraw");
            Ok(snap)
        }
        "install" => {
            let _guard = INSTALL_LOCK
                .try_lock()
                .map_err(|_| "TraceDraw 安装任务正在进行中".to_string())?;
            install_tracedraw(events, request.mirror_prefix).await
        }
        "reveal" => {
            let target = resolve_tracedraw()
                .ok()
                .map(|(p, _)| p)
                .or_else(|| managed_tracedraw_dir().ok());
            if let Some(p) = target {
                let _ = fs::create_dir_all(if p.is_file() {
                    p.parent().unwrap_or(&p)
                } else {
                    &p
                });
                let _ = transfer::reveal_path(&p);
            }
            tokio::task::spawn_blocking(detect_status)
                .await
                .map_err(|e| e.to_string())
        }
        "openHomepage" => {
            transfer::open_https_url(TRACEDRAW_HOMEPAGE_URL)?;
            let mut snap = tokio::task::spawn_blocking(detect_status)
                .await
                .map_err(|e| e.to_string())?;
            snap["openedUrl"] = json!(TRACEDRAW_HOMEPAGE_URL);
            Ok(snap)
        }
        other => Err(format!("未知 TraceDraw 工具操作：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tracedraw_version_strings() {
        assert_eq!(parse_tracedraw_version("tracedraw 0.48.2"), Some("0.48.2".into()));
        assert_eq!(
            parse_tracedraw_version("TraceDraw v1.2.0-beta"),
            Some("1.2.0-beta".into())
        );
        assert_eq!(parse_tracedraw_version("v0.47.0"), Some("0.47.0".into()));
        assert_eq!(parse_tracedraw_version("no version here"), None);
    }

    #[test]
    fn extracts_windows_x64_zip_asset() {
        let release = json!({
            "assets": [
                { "name": "tracedraw-linux-x64.tar.gz", "browser_download_url": "https://example.com/linux.tar.gz" },
                { "name": "tracedraw-windows-x86-portable.zip", "browser_download_url": "https://example.com/x86.zip" },
                { "name": "tracedraw-windows-x64-portable.zip", "browser_download_url": "https://example.com/x64.zip" }
            ]
        });
        assert_eq!(
            extract_windows_zip_asset(&release),
            Some((
                "tracedraw-windows-x64-portable.zip".into(),
                "https://example.com/x64.zip".into()
            ))
        );
    }

    #[test]
    fn resolves_tracedraw_by_priority() {
        let dir = tempfile::tempdir().unwrap();
        let make_exe = |name: &str| {
            let p = dir.path().join(name);
            let mut pe = vec![0x4D, 0x5A];
            pe.resize(MIN_PE_BYTES as usize, 0);
            fs::write(&p, pe).unwrap();
            p
        };
        let custom = make_exe("custom.exe");
        let managed = make_exe("managed.exe");
        let system = make_exe("system.exe");

        assert_eq!(
            resolve_tracedraw_with_candidates(Some(&custom), Some(&managed), std::slice::from_ref(&system)),
            Some((custom, "custom"))
        );
        assert_eq!(
            resolve_tracedraw_with_candidates(None, Some(&managed), std::slice::from_ref(&system)),
            Some((managed, "managed"))
        );
        assert_eq!(
            resolve_tracedraw_with_candidates(None, None, std::slice::from_ref(&system)),
            Some((system, "system"))
        );
        assert_eq!(resolve_tracedraw_with_candidates(None, None, &[]), None);
    }
}
