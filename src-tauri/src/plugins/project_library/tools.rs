//! Management for external Project Library tools:
//! - Compression engine: `zpaqfranz` (`zpaqfranz-full.exe`)
//! - Virtual mount driver: `WinFsp` (`winfsp-*.msi`)
//!
//! Uses atomic staging + binary header validation (PE `MZ` / OLE MSI) before
//! promoting downloaded or imported files.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::LazyLock,
    time::Duration,
};

use super::progress::set as progress;
use crate::core::{managed_tools, transfer};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

const ZPAQ_DOWNLOAD_URL: &str =
    "https://github.com/fcorbelli/zpaqfranz/releases/latest/download/zpaqfranz-full.exe";
const ZPAQ_HOMEPAGE_URL: &str = "https://github.com/fcorbelli/zpaqfranz/releases";
const ZPAQ_MIN_VERSION: &str = "65.11";
const MIN_PE_BYTES: u64 = 40 * 1024;

const WINFSP_RELEASE_API_URL: &str = "https://api.github.com/repos/winfsp/winfsp/releases/latest";
const WINFSP_HOMEPAGE_URL: &str = "https://winfsp.dev/rel/";
const MIN_MSI_BYTES: u64 = 4096;
#[cfg(test)]
const OLE_MAGIC: [u8; 8] = managed_tools::OLE_MAGIC;
const USER_AGENT: &str = managed_tools::TOOLS_USER_AGENT;

static TOOL_OP: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToolConfig {
    pub mirror_prefix: String,
    pub custom_zpaq_path: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ToolsRequest {
    action: String,
    tool: String,
    mirror_prefix: Option<String>,
    custom_zpaq_path: Option<String>,
    path: Option<String>,
}

fn managed_tools_dir() -> Result<PathBuf> {
    Ok(managed_tools::managed_tools_dir()?)
}

fn managed_zpaq_path() -> Result<PathBuf> {
    Ok(managed_tools_dir()?.join("zpaqfranz.exe"))
}

fn localfolio_zpaq_candidates() -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) else {
        return Vec::new();
    };
    ["feature-archive-host", "base-env-check-host"]
        .into_iter()
        .map(|plugin| {
            home.join("LocalFolio/plugins")
                .join(plugin)
                .join("data/tools/zpaqfranz/zpaqfranz.exe")
        })
        .collect()
}

pub(crate) fn read_config() -> ToolConfig {
    let map = managed_tools::read_tools_config();
    ToolConfig {
        mirror_prefix: map
            .get("mirrorPrefix")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        custom_zpaq_path: map
            .get("customZpaqPath")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
    }
}

fn write_config(config: &ToolConfig) -> Result<()> {
    managed_tools::update_tools_config(|map| {
        map.insert("mirrorPrefix".into(), json!(config.mirror_prefix));
        match &config.custom_zpaq_path {
            Some(path) => {
                map.insert("customZpaqPath".into(), json!(path));
            }
            None => {
                map.remove("customZpaqPath");
            }
        }
    })?;
    Ok(())
}

/// Apply an optional mirror prefix using the same convention as LocalFolio:
/// trailing `/` concatenates directly, otherwise inserts `/`.
pub(crate) fn apply_mirror_prefix(raw_url: &str, mirror_prefix: &str) -> String {
    managed_tools::apply_mirror_prefix(raw_url, mirror_prefix)
}

pub(crate) fn is_valid_pe_executable(path: &Path) -> bool {
    managed_tools::is_valid_pe_executable(path, MIN_PE_BYTES)
}

pub(crate) fn is_valid_msi_file(path: &Path) -> bool {
    managed_tools::is_valid_msi_file(path, MIN_MSI_BYTES)
}

pub(crate) fn parse_zpaq_version(raw: &str) -> Option<String> {
    let lower = raw.to_lowercase();
    let parts: Vec<&str> = lower.split_whitespace().collect();
    parts.windows(2).find_map(|pair| {
        let value = pair[1].trim_start_matches('v').split('-').next()?;
        (matches!(pair[0], "zpaqfranz" | "version")
            && value.starts_with(|c: char| c.is_ascii_digit()))
        .then(|| value.to_string())
    })
}

pub(crate) fn supports_chunks(version: &str) -> bool {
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

pub(crate) fn extract_winfsp_msi_asset(release_json: &Value) -> Option<(String, String)> {
    let assets = release_json.get("assets")?.as_array()?;
    for asset in assets {
        let name = asset.get("name")?.as_str()?;
        let lower = name.to_lowercase();
        if lower.starts_with("winfsp-") && lower.ends_with(".msi") {
            let url = asset.get("browser_download_url")?.as_str()?;
            return Some((name.to_string(), url.to_string()));
        }
    }
    None
}

fn resolve_zpaq_engine_with_candidates(
    custom: Option<&Path>,
    managed: Option<&Path>,
    localfolio: &[PathBuf],
) -> Result<(PathBuf, &'static str)> {
    if let Some(p) = custom
        && is_valid_pe_executable(p)
    {
        return Ok((p.to_path_buf(), "custom"));
    }
    if let Some(p) = managed
        && is_valid_pe_executable(p)
    {
        return Ok((p.to_path_buf(), "managed"));
    }
    for p in localfolio {
        if is_valid_pe_executable(p) {
            return Ok((p.clone(), "localfolio"));
        }
    }
    Err("尚未安装 zpaqfranz 归档引擎，请在项目库「工具管理」中一键下载安装或导入本地 zpaqfranz.exe".into())
}

pub(crate) fn resolve_zpaq_engine() -> Result<(PathBuf, &'static str)> {
    let cfg = read_config();
    let custom = cfg
        .custom_zpaq_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let managed = managed_zpaq_path().ok();
    let localfolio = localfolio_zpaq_candidates();
    resolve_zpaq_engine_with_candidates(custom.as_deref(), managed.as_deref(), &localfolio)
}

fn hide_window(cmd: &mut Command) {
    managed_tools::hide_window(cmd);
}

pub(crate) fn probe_zpaq_version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    if let Some(parent) = path.parent() {
        cmd.current_dir(parent);
    }
    cmd.arg("-v").stdin(std::process::Stdio::null());
    hide_window(&mut cmd);
    let output = cmd.output().ok()?;
    let text = format!(
        "{} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    parse_zpaq_version(&text)
}

pub(crate) fn detect_zpaq_status() -> Value {
    let cfg = read_config();
    let managed_path = managed_zpaq_path().ok();
    match resolve_zpaq_engine() {
        Ok((path, source)) => {
            let version = probe_zpaq_version(&path);
            let chunk_ok = version
                .as_deref()
                .map(supports_chunks)
                .unwrap_or(false);
            json!({
                "installed": true,
                "source": source,
                "path": path,
                "version": version,
                "minimumVersion": ZPAQ_MIN_VERSION,
                "versionOk": chunk_ok,
                "supportsChunks": chunk_ok,
                "managedPath": managed_path,
                "customPath": cfg.custom_zpaq_path,
                "homepage": ZPAQ_HOMEPAGE_URL,
            })
        }
        Err(_) => {
            json!({
                "installed": false,
                "source": "none",
                "path": Value::Null,
                "version": Value::Null,
                "minimumVersion": ZPAQ_MIN_VERSION,
                "versionOk": false,
                "supportsChunks": false,
                "managedPath": managed_path,
                "customPath": cfg.custom_zpaq_path,
                "homepage": ZPAQ_HOMEPAGE_URL,
            })
        }
    }
}

#[cfg(windows)]
fn query_winfsp_install_dir_from_registry() -> Option<PathBuf> {
    for key in [
        r"HKLM\SOFTWARE\WOW6432Node\WinFsp",
        r"HKLM\SOFTWARE\WinFsp",
    ] {
        let mut cmd = Command::new("reg.exe");
        cmd.args(["query", key, "/v", "InstallDir"])
            .stdin(std::process::Stdio::null());
        hide_window(&mut cmd);
        let Ok(output) = cmd.output() else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            if let Some(idx) = line.find("REG_SZ") {
                let value = line[idx + "REG_SZ".len()..].trim();
                if !value.is_empty() {
                    return Some(PathBuf::from(value));
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn probe_dll_product_version(dll_path: &Path) -> Option<String> {
    let escaped = dll_path.to_string_lossy().replace('\'', "''");
    let script = format!("(Get-Item -LiteralPath '{escaped}').VersionInfo.ProductVersion");
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdin(std::process::Stdio::null());
    hide_window(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!ver.is_empty()).then_some(ver)
}

fn winfsp_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(windows)]
    {
        if let Some(dir) = query_winfsp_install_dir_from_registry() {
            candidates.push(dir.join("bin/winfsp-x64.dll"));
            candidates.push(dir.join("bin/winfsp-x86.dll"));
        }
        let pf86 = std::env::var_os("ProgramFiles(x86)")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)"));
        let pf = std::env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        for base in [pf86, pf] {
            candidates.push(base.join("WinFsp/bin/winfsp-x64.dll"));
            candidates.push(base.join("WinFsp/bin/winfsp-x86.dll"));
        }
    }
    candidates
}

pub(crate) fn detect_winfsp_status() -> Value {
    let found = winfsp_candidates().into_iter().find(|p| p.is_file());
    match found {
        Some(path) => {
            #[cfg(windows)]
            let version = probe_dll_product_version(&path);
            #[cfg(not(windows))]
            let version: Option<String> = None;
            json!({
                "installed": true,
                "path": path,
                "version": version,
                "homepage": WINFSP_HOMEPAGE_URL,
            })
        }
        None => json!({
            "installed": false,
            "path": Value::Null,
            "version": Value::Null,
            "homepage": WINFSP_HOMEPAGE_URL,
        }),
    }
}

fn build_status_snapshot() -> Value {
    let cfg = read_config();
    json!({
        "zpaq": detect_zpaq_status(),
        "winfsp": detect_winfsp_status(),
        "settings": {
            "mirrorPrefix": cfg.mirror_prefix,
            "customZpaqPath": cfg.custom_zpaq_path,
        },
        "activeMounts": super::archive::active_mounts(),
    })
}

async fn download_to_path(url: &str, dest: &Path, label: &str) -> Result<u64> {
    managed_tools::download_file_with_progress(url, dest, label, |msg| progress(msg)).await
}

fn replace_file_atomic(staged: &Path, target: &Path) -> Result<()> {
    managed_tools::replace_file_atomic(staged, target)
}

async fn install_zpaq(mirror_override: Option<String>) -> Result<Value> {
    let mut cfg = read_config();
    let mirror = mirror_override
        .as_deref()
        .unwrap_or(&cfg.mirror_prefix)
        .trim()
        .to_string();
    let url = apply_mirror_prefix(ZPAQ_DOWNLOAD_URL, &mirror);
    let dir = managed_tools_dir()?;
    fs::create_dir_all(&dir)?;
    let target = managed_zpaq_path()?;
    let staging = dir.join(format!("zpaqfranz-{}.download.tmp", std::process::id()));

    let res = download_to_path(&url, &staging, "zpaqfranz-full.exe").await;
    if let Err(err) = res {
        let _ = fs::remove_file(&staging);
        return Err(err);
    }
    if !is_valid_pe_executable(&staging) {
        let _ = fs::remove_file(&staging);
        return Err("下载的文件不是有效的 Windows 可执行程序（PE 头校验失败）".into());
    }
    replace_file_atomic(&staging, &target)?;

    // Switch back to the freshly installed managed copy.
    cfg.custom_zpaq_path = None;
    write_config(&cfg)?;
    progress("zpaqfranz 安装完成");

    let mut snap = build_status_snapshot();
    snap["message"] = json!("zpaqfranz 安装完成");
    Ok(snap)
}

async fn import_zpaq(path_override: Option<String>) -> Result<Value> {
    let chosen: Option<PathBuf> = match path_override.filter(|s| !s.trim().is_empty()) {
        Some(p) => Some(PathBuf::from(p)),
        None => tokio::task::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("选择 zpaqfranz.exe")
                .add_filter("可执行程序", &["exe"])
                .pick_file()
        })
        .await?,
    };
    let Some(src) = chosen else {
        let mut snap = build_status_snapshot();
        snap["cancelled"] = json!(true);
        return Ok(snap);
    };
    if !is_valid_pe_executable(&src) {
        return Err("所选文件不是有效的 Windows 可执行程序（PE 头校验失败）".into());
    }
    let dir = managed_tools_dir()?;
    fs::create_dir_all(&dir)?;
    let target = managed_zpaq_path()?;
    let staging = dir.join(format!("zpaqfranz-{}.import.tmp", std::process::id()));
    fs::copy(&src, &staging)?;
    replace_file_atomic(&staging, &target)?;

    let mut cfg = read_config();
    cfg.custom_zpaq_path = None;
    write_config(&cfg)?;

    let mut snap = build_status_snapshot();
    snap["cancelled"] = json!(false);
    snap["message"] = json!("已导入 zpaqfranz.exe");
    Ok(snap)
}

fn run_msi_installer(msi_path: PathBuf) -> Result<()> {
    #[cfg(windows)]
    {
        // Intentionally do NOT set CREATE_NO_WINDOW so the Windows MSI wizard & UAC prompt appear.
        let status = Command::new("msiexec.exe")
            .arg("/i")
            .arg(&msi_path)
            .status()?;
        let _ = status;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = msi_path;
        Err("仅 Windows 支持安装 WinFsp MSI".into())
    }
}

async fn install_winfsp(mirror_override: Option<String>) -> Result<Value> {
    let cfg = read_config();
    let mirror = mirror_override
        .as_deref()
        .unwrap_or(&cfg.mirror_prefix)
        .trim()
        .to_string();

    progress("正在获取 WinFsp 最新版本信息…");
    let api_url = apply_mirror_prefix(WINFSP_RELEASE_API_URL, &mirror);
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(30))
        .build()?;
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("无法访问 WinFsp Release 信息：{e}；可在工具管理中设置镜像前缀"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "无法访问 WinFsp Release 信息 (HTTP {})；可在工具管理中设置镜像前缀后重试",
            resp.status().as_u16()
        )
        .into());
    }
    let release_json: Value = resp.json().await?;
    let (asset_name, raw_download_url) = extract_winfsp_msi_asset(&release_json)
        .ok_or("WinFsp 最新 Release 中未找到 .msi 安装包")?;
    let download_url = apply_mirror_prefix(&raw_download_url, &mirror);

    let installers_dir = managed_tools_dir()?.join("installers");
    fs::create_dir_all(&installers_dir)?;
    let msi_path = installers_dir.join(&asset_name);

    download_to_path(&download_url, &msi_path, &asset_name).await?;
    if !is_valid_msi_file(&msi_path) {
        let _ = fs::remove_file(&msi_path);
        return Err("下载的文件不是有效的 Windows MSI 安装包".into());
    }

    progress("正在启动 WinFsp 安装向导…");
    tokio::task::spawn_blocking(move || run_msi_installer(msi_path)).await??;

    let mut snap = build_status_snapshot();
    let installed = snap["winfsp"]["installed"].as_bool().unwrap_or(false);
    let msg = if installed {
        "WinFsp 安装完成"
    } else {
        "已退出 WinFsp 安装向导（若尚未完成，可重试或点击重新检测）"
    };
    progress(msg);
    snap["message"] = json!(msg);
    Ok(snap)
}

async fn import_winfsp(path_override: Option<String>) -> Result<Value> {
    let chosen: Option<PathBuf> = match path_override.filter(|s| !s.trim().is_empty()) {
        Some(p) => Some(PathBuf::from(p)),
        None => tokio::task::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("选择 WinFsp 安装包 (.msi)")
                .add_filter("Windows 安装包", &["msi"])
                .pick_file()
        })
        .await?,
    };
    let Some(msi_path) = chosen else {
        let mut snap = build_status_snapshot();
        snap["cancelled"] = json!(true);
        return Ok(snap);
    };
    if !is_valid_msi_file(&msi_path) {
        return Err("所选文件不是有效的 Windows MSI 安装包".into());
    }

    progress("正在启动 WinFsp 安装向导…");
    tokio::task::spawn_blocking(move || run_msi_installer(msi_path)).await??;

    let mut snap = build_status_snapshot();
    let installed = snap["winfsp"]["installed"].as_bool().unwrap_or(false);
    let msg = if installed {
        "WinFsp 安装完成"
    } else {
        "已退出 WinFsp 安装向导（若尚未完成，可重试或点击重新检测）"
    };
    progress(msg);
    snap["cancelled"] = json!(false);
    snap["message"] = json!(msg);
    Ok(snap)
}

fn reveal_tool(tool: &str) -> Result<Value> {
    let target_path: Option<PathBuf> = match tool {
        "winfsp" => winfsp_candidates().into_iter().find(|p| p.is_file()),
        _ => resolve_zpaq_engine().ok().map(|(p, _)| p),
    };
    let reveal_target = if let Some(p) = target_path {
        p
    } else {
        let dir = managed_tools_dir()?;
        fs::create_dir_all(&dir)?;
        dir
    };
    let _ = transfer::reveal_path(&reveal_target);
    Ok(build_status_snapshot())
}

fn open_homepage(tool: &str) -> Result<Value> {
    let url = match tool {
        "winfsp" => WINFSP_HOMEPAGE_URL,
        _ => ZPAQ_HOMEPAGE_URL,
    };
    transfer::open_https_url(url).map_err(std::io::Error::other)?;
    let mut snap = build_status_snapshot();
    snap["openedUrl"] = json!(url);
    Ok(snap)
}

pub async fn handle_tools(request: ToolsRequest) -> std::result::Result<Value, String> {
    match request.action.as_str() {
        "status" => tokio::task::spawn_blocking(build_status_snapshot)
            .await
            .map_err(|e| e.to_string()),
        "saveSettings" => {
            let mut cfg = read_config();
            if let Some(mirror) = request.mirror_prefix {
                cfg.mirror_prefix = mirror.trim().to_string();
            }
            if let Some(custom) = request.custom_zpaq_path {
                let trimmed = custom.trim();
                cfg.custom_zpaq_path = if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                };
            }
            write_config(&cfg).map_err(|e| e.to_string())?;
            let mut snap = tokio::task::spawn_blocking(build_status_snapshot)
                .await
                .map_err(|e| e.to_string())?;
            snap["message"] = json!("已保存工具设置");
            Ok(snap)
        }
        "installZpaq" => {
            let _guard = TOOL_OP
                .try_lock()
                .map_err(|_| "另一个工具安装任务正在进行中".to_string())?;
            install_zpaq(request.mirror_prefix)
                .await
                .map_err(|e| e.to_string())
        }
        "importZpaq" => {
            let _guard = TOOL_OP
                .try_lock()
                .map_err(|_| "另一个工具安装任务正在进行中".to_string())?;
            import_zpaq(request.path).await.map_err(|e| e.to_string())
        }
        "installWinFsp" => {
            let _guard = TOOL_OP
                .try_lock()
                .map_err(|_| "另一个工具安装任务正在进行中".to_string())?;
            install_winfsp(request.mirror_prefix)
                .await
                .map_err(|e| e.to_string())
        }
        "importWinFsp" => {
            let _guard = TOOL_OP
                .try_lock()
                .map_err(|_| "另一个工具安装任务正在进行中".to_string())?;
            import_winfsp(request.path).await.map_err(|e| e.to_string())
        }
        "reveal" => reveal_tool(&request.tool).map_err(|e| e.to_string()),
        "openHomepage" => open_homepage(&request.tool).map_err(|e| e.to_string()),
        other => Err(format!("未知工具管理操作：{other}")),
    }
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
    fn parses_zpaq_versions_and_chunk_support() {
        assert_eq!(
            parse_zpaq_version("zpaqfranz v65.24z-JIT-GUI-L"),
            Some("65.24z".into())
        );
        assert_eq!(parse_zpaq_version("version 65.11"), Some("65.11".into()));
        assert_eq!(parse_zpaq_version("not a version"), None);
        assert!(!supports_chunks("65.10"));
        assert!(supports_chunks("65.11a"));
        assert!(supports_chunks("66.0"));
    }

    #[test]
    fn validates_pe_executable_header_and_size() {
        let dir = tempfile::tempdir().unwrap();
        let small = dir.path().join("small.exe");
        fs::write(&small, b"MZhello").unwrap();
        assert!(!is_valid_pe_executable(&small));

        let html = dir.path().join("error.exe");
        let mut buf = b"<!DOCTYPE html>".to_vec();
        buf.resize(MIN_PE_BYTES as usize, b' ');
        fs::write(&html, buf).unwrap();
        assert!(!is_valid_pe_executable(&html));

        let valid = dir.path().join("valid.exe");
        let mut pe = vec![0x4D, 0x5A];
        pe.resize(MIN_PE_BYTES as usize, 0);
        fs::write(&valid, pe).unwrap();
        assert!(is_valid_pe_executable(&valid));
    }

    #[test]
    fn validates_msi_ole_header_and_size() {
        let dir = tempfile::tempdir().unwrap();
        let bad = dir.path().join("bad.msi");
        fs::write(&bad, vec![0u8; 8192]).unwrap();
        assert!(!is_valid_msi_file(&bad));

        let good = dir.path().join("good.msi");
        let mut data = OLE_MAGIC.to_vec();
        data.resize(8192, 0);
        fs::write(&good, data).unwrap();
        assert!(is_valid_msi_file(&good));
    }

    #[test]
    fn extracts_winfsp_msi_asset_from_release_json() {
        let payload = json!({
            "assets": [
                { "name": "winfsp-2.0.23075.zip", "browser_download_url": "https://example.com/a.zip" },
                { "name": "winfsp-2.0.23075.msi", "browser_download_url": "https://example.com/winfsp.msi" }
            ]
        });
        assert_eq!(
            extract_winfsp_msi_asset(&payload),
            Some((
                "winfsp-2.0.23075.msi".into(),
                "https://example.com/winfsp.msi".into()
            ))
        );
        assert_eq!(extract_winfsp_msi_asset(&json!({ "assets": [] })), None);
    }

    #[test]
    fn resolves_zpaq_engine_by_priority() {
        let dir = tempfile::tempdir().unwrap();
        let make_pe = |name: &str| {
            let p = dir.path().join(name);
            let mut pe = vec![0x4D, 0x5A];
            pe.resize(MIN_PE_BYTES as usize, 0);
            fs::write(&p, pe).unwrap();
            p
        };
        let custom = make_pe("custom.exe");
        let managed = make_pe("managed.exe");
        let localfolio = make_pe("localfolio.exe");

        assert_eq!(
            resolve_zpaq_engine_with_candidates(
                Some(&custom),
                Some(&managed),
                std::slice::from_ref(&localfolio)
            )
            .unwrap(),
            (custom, "custom")
        );
        assert_eq!(
            resolve_zpaq_engine_with_candidates(
                None,
                Some(&managed),
                std::slice::from_ref(&localfolio)
            )
            .unwrap(),
            (managed, "managed")
        );
        assert_eq!(
            resolve_zpaq_engine_with_candidates(None, None, std::slice::from_ref(&localfolio))
                .unwrap(),
            (localfolio, "localfolio")
        );
        assert!(resolve_zpaq_engine_with_candidates(None, None, &[]).is_err());
    }
}
