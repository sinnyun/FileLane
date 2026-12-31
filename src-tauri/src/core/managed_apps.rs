//! Unified external application & tool manager.
//!
//! Consolidates FileLane's built-in archive/CDR tools (`zpaqfranz`, `WinFsp`,
//! `TraceDraw`) with a curated catalog of GitHub / official desktop software
//! plus user-defined custom entries. Lives in `core` so it can serve both the
//! Settings panel and the title-bar launcher without cross-plugin imports.

mod installed;
mod github_release;
mod github_package;
mod github_web;
mod lifecycle;
mod independent_launch;
#[cfg(windows)]
mod collaborative_launch;
pub(crate) use lifecycle::close_managed_launches_on_exit;
pub use lifecycle::LifecycleKind;
use github_release::{ReleaseAsset, ReleaseSelection};
use github_package::DownloadedPackage;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::LazyLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::core::{EventBus, managed_tools, transfer};
use crate::shared::protocol::events;

const MIN_PE_BYTES: u64 = 40 * 1024;
const MIN_MSI_BYTES: u64 = 4096;
const MIN_ZIP_BYTES: u64 = 1024;
const ZPAQ_MIN_VERSION: &str = "65.11";
const ZPAQ_DIRECT_URL: &str =
    "https://github.com/fcorbelli/zpaqfranz/releases/latest/download/zpaqfranz-full.exe";
const CONFIG_KEY_CUSTOM_ZPAQ: &str = "customZpaqPath";
const CONFIG_KEY_CUSTOM_TRACEDRAW: &str = "customTracedrawPath";
const CONFIG_KEY_CUSTOM_LMSTUDIO: &str = "customLmStudioPath";
const CONFIG_KEY_APP_OVERRIDES: &str = "appOverrides";
const CONFIG_KEY_CUSTOM_APPS: &str = "customApps";

static APP_OP_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AppCategory {
    Builtin,
    System,
    Dev,
    Productivity,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AppDownloadSource {
    #[serde(rename_all = "camelCase")]
    GithubRelease {
        owner: String,
        repo: String,
        #[serde(default)]
        asset_patterns: Vec<String>,
        #[serde(default)]
        include_prerelease: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        release_tag: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DirectUrl {
        download_url: String,
        #[serde(default)]
        file_name: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ManualPage { download_page_url: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum AppInstallKind {
    #[default]
    Auto,
    PortableExe,
    PortableZip,
    InstallerExe,
    InstallerMsi,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum AppIntegrationKind {
    #[default]
    None,
    Zpaq,
    WinFsp,
    TraceDraw,
    LmStudio,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedAppSpec {
    pub id: String,
    pub name: String,
    pub category: AppCategory,
    pub description: String,
    pub homepage_url: String,
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub integration_kind: AppIntegrationKind,
    pub source: AppDownloadSource,
    #[serde(default)]
    pub install_kind: AppInstallKind,
    #[serde(default)]
    pub executable_name: Option<String>,
    #[serde(default)]
    pub system_paths: Vec<String>,
    #[serde(default)]
    pub launch_args: Vec<String>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppInstallOverride {
    pub custom_path: Option<String>,
    pub installed_version: Option<String>,
    pub installed_asset: Option<String>,
    pub installed_at: Option<u64>,
    pub downloaded: Option<DownloadedPackage>,
    pub portable_entry: Option<String>,
    pub launch_args: Option<Vec<String>>,
    pub close_on_exit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedAppStatus {
    pub spec: ManagedAppSpec,
    pub installed: bool,
    pub source: String,
    pub path: Option<String>,
    pub managed_dir: String,
    pub downloaded: Option<DownloadedPackage>,
    pub custom_path: Option<String>,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub latest_release_url: Option<String>,
    pub has_update: bool,
    pub launchable: bool,
    pub lifecycle_kind: LifecycleKind,
    pub close_on_exit: bool,
    pub close_on_exit_supported: bool,
    pub minimum_version: Option<String>,
    pub version_ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedAppsSettings {
    pub storage_dir: String,
    pub default_storage_dir: String,
    pub mirror_prefix: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedAppsSnapshot {
    pub apps: Vec<ManagedAppStatus>,
    pub settings: ManagedAppsSettings,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opened_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_app: Option<ManagedAppSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_selection: Option<ReleaseSelection>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManagedAppsRequest {
    pub action: String,
    pub app_id: Option<String>,
    pub mirror_prefix: Option<String>,
    pub storage_dir: Option<String>,
    pub custom_path: Option<String>,
    pub github_url: Option<String>,
    pub release_tag: Option<String>,
    pub asset_id: Option<u64>,
    pub app: Option<ManagedAppSpec>,
    pub close_on_exit: Option<bool>,
}

#[derive(Debug, Clone)]
struct ReleaseInfo {
    tag_name: String,
    html_url: Option<String>,
    assets: Vec<(String, String)>,
    packages: Vec<ReleaseAsset>,
}

fn gh_spec(
    id: &str,
    name: &str,
    category: AppCategory,
    description: &str,
    owner: &str,
    repo: &str,
    asset_patterns: &[&str],
    executable_name: Option<&str>,
    system_paths: &[&str],
    notes: Option<&str>,
) -> ManagedAppSpec {
    ManagedAppSpec {
        id: id.to_string(),
        name: name.to_string(),
        category,
        description: description.to_string(),
        homepage_url: format!("https://github.com/{owner}/{repo}"),
        builtin: true,
        integration_kind: AppIntegrationKind::None,
        source: AppDownloadSource::GithubRelease {
            owner: owner.to_string(),
            repo: repo.to_string(),
            asset_patterns: asset_patterns.iter().map(|s| s.to_string()).collect(),
            include_prerelease: false,
            release_tag: None,
        },
        install_kind: AppInstallKind::Auto,
        executable_name: executable_name.map(ToOwned::to_owned),
        system_paths: system_paths.iter().map(|s| s.to_string()).collect(),
        launch_args: Vec::new(),
        notes: notes.map(ToOwned::to_owned),
    }
}

/// Built-in catalog consolidating FileLane's archive/CDR tools and the curated
/// official GitHub repositories.
pub fn builtin_catalog() -> Vec<ManagedAppSpec> {
    vec![
        // --- Built-in integrated tools ---
        ManagedAppSpec {
            id: "zpaqfranz".into(),
            name: "zpaqfranz".into(),
            category: AppCategory::Builtin,
            description: "项目库分卷归档、校验与按需提取引擎（要求版本 ≥ 65.11）。".into(),
            homepage_url: "https://github.com/fcorbelli/zpaqfranz/releases".into(),
            builtin: true,
            integration_kind: AppIntegrationKind::Zpaq,
            source: AppDownloadSource::DirectUrl {
                download_url: ZPAQ_DIRECT_URL.into(),
                file_name: Some("zpaqfranz-full.exe".into()),
            },
            install_kind: AppInstallKind::PortableExe,
            executable_name: Some("zpaqfranz.exe".into()),
            system_paths: Vec::new(),
            launch_args: Vec::new(),
            notes: Some("与项目库归档工具共用托管副本及 customZpaqPath 设置。".into()),
        },
        ManagedAppSpec {
            id: "winfsp".into(),
            name: "WinFsp".into(),
            category: AppCategory::Builtin,
            description: "Windows 用户态文件系统驱动，启用 .zpaq 只读虚拟盘挂载。".into(),
            homepage_url: "https://github.com/winfsp/winfsp".into(),
            builtin: true,
            integration_kind: AppIntegrationKind::WinFsp,
            source: AppDownloadSource::GithubRelease {
                owner: "winfsp".into(),
                repo: "winfsp".into(),
                asset_patterns: vec!["winfsp-*.msi".into()],
                include_prerelease: false,
            release_tag: None,
            },
            install_kind: AppInstallKind::InstallerMsi,
            executable_name: None,
            system_paths: Vec::new(),
            launch_args: Vec::new(),
            notes: Some("系统驱动组件，安装后会弹出 Windows MSI 安装向导。".into()),
        },
        ManagedAppSpec {
            id: "tracedraw".into(),
            name: "TraceDraw".into(),
            category: AppCategory::Builtin,
            description: "开源 .cdr 矢量引擎与 MCP 服务，支持脚本化读取、模板替换、转曲与导出。".into(),
            homepage_url: "https://github.com/tracedraw/tracedraw/releases".into(),
            builtin: true,
            integration_kind: AppIntegrationKind::TraceDraw,
            source: AppDownloadSource::GithubRelease {
                owner: "tracedraw".into(),
                repo: "tracedraw".into(),
                asset_patterns: vec!["*win*x64*.zip".into(), "*windows*.zip".into()],
                include_prerelease: false,
            release_tag: None,
            },
            install_kind: AppInstallKind::PortableZip,
            executable_name: Some("tracedraw.exe".into()),
            system_paths: vec![
                r"%ProgramFiles%\TraceDraw\tracedraw.exe".into(),
                r"%LOCALAPPDATA%\Programs\TraceDraw\tracedraw.exe".into(),
            ],
            launch_args: Vec::new(),
            notes: Some("与 CDR / TraceDraw Bridge 共用托管副本及 customTracedrawPath 设置。".into()),
        },
        ManagedAppSpec {
            id: "lmstudio".into(),
            name: "LM Studio".into(),
            category: AppCategory::Builtin,
            description: "本地视觉大模型与向量模型运行时，为资产库提供 AI 识别、内容索引、自动标签与语义搜图。".into(),
            homepage_url: "https://lmstudio.ai/".into(),
            builtin: true,
            integration_kind: AppIntegrationKind::LmStudio,
            source: AppDownloadSource::ManualPage {
                download_page_url: "https://lmstudio.ai/download".into(),
            },
            install_kind: AppInstallKind::InstallerExe,
            executable_name: Some("LM Studio.exe".into()),
            system_paths: vec![
                r"%LOCALAPPDATA%\Programs\LM Studio\LM Studio.exe".into(),
                r"%LOCALAPPDATA%\LM-Studio\LM Studio.exe".into(),
                r"%ProgramFiles%\LM Studio\LM Studio.exe".into(),
            ],
            launch_args: Vec::new(),
            notes: Some("支持通过 lms CLI 自动启动本地 OpenAI 兼容服务（默认 http://127.0.0.1:1234/v1）。".into()),
        },
        // --- System monitoring, cleaning & toolbox ---
        gh_spec(
            "argus",
            "Argus",
            AppCategory::System,
            "Rust + GPUI 编写的高性能 Windows 任务管理器，默认记录 30 天资源负载历史。",
            "Ray-lea",
            "Argus",
            &["*win*x64*.zip", "*x86_64*windows*.zip", "*setup*.exe", "*.msi"],
            Some("argus.exe"),
            &[r"%LOCALAPPDATA%\Programs\Argus\argus.exe"],
            Some("可回溯历史负载峰值；后台常驻进程可在软件内按需开关。"),
        ),
        gh_spec(
            "light-c",
            "Light C",
            AppCategory::System,
            "轻量 Windows C 盘清理工具，支持聊天软件与 AI 工具/模型缓存清理。",
            "Chunyu33",
            "light-c",
            &["*x64-setup*.exe", "*x64*.msi", "*win*x64*.zip"],
            Some("LightC.exe"),
            &[r"%LOCALAPPDATA%\Programs\LightC\LightC.exe"],
            Some("覆盖 Claude Code、Cursor、Trae、微信、QQ 等缓存目录。"),
        ),
        gh_spec(
            "tools3000",
            "Tools 3000 (Tool3k)",
            AppCategory::System,
            "纯原生 C++20/Rust 轻量效率工具合集，无 Electron/WebView2，支持按需关闭模块。",
            "yuan278501381",
            "Tools3000",
            &["*win*x64*.zip", "*x64*.zip", "*setup*.exe", "*.msi"],
            Some("Tools3000.exe"),
            &[r"%LOCALAPPDATA%\Programs\Tools3000\Tools3000.exe"],
            Some("集成 NTFS/SMB 检索、剪贴板、离线 OCR、翻译与截图等模块。"),
        ),
        // --- Editors, terminal, downloader & search ---
        gh_spec(
            "winc",
            "Winc",
            AppCategory::Dev,
            "chenyme / DEEIX-AI 基于 Rust 与 CPUI 构建的轻量桌面编辑器，打开大 Markdown 顺滑。",
            "DEEIX-AI",
            "Winc",
            &["*win*x64*.zip", "*x64*.msi", "*setup*.exe", "*.exe"],
            Some("winc.exe"),
            &[r"%LOCALAPPDATA%\Programs\Winc\winc.exe"],
            None,
        ),
        gh_spec(
            "zed",
            "Zed",
            AppCategory::Dev,
            "Rust 编写的高性能 GPU 加速代码编辑器，支持大文件流畅滚动与协作。",
            "zed-industries",
            "zed",
            &["Zed-x86_64.exe", "*x86_64*.exe", "*win*x64*.zip"],
            Some("Zed.exe"),
            &[
                r"%LOCALAPPDATA%\Programs\Zed\Zed.exe",
                r"%ProgramFiles%\Zed\Zed.exe",
            ],
            None,
        ),
        gh_spec(
            "wezterm",
            "WezTerm",
            AppCategory::Dev,
            "Rust 编写的 GPU 加速跨平台终端模拟器与多路复用器。",
            "wezterm",
            "wezterm",
            &["WezTerm-windows-*.zip", "*windows*.zip", "*setup*.exe"],
            Some("wezterm-gui.exe"),
            &[
                r"%ProgramFiles%\WezTerm\wezterm-gui.exe",
                r"%LOCALAPPDATA%\Programs\WezTerm\wezterm-gui.exe",
            ],
            None,
        ),
        gh_spec(
            "prism",
            "Prism 下载器",
            AppCategory::Dev,
            "开源跨平台多线程下载管理与加速器（IDM 开源替代方向）。",
            "FortoGraphy",
            "prism-download-manager",
            &["*win*x64*.zip", "*x64-setup*.exe", "*.msi", "*windows*.exe"],
            Some("prism.exe"),
            &[r"%LOCALAPPDATA%\Programs\Prism\prism.exe"],
            None,
        ),
        gh_spec(
            "vestigo",
            "Vestigo",
            AppCategory::Dev,
            "Rust + GPUI 构建的 Windows 快速文件检索工具（类 Everything 体验）。",
            "ipavlin98",
            "vestigo",
            &["*win*x64*.zip", "*x86_64*windows*.zip", "*.msi", "*.exe"],
            Some("vestigo.exe"),
            &[r"%LOCALAPPDATA%\Programs\Vestigo\vestigo.exe"],
            None,
        ),
        // --- Browser, IME & creative/CAD suite ---
        gh_spec(
            "ardia",
            "Ardia",
            AppCategory::Productivity,
            "开源 Chromium 侧边栏浏览器，内置 uBlock Origin 与 Agent 工作流支持（替代 Zen/Arc 方向）。",
            "ardia-browser",
            "ardia",
            &["*win*x64*.zip", "*x64*.msi", "*setup*.exe", "*.exe"],
            Some("ardia.exe"),
            &[
                r"%LOCALAPPDATA%\Programs\Ardia\ardia.exe",
                r"%ProgramFiles%\Ardia\ardia.exe",
            ],
            None,
        ),
        gh_spec(
            "windinput",
            "清风输入法 (WindInput)",
            AppCategory::Productivity,
            "Rust 编写的轻量开源中文输入法，专注五笔/码表并支持全拼、双拼与混输。",
            "huanfeng",
            "WindInput",
            &["*win*x64*.zip", "*x64*.msi", "*setup*.exe", "*.exe"],
            None,
            &[r"%ProgramFiles%\WindInput\WindInput.exe"],
            Some("官方英文仓库名 WindInput。"),
        ),
        gh_spec(
            "freetype-ime",
            "FreeType 输入法",
            AppCategory::Productivity,
            "主打本地优先与隐私保护的 Windows 开源中文输入法，支持全拼/双拼与词库迁移。",
            "OUBIGFA",
            "FreeType",
            &["*win*x64*.zip", "*x64*.msi", "*setup*.exe", "*.exe"],
            None,
            &[r"%ProgramFiles%\FreeType\FreeType.exe"],
            Some("本地运行不联网发送输入内容。"),
        ),
        gh_spec(
            "artcraft",
            "ArtCraft",
            AppCategory::Productivity,
            "Rust 开源创意设计生态与启动器套件（PhotoCraft / VectorCraft / FilmCraft 等）。",
            "storytold",
            "artcraft",
            &["*win*x64*.zip", "*x64*.msi", "*setup*.exe", "*.exe"],
            Some("artcraft.exe"),
            &[
                r"%LOCALAPPDATA%\Programs\ArtCraft\artcraft.exe",
                r"%ProgramFiles%\ArtCraft\artcraft.exe",
            ],
            Some("可联动启动/更新 ArtCraft 生态与 SolidCraft。"),
        ),
        gh_spec(
            "solidcraft",
            "SolidCraft",
            AppCategory::Productivity,
            "纯 Rust 编写的开源参数化 3D CAD 应用（类 SolidWorks 方向），支持装配与 MCP。",
            "tangency-labs",
            "solidcraft",
            &["*win*x64*.zip", "*x64*.msi", "*setup*.exe", "*.exe"],
            Some("solidcraft.exe"),
            &[
                r"%LOCALAPPDATA%\Programs\SolidCraft\solidcraft.exe",
                r"%ProgramFiles%\SolidCraft\solidcraft.exe",
            ],
            Some("原 bherbruck/solidcraft，现托管于 tangency-labs/solidcraft。"),
        ),
    ]
}

fn expand_env_vars(raw: &str) -> String {
    let mut out = raw.to_string();
    for key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)", "APPDATA", "USERPROFILE"] {
        let token = format!("%{key}%");
        if out.contains(&token)
            && let Some(val) = std::env::var_os(key).map(|v| v.to_string_lossy().to_string())
        {
            out = out.replace(&token, &val);
        }
    }
    out
}

fn read_overrides_from(config: &Map<String, Value>) -> HashMap<String, AppInstallOverride> {
    config
        .get(CONFIG_KEY_APP_OVERRIDES)
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

pub(crate) fn portable_tracedraw() -> Option<PathBuf> {
    let spec = builtin_catalog().into_iter().find(|app| app.id == "tracedraw")?;
    let overrides = read_overrides_from(&managed_tools::read_tools_config());
    github_package::portable_entry(&spec, overrides.get(&spec.id))
}

/// Resolve the configured or installed LM Studio executable using the shared
/// `managed_apps` lookup order (override/custom path -> managed dir -> system paths).
pub fn resolve_lmstudio_executable() -> Option<PathBuf> {
    let config = managed_tools::read_tools_config();
    let spec = builtin_catalog().into_iter().find(|app| app.id == "lmstudio")?;
    let overrides = read_overrides_from(&config);
    let ov = overrides.get(&spec.id);
    let custom = config
        .get(CONFIG_KEY_CUSTOM_LMSTUDIO)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| ov.and_then(|o| o.custom_path.as_deref()).map(str::trim).filter(|s| !s.is_empty()));
    if let Some(p) = custom.map(PathBuf::from).filter(|p| is_valid_binary(p)) {
        return Some(p);
    }
    if let Some(p) = github_package::portable_entry(&spec, ov) {
        return Some(p);
    }
    if let Ok(dir) = managed_dir_for(&spec)
        && let Some(p) = find_best_exe_in_dir(&dir, spec.executable_name.as_deref(), 0)
    {
        return Some(p);
    }
    find_system_exe(&spec)
}

/// Locate the `lms` CLI binary shipped with LM Studio.
pub fn resolve_lmstudio_cli() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    let cli_name = if cfg!(windows) { "lms.exe" } else { "lms" };
    if let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    {
        candidates.push(home.join(".lmstudio").join("bin").join(cli_name));
        candidates.push(home.join(".cache").join("lm-studio").join("bin").join(cli_name));
    }
    if let Some(exe) = resolve_lmstudio_executable()
        && let Some(parent) = exe.parent()
    {
        candidates.push(parent.join(cli_name));
        candidates.push(parent.join("resources").join("app").join(".webpack").join(cli_name));
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join(cli_name));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Summary of LM Studio installation status for the asset vault AI panel.
pub fn lmstudio_status_summary() -> Value {
    let exe = resolve_lmstudio_executable();
    let cli = resolve_lmstudio_cli();
    let installed = exe.is_some() || cli.is_some();
    json!({
        "installed": installed,
        "exePath": exe.map(|p| p.to_string_lossy().to_string()),
        "cliPath": cli.map(|p| p.to_string_lossy().to_string()),
        "downloadUrl": "https://lmstudio.ai/download",
    })
}

fn read_custom_apps_from(config: &Map<String, Value>) -> Vec<ManagedAppSpec> {
    config
        .get(CONFIG_KEY_CUSTOM_APPS)
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

fn update_override<F>(app_id: &str, mutate: F) -> Result<(), String>
where
    F: FnOnce(&mut AppInstallOverride),
{
    let id = app_id.to_string();
    managed_tools::update_tools_config(|map| {
        let mut overrides = read_overrides_from(map);
        let entry = overrides.entry(id).or_default();
        mutate(entry);
        if let Ok(val) = serde_json::to_value(overrides) {
            map.insert(CONFIG_KEY_APP_OVERRIDES.to_string(), val);
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn upsert_custom_app_at(path: &Path, mut spec: ManagedAppSpec) -> Result<(), String> {
    let name = spec.name.trim().to_string();
    if name.is_empty() {
        return Err("软件名称不能为空".into());
    }
    let id = if spec.id.trim().is_empty() {
        slugify_id(&name)
    } else {
        slugify_id(&spec.id)
    };
    if builtin_catalog().iter().any(|b| b.id == id) {
        return Err(format!("应用 ID「{id}」与内置条目冲突，请换一个名称"));
    }
    spec.id = id.clone();
    spec.name = name;
    spec.builtin = false;
    spec.integration_kind = AppIntegrationKind::None;

    managed_tools::update_tools_config_at(path, |map| {
        let mut apps = read_custom_apps_from(map);
        if let Some(pos) = apps.iter().position(|a| a.id == id) {
            apps[pos] = spec;
        } else {
            apps.push(spec);
        }
        if let Ok(val) = serde_json::to_value(apps) {
            map.insert(CONFIG_KEY_CUSTOM_APPS.to_string(), val);
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn remove_custom_app_at(path: &Path, app_id: &str) -> Result<(), String> {
    managed_tools::update_tools_config_at(path, |map| {
        let mut apps = read_custom_apps_from(map);
        apps.retain(|a| a.id != app_id);
        if let Ok(val) = serde_json::to_value(apps) {
            map.insert(CONFIG_KEY_CUSTOM_APPS.to_string(), val);
        }
        let mut overrides = read_overrides_from(map);
        overrides.remove(app_id);
        if let Ok(val) = serde_json::to_value(overrides) {
            map.insert(CONFIG_KEY_APP_OVERRIDES.to_string(), val);
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn slugify_id(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("custom-{ts}")
    } else {
        trimmed
    }
}

fn all_specs(config: &Map<String, Value>) -> Vec<ManagedAppSpec> {
    let mut list = builtin_catalog();
    list.extend(read_custom_apps_from(config));
    list
}

fn find_spec(config: &Map<String, Value>, app_id: &str) -> Result<ManagedAppSpec, String> {
    all_specs(config)
        .into_iter()
        .find(|s| s.id == app_id)
        .ok_or_else(|| format!("未找到应用或工具：{app_id}"))
}

fn managed_dir_for(spec: &ManagedAppSpec) -> Result<PathBuf, String> {
    match spec.integration_kind {
        AppIntegrationKind::Zpaq => managed_tools::managed_tools_dir(),
        AppIntegrationKind::TraceDraw => Ok(managed_tools::managed_tools_dir()?.join("tracedraw")),
        AppIntegrationKind::WinFsp => Ok(managed_tools::managed_tools_dir()?.join("winfsp")),
        AppIntegrationKind::LmStudio => Ok(managed_tools::managed_tools_dir()?.join("lmstudio")),
        AppIntegrationKind::None => Ok(managed_tools::read_apps_storage_dir()?.join(&spec.id)),
    }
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

fn parse_zpaq_version(raw: &str) -> Option<String> {
    let lower = raw.to_lowercase();
    let parts: Vec<&str> = lower.split_whitespace().collect();
    parts.windows(2).find_map(|pair| {
        let value = pair[1].trim_start_matches('v').split('-').next()?;
        (matches!(pair[0], "zpaqfranz" | "version")
            && value.starts_with(|c: char| c.is_ascii_digit()))
        .then(|| value.to_string())
    })
}

fn supports_zpaq_chunks(version: &str) -> bool {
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

fn probe_zpaq_version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    if let Some(parent) = path.parent() {
        cmd.current_dir(parent);
    }
    cmd.arg("-v").stdin(std::process::Stdio::null());
    managed_tools::hide_window(&mut cmd);
    let output = cmd.output().ok()?;
    let text = format!(
        "{} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    parse_zpaq_version(&text)
}

#[cfg(windows)]
fn query_winfsp_install_dir_from_registry() -> Option<PathBuf> {
    for key in [r"HKLM\SOFTWARE\WOW6432Node\WinFsp", r"HKLM\SOFTWARE\WinFsp"] {
        let mut cmd = Command::new("reg.exe");
        cmd.args(["query", key, "/v", "InstallDir"])
            .stdin(std::process::Stdio::null());
        managed_tools::hide_window(&mut cmd);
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
    managed_tools::hide_window(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!ver.is_empty()).then_some(ver)
}

fn find_winfsp_dll() -> Option<PathBuf> {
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
    candidates.into_iter().find(|p| p.is_file())
}

fn find_best_exe_in_dir(dir: &Path, preferred_name: Option<&str>, depth: usize) -> Option<PathBuf> {
    if depth > 3 || !dir.is_dir() {
        return None;
    }
    let preferred_lower = preferred_name.map(|s| s.to_lowercase());
    let mut candidates: Vec<(PathBuf, u64)> = Vec::new();

    fn walk(
        current: &Path,
        depth: usize,
        max_depth: usize,
        preferred_lower: Option<&str>,
        out: &mut Vec<(PathBuf, u64)>,
        exact: &mut Option<PathBuf>,
    ) {
        if depth > max_depth || exact.is_some() {
            return;
        }
        let Ok(entries) = fs::read_dir(current) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_lowercase();
                if !name.ends_with(".exe") {
                    continue;
                }
                if name.starts_with("unins")
                    || name.contains("uninstall")
                    || name.contains("crashpad")
                    || name.contains("crashreporter")
                {
                    continue;
                }
                if !is_valid_binary(&path) {
                    continue;
                }
                if let Some(pref) = preferred_lower
                    && name == pref
                {
                    *exact = Some(path);
                    return;
                }
                let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                out.push((path, size));
            } else if path.is_dir() {
                walk(&path, depth + 1, max_depth, preferred_lower, out, exact);
            }
        }
    }

    let mut exact = None;
    walk(
        dir,
        depth,
        3,
        preferred_lower.as_deref(),
        &mut candidates,
        &mut exact,
    );
    if exact.is_some() {
        return exact;
    }
    candidates.sort_by(|a, b| b.1.cmp(&a.1));
    candidates.into_iter().next().map(|(p, _)| p)
}

fn find_system_exe(spec: &ManagedAppSpec) -> Option<PathBuf> {
    for raw in &spec.system_paths {
        let expanded = PathBuf::from(expand_env_vars(raw));
        if is_valid_binary(&expanded) {
            return Some(expanded);
        }
    }
    if let Some(exe_name) = spec.executable_name.as_deref()
        && let Some(path_var) = std::env::var_os("PATH")
    {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(exe_name);
            if is_valid_binary(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn detect_app_status(
    apps: &[installed::Entry],
    spec: &ManagedAppSpec,
    config: &Map<String, Value>,
    overrides: &HashMap<String, AppInstallOverride>,
    release: Option<&ReleaseInfo>,
    release_error: Option<String>,
) -> ManagedAppStatus {
    let ov = overrides.get(&spec.id);
    let managed_dir = managed_dir_for(spec)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let (installed, source, path, custom_path, installed_version, launchable, minimum_version, version_ok) =
        match spec.integration_kind {
            AppIntegrationKind::Zpaq => {
                let custom = config
                    .get(CONFIG_KEY_CUSTOM_ZPAQ)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                let managed_exe = managed_tools::managed_tools_dir()
                    .ok()
                    .map(|d| d.join("zpaqfranz.exe"));
                let resolved = custom
                    .as_deref()
                    .map(PathBuf::from)
                    .filter(|p| is_valid_binary(p))
                    .map(|p| (p, "custom"))
                    .or_else(|| {
                        managed_exe
                            .filter(|p| is_valid_binary(p))
                            .map(|p| (p, "managed"))
                    })
                    .or_else(|| {
                        localfolio_zpaq_candidates()
                            .into_iter()
                            .find(|p| is_valid_binary(p))
                            .map(|p| (p, "localfolio"))
                    });
                match resolved {
                    Some((p, src)) => {
                        let ver = probe_zpaq_version(&p)
                            .or_else(|| ov.and_then(|o| o.installed_version.clone()));
                        let ok = ver.as_deref().map(supports_zpaq_chunks).unwrap_or(false);
                        (
                            true,
                            src.to_string(),
                            Some(p.to_string_lossy().to_string()),
                            custom,
                            ver,
                            true,
                            Some(ZPAQ_MIN_VERSION.to_string()),
                            ok,
                        )
                    }
                    None => (
                        false,
                        "none".to_string(),
                        None,
                        custom,
                        None,
                        false,
                        Some(ZPAQ_MIN_VERSION.to_string()),
                        false,
                    ),
                }
            }
            AppIntegrationKind::WinFsp => match find_winfsp_dll() {
                Some(dll) => {
                    #[cfg(windows)]
                    let ver = probe_dll_product_version(&dll);
                    #[cfg(not(windows))]
                    let ver: Option<String> = None;
                    (
                        true,
                        "system".to_string(),
                        Some(dll.to_string_lossy().to_string()),
                        None,
                        ver.or_else(|| ov.and_then(|o| o.installed_version.clone())),
                        false,
                        None,
                        true,
                    )
                }
                None => (false, "none".to_string(), None, None, None, false, None, false),
            },
            AppIntegrationKind::TraceDraw => {
                let custom = config
                    .get(CONFIG_KEY_CUSTOM_TRACEDRAW)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                let managed_exe = PathBuf::from(&managed_dir).join(if cfg!(windows) {
                    "tracedraw.exe"
                } else {
                    "tracedraw"
                });
                let resolved = custom
                    .as_deref()
                    .map(PathBuf::from)
                    .filter(|p| is_valid_binary(p))
                    .map(|p| {let owned=github_package::portable_entry(spec,ov).as_ref()==Some(&p); (p, if owned{"managed"}else{"custom"})})
                    .or_else(||github_package::portable_entry(spec,ov).map(|p|(p,"managed")))
                    .or_else(|| {
                        is_valid_binary(&managed_exe).then_some((managed_exe, "managed"))
                    })
                    .or_else(|| find_system_exe(spec).or_else(|| installed::resolve(apps, spec)).map(|p| (p, "system")));
                match resolved {
                    Some((p, src)) => (
                        true,
                        src.to_string(),
                        Some(p.to_string_lossy().to_string()),
                        custom,
                        ov.and_then(|o| o.installed_version.clone()),
                        true,
                        None,
                        true,
                    ),
                    None => (false, "none".to_string(), None, custom, None, false, None, false),
                }
            }
            AppIntegrationKind::LmStudio => {
                let custom = config
                    .get(CONFIG_KEY_CUSTOM_LMSTUDIO)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .or_else(|| ov.and_then(|o| o.custom_path.clone()).filter(|s| !s.trim().is_empty()));
                let resolved = custom
                    .as_deref()
                    .map(PathBuf::from)
                    .filter(|p| is_valid_binary(p))
                    .map(|p| (p, "custom"))
                    .or_else(|| github_package::portable_entry(spec, ov).map(|p| (p, "managed")))
                    .or_else(|| {
                        find_best_exe_in_dir(
                            Path::new(&managed_dir),
                            spec.executable_name.as_deref(),
                            0,
                        )
                        .map(|p| (p, "managed"))
                    })
                    .or_else(|| find_system_exe(spec).or_else(|| installed::resolve(apps, spec)).map(|p| (p, "system")));
                match resolved {
                    Some((p, src)) => (
                        true,
                        src.to_string(),
                        Some(p.to_string_lossy().to_string()),
                        custom,
                        ov.and_then(|o| o.installed_version.clone()),
                        true,
                        None,
                        true,
                    ),
                    None => (false, "none".to_string(), None, custom, None, false, None, false),
                }
            }
            AppIntegrationKind::None => {
                let custom = ov
                    .and_then(|o| o.custom_path.clone())
                    .filter(|s| !s.trim().is_empty());
                let resolved = custom
                    .as_deref()
                    .map(PathBuf::from)
                    .filter(|p| is_valid_binary(p))
                    .map(|p| (p, "custom"))
                    .or_else(|| github_package::portable_entry(spec, ov).map(|p| (p, "managed")))
                    .or_else(|| {
                        find_best_exe_in_dir(
                            Path::new(&managed_dir),
                            spec.executable_name.as_deref(),
                            0,
                        )
                        .map(|p| (p, "managed"))
                    })
                    .or_else(|| find_system_exe(spec).or_else(|| installed::resolve(apps, spec)).map(|p| (p, "system")));
                match resolved {
                    Some((p, src)) => (
                        true,
                        src.to_string(),
                        Some(p.to_string_lossy().to_string()),
                        custom,
                        ov.and_then(|o| o.installed_version.clone()),
                        true,
                        None,
                        true,
                    ),
                    None => (false, "none".to_string(), None, custom, None, false, None, false),
                }
            }
        };

    let latest_version = release.map(|r| normalize_version(&r.tag_name));
    let latest_release_url = release.and_then(|r| r.html_url.clone());
    let has_update = match (&installed_version, &latest_version, installed) {
        (Some(cur), Some(latest), true) => is_newer_version(cur, latest),
        _ => false,
    };

    let close_on_exit_supported = lifecycle::supports_policy(spec);
    ManagedAppStatus {
        spec: spec.clone(),
        lifecycle_kind: lifecycle::lifecycle_kind(spec),
        close_on_exit_supported,
        close_on_exit: lifecycle::configured_policy(config, spec),
        installed,
        source,
        path,
        downloaded: ov.and_then(|o| o.downloaded.as_ref()).filter(|d| github_package::cached_path(spec, d).is_ok()).cloned(),
        managed_dir,
        custom_path,
        installed_version,
        latest_version,
        latest_release_url,
        has_update,
        launchable,
        minimum_version,
        version_ok,
        error: release_error,
    }
}

fn build_snapshot(
    releases: &HashMap<String, Result<ReleaseInfo, String>>,
    message: Option<String>,
) -> ManagedAppsSnapshot {
    let config = managed_tools::read_tools_config();
    let overrides = read_overrides_from(&config);
    let specs = all_specs(&config);
    let apps = installed::read();
    let apps = specs
        .iter()
        .map(|spec| match releases.get(&spec.id) {
            Some(Ok(info)) => detect_app_status(&apps, spec, &config, &overrides, Some(info), None),
            Some(Err(err)) => {
                detect_app_status(&apps, spec, &config, &overrides, None, Some(err.clone()))
            }
            None => detect_app_status(&apps, spec, &config, &overrides, None, None),
        })
        .collect();

    let default_storage_dir = managed_tools::managed_tools_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let storage_dir = managed_tools::read_apps_storage_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| default_storage_dir.clone());
    let mirror_prefix = managed_tools::read_shared_mirror_prefix();

    ManagedAppsSnapshot {
        apps,
        settings: ManagedAppsSettings {
            storage_dir,
            default_storage_dir,
            mirror_prefix,
        },
        message,
        cancelled: None,
        opened_url: None,
        resolved_app: None,
        release_selection: None,
    }
}

/// Parse a GitHub repository URL, release URL, `.git` URL, or `owner/repo` shorthand.
pub fn parse_github_url(raw: &str) -> Option<(String, String)> {
    let mut s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(pos) = s.find(['?', '#']) {
        s = &s[..pos];
    }
    let s = s.trim_end_matches('/');

    let path = if let Some(rest) = s
        .strip_prefix("https://github.com/")
        .or_else(|| s.strip_prefix("http://github.com/"))
        .or_else(|| s.strip_prefix("https://www.github.com/"))
        .or_else(|| s.strip_prefix("http://www.github.com/"))
        .or_else(|| s.strip_prefix("github.com/"))
        .or_else(|| s.strip_prefix("www.github.com/"))
    {
        rest
    } else if !s.contains("://") && !s.contains(' ') {
        s
    } else {
        return None;
    };

    let mut segments = path.split('/').filter(|p| !p.is_empty());
    let owner = segments.next()?.trim();
    let repo_raw = segments.next()?.trim();
    let repo = repo_raw.strip_suffix(".git").unwrap_or(repo_raw).trim();

    let is_valid_seg = |seg: &str| {
        !seg.is_empty()
            && seg != "."
            && seg != ".."
            && seg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };

    if !is_valid_seg(owner) || !is_valid_seg(repo) {
        return None;
    }
    Some((owner.to_string(), repo.to_string()))
}

/// Turn a concrete release asset filename into a version-agnostic wildcard pattern.
/// e.g. `MyApp-v1.2.3-win-x64.zip` -> `MyApp-*-win-x64.zip`
pub fn derive_asset_pattern(asset_name: &str) -> String {
    let name = asset_name.trim();
    if name.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(name.len());
    let bytes = name.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let is_v_prefix = (bytes[i] == b'v' || bytes[i] == b'V')
            && i + 1 < bytes.len()
            && bytes[i + 1].is_ascii_digit()
            && (i == 0 || matches!(bytes[i - 1], b'-' | b'_' | b'.'));
        let is_ver_start = bytes[i].is_ascii_digit()
            && (i == 0 || matches!(bytes[i - 1], b'-' | b'_' | b'.'));

        if is_v_prefix || is_ver_start {
            let mut j = if is_v_prefix { i + 1 } else { i };
            let mut dots = 0usize;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                if bytes[j] == b'.' {
                    dots += 1;
                }
                j += 1;
            }
            // Trim trailing dot before file extension (e.g. `.zip`)
            if j > i && bytes[j - 1] == b'.' {
                j -= 1;
                dots = dots.saturating_sub(1);
            }
            if dots >= 1 {
                if !out.ends_with('*') {
                    out.push('*');
                }
                i = j;
                continue;
            }
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    // Collapse consecutive wildcards just in case.
    while out.contains("**") {
        out = out.replace("**", "*");
    }
    out
}

/// Infer an app category from GitHub topics and description.
pub fn infer_category(topics: &[String], description: &str) -> AppCategory {
    let haystack = format!("{} {}", topics.join(" "), description).to_lowercase();
    let has_any = |kws: &[&str]| kws.iter().any(|k| haystack.contains(k));

    if has_any(&[
        "cleaner",
        "cleanup",
        "task-manager",
        "task manager",
        "system monitor",
        "monitor",
        "toolbox",
        "utility",
        "utilities",
        "清理",
        "任务管理器",
        "监控",
        "工具箱",
    ]) {
        AppCategory::System
    } else if has_any(&[
        "editor",
        "terminal",
        "ide",
        "downloader",
        "download manager",
        "file search",
        "search tool",
        "code",
        "cli",
        "developer",
        "编辑器",
        "终端",
        "下载器",
        "检索",
    ]) {
        AppCategory::Dev
    } else if has_any(&[
        "browser",
        "input method",
        "ime",
        "pinyin",
        "wubi",
        "cad",
        "3d",
        "design",
        "creative",
        "craft",
        "浏览器",
        "输入法",
        "设计",
    ]) {
        AppCategory::Productivity
    } else {
        AppCategory::Custom
    }
}

struct RepoMeta {
    name: String,
    description: Option<String>,
    topics: Vec<String>,
    html_url: Option<String>,
}

async fn fetch_github_repo_meta(
    owner: &str,
    repo: &str,
    mirror_prefix: &str,
) -> Option<RepoMeta> {
    let client = reqwest::Client::builder()
        .user_agent(managed_tools::TOOLS_USER_AGENT)
        .timeout(Duration::from_secs(15))
        .build()
        .ok()?;

    let raw_url = format!("https://api.github.com/repos/{owner}/{repo}");
    let mut urls = vec![raw_url.clone()];
    let trimmed = mirror_prefix.trim();
    if !trimmed.is_empty() {
        urls.push(managed_tools::apply_mirror_prefix(&raw_url, trimmed));
    }

    for url in urls {
        let Ok(resp) = client
            .get(&url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.json::<Value>().await else {
            continue;
        };
        let name = body
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(repo)
            .to_string();
        let description = body
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let topics = body
            .get("topics")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let html_url = body
            .get("html_url")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        return Some(RepoMeta {
            name,
            description,
            topics,
            html_url,
        });
    }
    None
}

async fn resolve_github_app_spec(
    raw_url: &str,
    _mirror_prefix: &str,
) -> Result<(ManagedAppSpec, Option<ReleaseInfo>, String), String> {
    let (owner, repo) = parse_github_url(raw_url)
        .ok_or_else(|| "无法识别的 GitHub 仓库链接，请输入如 https://github.com/owner/repo".to_string())?;

    let target_homepage = format!("https://github.com/{owner}/{repo}").to_lowercase();
    if let Some(existing) = builtin_catalog().into_iter().find(|b| {
        match &b.source {
            AppDownloadSource::GithubRelease {
                owner: bo,
                repo: br,
                ..
            } => bo.eq_ignore_ascii_case(&owner) && br.eq_ignore_ascii_case(&repo),
            _ => b.homepage_url.to_lowercase().trim_end_matches("/releases") == target_homepage,
        }
    }) {
        return Err(format!("该 GitHub 仓库已在内置列表中：{}", existing.name));
    }

    let requested_tag = github_release::tag_from_url(raw_url)?;
    let (meta_opt, release_res) = tokio::join!(
        fetch_github_repo_meta(&owner, &repo, ""),
        github_release::fetch(&owner, &repo, false, requested_tag.as_deref()),
    );

    let release_opt = match release_res {
        Ok(release) => Some(release),
        Err(err) if meta_opt.is_some() && requested_tag.is_none() && err.starts_with("无正式发布") => None,
        Err(err) => return Err(err),
    };
    let display_name = meta_opt
        .as_ref()
        .map(|m| m.name.clone())
        .unwrap_or_else(|| repo.clone());
    let description = meta_opt
        .as_ref()
        .and_then(|m| m.description.clone())
        .unwrap_or_else(|| format!("来自 GitHub 仓库 {owner}/{repo}"));
    let topics = meta_opt
        .as_ref()
        .map(|m| m.topics.clone())
        .unwrap_or_default();
    let homepage_url = meta_opt
        .and_then(|m| m.html_url)
        .unwrap_or_else(|| format!("https://github.com/{owner}/{repo}"));

    let category = infer_category(&topics, &description);

    let id = github_release::import_id(&owner, &repo, &all_specs(&managed_tools::read_tools_config()))?;
    let matched_asset = release_opt
        .as_ref()
        .and_then(|r| select_windows_asset(&r.assets, &[]));

    let (asset_patterns, _inferred_kind, executable_name, notes) = match (&release_opt, &matched_asset) {
        (Some(rel), Some((asset_name, _))) => {
            let pattern = derive_asset_pattern(asset_name);
            let dummy = ManagedAppSpec {
                id: id.clone(),
                name: display_name.clone(),
                category: category.clone(),
                description: description.clone(),
                homepage_url: homepage_url.clone(),
                builtin: false,
                integration_kind: AppIntegrationKind::None,
                source: AppDownloadSource::GithubRelease {
                    owner: owner.clone(),
                    repo: repo.clone(),
                    asset_patterns: vec![pattern.clone()],
                    include_prerelease: false,
            release_tag: None,
                },
                install_kind: AppInstallKind::Auto,
                executable_name: None,
                system_paths: Vec::new(),
                launch_args: Vec::new(),
                notes: None,
            };
            let kind = resolve_effective_install_kind(&dummy, asset_name);
            let exe_hint = if matches!(kind, AppInstallKind::PortableZip | AppInstallKind::PortableExe) {
                Some(format!("{repo}.exe"))
            } else {
                None
            };
            let note = format!(
                "自动识别自 GitHub · 最新版本 {} · 匹配安装包 {}",
                rel.tag_name, asset_name
            );
            (vec![pattern], kind, exe_hint, note)
        }
        (Some(rel), None) => (
            Vec::new(),
            AppInstallKind::Auto,
            Some(format!("{repo}.exe")),
            format!(
                "自动识别自 GitHub · 最新版本 {} · 暂未匹配到 Windows 安装包",
                rel.tag_name
            ),
        ),
        (None, _) => (
            Vec::new(),
            AppInstallKind::Auto,
            Some(format!("{repo}.exe")),
            "自动识别自 GitHub · 暂未检测到 Release，后续可在发布后自动匹配".to_string(),
        ),
    };

    let spec = ManagedAppSpec {
        id,
        name: display_name.clone(),
        category,
        description,
        homepage_url,
        builtin: false,
        integration_kind: AppIntegrationKind::None,
        source: AppDownloadSource::GithubRelease {
            owner,
            repo,
            asset_patterns,
            include_prerelease: false,
            release_tag: requested_tag,
        },
        install_kind: AppInstallKind::Auto,
        executable_name,
        system_paths: Vec::new(),
        launch_args: Vec::new(),
        notes: Some(notes.clone()),
    };

    let summary = format!("已自动识别 {display_name}（{notes}）");
    Ok((spec, release_opt, summary))
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim()
        .trim_start_matches(['v', 'V'])
        .trim()
        .to_string()
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    let cur = normalize_version(current);
    let lat = normalize_version(latest);
    if cur.is_empty() || lat.is_empty() || cur.eq_ignore_ascii_case(&lat) {
        return false;
    }
    let parse_nums = |s: &str| -> Vec<u64> {
        s.split(['.', '-', '_', '+'])
            .map_while(|part| {
                let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
                if digits.is_empty() {
                    None
                } else {
                    digits.parse::<u64>().ok()
                }
            })
            .collect()
    };
    let a = parse_nums(&cur);
    let b = parse_nums(&lat);
    if !a.is_empty() && !b.is_empty() {
        let len = a.len().max(b.len());
        for i in 0..len {
            let av = *a.get(i).unwrap_or(&0);
            let bv = *b.get(i).unwrap_or(&0);
            if bv != av {
                return bv > av;
            }
        }
        return false;
    }
    cur != lat
}

/// Simple case-insensitive `*` wildcard matcher.
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p = pattern.to_lowercase();
    let t = text.to_lowercase();
    let parts: Vec<&str> = p.split('*').collect();
    if parts.len() == 1 {
        return t == p;
    }
    let mut pos = 0usize;
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if idx == 0 {
            if !t.starts_with(part) {
                return false;
            }
            pos = part.len();
        } else if idx == parts.len() - 1 && !p.ends_with('*') {
            return t[pos..].ends_with(part);
        } else if let Some(found) = t[pos..].find(part) {
            pos += found + part.len();
        } else {
            return false;
        }
    }
    true
}

/// Select the best Windows asset `(name, download_url)` from GitHub Release assets.
pub fn select_windows_asset(
    assets: &[(String, String)],
    patterns: &[String],
) -> Option<(String, String)> {
    assets.iter().filter_map(|a| github_release::score(&a.0, patterns, std::env::consts::ARCH).map(|v| (v, a)))
        .max_by(|(a,x),(b,y)| a.cmp(b).then_with(|| y.0.cmp(&x.0))).map(|(_, a)| a.clone())
}

fn emit_progress(events: &EventBus, app_id: &str, message: impl Into<String>) {
    events.emit(
        events::APPS_PROGRESS,
        &json!({ "appId": app_id, "message": message.into() }),
    );
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn run_interactive_installer(path: &Path, is_msi: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut cmd = if is_msi {
            let mut c = Command::new("msiexec.exe");
            c.arg("/i").arg(path);
            c
        } else {
            Command::new(path)
        };
        cmd.spawn()
            .map_err(|e| format!("启动安装器失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (path, is_msi);
        Err("当前平台不支持自动运行 Windows 安装器".into())
    }
}

fn resolve_effective_install_kind(spec: &ManagedAppSpec, file_name: &str) -> AppInstallKind {
    if spec.install_kind != AppInstallKind::Auto {
        return spec.install_kind;
    }
    let lower = file_name.to_lowercase();
    if lower.ends_with(".zip") {
        AppInstallKind::PortableZip
    } else if lower.ends_with(".msi") {
        AppInstallKind::InstallerMsi
    } else if lower.ends_with(".exe") {
        if lower.contains("setup") || lower.contains("install") || lower.contains("installer") {
            AppInstallKind::InstallerExe
        } else {
            AppInstallKind::PortableExe
        }
    } else {
        AppInstallKind::Manual
    }
}

async fn install_app(
    events: &EventBus,
    spec: &ManagedAppSpec,
    mirror_override: Option<String>,
) -> Result<String, String> {
    let mirror = mirror_override
        .unwrap_or_else(managed_tools::read_shared_mirror_prefix)
        .trim()
        .to_string();

    if let AppDownloadSource::ManualPage { download_page_url } = &spec.source {
        transfer::open_https_url(download_page_url)?;
        return Ok(format!("已在浏览器打开 {} 的官方下载页", spec.name));
    }

    let (asset_name, raw_download_url, release_version) = match &spec.source {
        AppDownloadSource::DirectUrl {
            download_url,
            file_name,
        } => {
            let name = file_name.clone().unwrap_or_else(|| {
                download_url
                    .rsplit('/')
                    .next()
                    .unwrap_or("installer.exe")
                    .to_string()
            });
            (name, download_url.clone(), None)
        }
        AppDownloadSource::GithubRelease { .. } => return Err("请先选择并下载 GitHub 发布包，再执行安装".into()),
        AppDownloadSource::ManualPage { .. } => unreachable!(),
    };

    let download_url = managed_tools::apply_mirror_prefix(&raw_download_url, &mirror);
    let kind = resolve_effective_install_kind(spec, &asset_name);

    // Built-in zpaqfranz keeps its canonical location in %LOCALAPPDATA%\FileLane\tools\zpaqfranz.exe
    if spec.integration_kind == AppIntegrationKind::Zpaq {
        let dir = managed_tools::managed_tools_dir()?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let staging = dir.join(format!("zpaqfranz-{}.download.tmp", std::process::id()));
        let target = dir.join("zpaqfranz.exe");
        managed_tools::download_file_with_progress(&download_url, &staging, &asset_name, |msg| {
            emit_progress(events, &spec.id, msg);
        })
        .await
        .map_err(|e| {
            let _ = fs::remove_file(&staging);
            e.to_string()
        })?;
        if !managed_tools::is_valid_pe_executable(&staging, MIN_PE_BYTES) {
            let _ = fs::remove_file(&staging);
            return Err("下载的文件不是有效的 Windows 可执行程序（PE 头校验失败）".into());
        }
        managed_tools::replace_file_atomic(&staging, &target).map_err(|e| e.to_string())?;
        managed_tools::update_tools_config(|map| {
            map.remove(CONFIG_KEY_CUSTOM_ZPAQ);
        })
        .map_err(|e| e.to_string())?;
        update_override(&spec.id, |ov| {
            ov.installed_asset = Some(asset_name);
            ov.installed_at = Some(now_unix_secs());
            if let Some(v) = release_version {
                ov.installed_version = Some(v);
            }
        })?;
        emit_progress(events, &spec.id, "zpaqfranz 安装完成");
        return Ok("zpaqfranz 安装完成".into());
    }

    // Built-in TraceDraw keeps its canonical location in %LOCALAPPDATA%\FileLane\tools\tracedraw\tracedraw.exe
    if spec.integration_kind == AppIntegrationKind::TraceDraw {
        let tools_dir = managed_tools::managed_tools_dir()?;
        fs::create_dir_all(&tools_dir).map_err(|e| e.to_string())?;
        let zip_staging = tools_dir.join(format!("tracedraw-{}.zip.tmp", std::process::id()));
        let extract_staging = tools_dir.join(format!("tracedraw-extract-{}.tmp", std::process::id()));
        managed_tools::download_file_with_progress(
            &download_url,
            &zip_staging,
            &asset_name,
            |msg| emit_progress(events, &spec.id, msg),
        )
        .await
        .map_err(|e| {
            let _ = fs::remove_file(&zip_staging);
            e.to_string()
        })?;
        if !managed_tools::is_valid_zip_file(&zip_staging, MIN_ZIP_BYTES) {
            let _ = fs::remove_file(&zip_staging);
            return Err("下载的文件不是有效的 ZIP 压缩包".into());
        }
        emit_progress(events, &spec.id, "正在解压 TraceDraw 便携包…");
        let _ = fs::remove_dir_all(&extract_staging);
        let zc = zip_staging.clone();
        let ec = extract_staging.clone();
        let res = tokio::task::spawn_blocking(move || managed_tools::extract_zip_to_dir(&zc, &ec))
            .await
            .map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&zip_staging);
        if let Err(err) = res {
            let _ = fs::remove_dir_all(&extract_staging);
            return Err(err);
        }
        let exe = find_best_exe_in_dir(&extract_staging, Some("tracedraw.exe"), 0).ok_or_else(
            || {
                let _ = fs::remove_dir_all(&extract_staging);
                "压缩包内未找到有效的 tracedraw.exe".to_string()
            },
        )?;
        let target_dir = managed_dir_for(spec)?;
        fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        managed_tools::replace_file_atomic(&exe, &target_dir.join("tracedraw.exe"))
            .map_err(|e| e.to_string())?;
        let _ = fs::remove_dir_all(&extract_staging);
        managed_tools::update_tools_config(|map| {
            map.remove(CONFIG_KEY_CUSTOM_TRACEDRAW);
        })
        .map_err(|e| e.to_string())?;
        update_override(&spec.id, |ov| {
            ov.installed_asset = Some(asset_name);
            ov.installed_at = Some(now_unix_secs());
            if let Some(v) = release_version {
                ov.installed_version = Some(v);
            }
        })?;
        emit_progress(events, &spec.id, "TraceDraw 安装完成");
        return Ok("TraceDraw 安装完成".into());
    }

    // General apps & WinFsp
    let storage_root = managed_tools::read_apps_storage_dir()?;
    let target_dir = managed_dir_for(spec)?;
    let installers_dir = storage_root.join("_installers").join(&spec.id);

    match kind {
        AppInstallKind::PortableZip => {
            fs::create_dir_all(&storage_root).map_err(|e| e.to_string())?;
            let zip_staging =
                storage_root.join(format!("{}-{}.zip.tmp", spec.id, std::process::id()));
            managed_tools::download_file_with_progress(
                &download_url,
                &zip_staging,
                &asset_name,
                |msg| emit_progress(events, &spec.id, msg),
            )
            .await
            .map_err(|e| {
                let _ = fs::remove_file(&zip_staging);
                e.to_string()
            })?;
            if !managed_tools::is_valid_zip_file(&zip_staging, MIN_ZIP_BYTES) {
                let _ = fs::remove_file(&zip_staging);
                return Err("下载的文件不是有效的 ZIP 压缩包".into());
            }
            emit_progress(events, &spec.id, format!("正在解压 {}…", spec.name));
            let td = target_dir.clone();
            let zc = zip_staging.clone();
            let res = tokio::task::spawn_blocking(move || {
                let _ = fs::remove_dir_all(&td);
                managed_tools::extract_zip_to_dir(&zc, &td)
            })
            .await
            .map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&zip_staging);
            res?;
            update_override(&spec.id, |ov| {
                ov.custom_path = None;
                ov.installed_asset = Some(asset_name);
                ov.installed_at = Some(now_unix_secs());
                if let Some(v) = release_version {
                    ov.installed_version = Some(v);
                }
            })?;
            emit_progress(events, &spec.id, format!("{} 安装完成", spec.name));
            Ok(format!("{} 已解压安装至 {}", spec.name, target_dir.display()))
        }
        AppInstallKind::PortableExe => {
            fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
            let exe_name = spec
                .executable_name
                .clone()
                .unwrap_or_else(|| asset_name.clone());
            let staging = target_dir.join(format!("{}-{}.download.tmp", spec.id, std::process::id()));
            let target = target_dir.join(&exe_name);
            managed_tools::download_file_with_progress(
                &download_url,
                &staging,
                &asset_name,
                |msg| emit_progress(events, &spec.id, msg),
            )
            .await
            .map_err(|e| {
                let _ = fs::remove_file(&staging);
                e.to_string()
            })?;
            if !managed_tools::is_valid_pe_executable(&staging, MIN_PE_BYTES) {
                let _ = fs::remove_file(&staging);
                return Err("下载的文件不是有效的 Windows 可执行程序（PE 头校验失败）".into());
            }
            managed_tools::replace_file_atomic(&staging, &target).map_err(|e| e.to_string())?;
            update_override(&spec.id, |ov| {
                ov.custom_path = None;
                ov.installed_asset = Some(asset_name);
                ov.installed_at = Some(now_unix_secs());
                if let Some(v) = release_version {
                    ov.installed_version = Some(v);
                }
            })?;
            emit_progress(events, &spec.id, format!("{} 安装完成", spec.name));
            Ok(format!("{} 已下载至 {}", spec.name, target.display()))
        }
        AppInstallKind::InstallerMsi | AppInstallKind::InstallerExe => {
            fs::create_dir_all(&installers_dir).map_err(|e| e.to_string())?;
            let dest = installers_dir.join(&asset_name);
            managed_tools::download_file_with_progress(
                &download_url,
                &dest,
                &asset_name,
                |msg| emit_progress(events, &spec.id, msg),
            )
            .await
            .map_err(|e| {
                let _ = fs::remove_file(&dest);
                e.to_string()
            })?;
            let is_msi = kind == AppInstallKind::InstallerMsi;
            if is_msi && !managed_tools::is_valid_msi_file(&dest, MIN_MSI_BYTES) {
                let _ = fs::remove_file(&dest);
                return Err("下载的文件不是有效的 MSI 安装包（OLE 头校验失败）".into());
            }
            if !is_msi && !managed_tools::is_valid_pe_executable(&dest, MIN_PE_BYTES) {
                let _ = fs::remove_file(&dest);
                return Err("下载的文件不是有效的 EXE 安装程序（PE 头校验失败）".into());
            }
            emit_progress(events, &spec.id, format!("正在启动 {} 安装向导…", spec.name));
            run_interactive_installer(&dest, is_msi)?;
            update_override(&spec.id, |ov| {
                ov.installed_asset = Some(asset_name);
                ov.installed_at = Some(now_unix_secs());
                if let Some(v) = release_version {
                    ov.installed_version = Some(v);
                }
            })?;
            Ok(format!("已下载并启动 {} 安装向导，完成后请点击刷新", spec.name))
        }
        AppInstallKind::Manual | AppInstallKind::Auto => {
            transfer::open_https_url(&spec.homepage_url)?;
            Ok(format!("已在浏览器打开 {} 的官方仓库", spec.name))
        }
    }
}

pub async fn handle_apps_manage(
    events: &EventBus,
    req: ManagedAppsRequest,
) -> Result<Value, String> {
    let empty_releases = HashMap::new();
    let to_value = |snap: ManagedAppsSnapshot| -> Result<Value, String> {
        serde_json::to_value(snap).map_err(|e| e.to_string())
    };

    match req.action.as_str() {
        "status" => tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, None))
            .await
            .map_err(|e| e.to_string())
            .and_then(to_value),

        "saveSettings" => {
            if let Some(mirror) = req.mirror_prefix {
                managed_tools::write_shared_mirror_prefix(&mirror).map_err(|e| e.to_string())?;
            }
            if let Some(storage) = req.storage_dir {
                let trimmed = storage.trim();
                managed_tools::write_apps_storage_dir(if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                })
                .map_err(|e| e.to_string())?;
            }
            let snap = tokio::task::spawn_blocking(move || {
                build_snapshot(&empty_releases, Some("已保存存放与镜像设置".into()))
            })
            .await
            .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "pickStorageDir" => {
            let chosen = tokio::task::spawn_blocking(|| {
                rfd::FileDialog::new()
                    .set_title("选择外部应用与工具存放目录")
                    .pick_folder()
            })
            .await
            .map_err(|e| e.to_string())?;
            let Some(dir) = chosen else {
                let mut snap =
                    tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, None))
                        .await
                        .map_err(|e| e.to_string())?;
                snap.cancelled = Some(true);
                return to_value(snap);
            };
            managed_tools::write_apps_storage_dir(Some(&dir.to_string_lossy()))
                .map_err(|e| e.to_string())?;
            let msg = format!("已将存放目录设为 {}", dir.display());
            let mut snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            snap.cancelled = Some(false);
            to_value(snap)
        }

        "openStorageDir" => {
            let dir = managed_tools::read_apps_storage_dir()?;
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let _ = transfer::reveal_path(&dir);
            let snap = tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, None))
                .await
                .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "checkUpdate" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            let mut map = HashMap::new();
            let message = match &spec.source {
                AppDownloadSource::GithubRelease {
                    owner,
                    repo,
                    include_prerelease,
                    release_tag,
                    ..
                } => {
                    let res =
                        github_release::fetch(owner, repo, *include_prerelease, release_tag.as_deref()).await;
                    let msg = match &res {
                        Ok(info) => format!("{} 最新版本：{}", spec.name, info.tag_name),
                        Err(e) => format!("{} 检查更新失败：{e}", spec.name),
                    };
                    map.insert(spec.id.clone(), res);
                    Some(msg)
                }
                _ => Some(format!("{} 非 GitHub Release 来源，暂不支持自动检查更新", spec.name)),
            };
            let snap = tokio::task::spawn_blocking(move || build_snapshot(&map, message))
                .await
                .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "checkAllUpdates" => {
            let config = managed_tools::read_tools_config();
            let specs = all_specs(&config);
            let mut handles = Vec::new();
            for spec in specs {
                if let AppDownloadSource::GithubRelease {
                    owner,
                    repo,
                    include_prerelease,
                    release_tag,
                    ..
                } = spec.source
                {
                    let id = spec.id.clone();
                    handles.push(tokio::spawn(async move {
                        let res = github_release::fetch(&owner, &repo, include_prerelease, release_tag.as_deref()).await;
                        (id, res)
                    }));
                }
            }
            let mut results = HashMap::new();
            let mut ok_count = 0usize;
            for h in handles {
                if let Ok((id, res)) = h.await {
                    if res.is_ok() {
                        ok_count += 1;
                    }
                    results.insert(id, res);
                }
            }
            let msg = format!("已完成更新检查（成功获取 {ok_count} 个仓库信息）");
            let snap = tokio::task::spawn_blocking(move || build_snapshot(&results, Some(msg)))
                .await
                .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "listReleaseAssets" | "downloadReleaseAsset" | "installDownloaded" | "revealDownload" => github_package::handle(events, req).await,

        "install" => {
            let _guard = APP_OP_LOCK
                .try_lock()
                .map_err(|_| "已有应用安装任务正在进行中，请稍候".to_string())?;
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            let msg = install_app(events, &spec, req.mirror_prefix).await?;
            let snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "setCloseOnExit" => {
            let app_id = req.app_id.ok_or("缺少 appId")?;
            let enabled = req.close_on_exit.ok_or("缺少 closeOnExit 设置")?;
            let config_path = managed_tools::tools_config_path()?;
            lifecycle::set_close_on_exit_at(&config_path, &app_id, enabled)?;
            let message = if enabled {
                "已保存：下一次可验证协作启动将纳入正常联动退出；已独立启动的窗口不追溯"
            } else {
                "已保存：FileLane 退出时保持应用独立运行"
            };
            let snap = tokio::task::spawn_blocking(move || {
                build_snapshot(&empty_releases, Some(message.into()))
            }).await.map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "launch" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let overrides = read_overrides_from(&config);
            let spec = find_spec(&config, &app_id)?;
            let status = detect_app_status(&installed::read(), &spec, &config, &overrides, None, None);
            if !status.launchable {
                return Err(format!("{} 当前不可直接启动", spec.name));
            }
            let exe = status
                .path
                .map(PathBuf::from)
                .ok_or_else(|| format!("未检测到 {} 的可执行文件", spec.name))?;
            let args = overrides
                .get(&app_id)
                .and_then(|o| o.launch_args.clone())
                .unwrap_or_else(|| spec.launch_args.clone());
            // Ordinary and default collaborative apps must start outside the
            // FileLane / Tauri dev process tree. Only explicit collaborative
            // opt-in may retain a handle from a verified independent launch.
            let link_exit = lifecycle::configured_policy(&config, &spec);
            let msg = tokio::task::spawn_blocking(move || {
                #[cfg(windows)]
                if link_exit && lifecycle::managed_entry_allowed(&spec, &exe) {
                    let (process, pid) = collaborative_launch::launch_owned(&exe, &args)
                        .map_err(|e| format!("无法安全启动协作工具 {}：{e}。可关闭联动设置后独立启动", spec.name))?;
                    if lifecycle::record_verified_launch(&spec, &exe, process, pid) {
                        return Ok(format!("已独立启动 {}（本次支持正常联动退出）",spec.name));
                    }
                    return Ok(format!("已独立启动 {}，本次未能登记联动退出",spec.name));
                }
                independent_launch::launch(&exe, &args)
                    .map_err(|e| format!("启动 {} 失败：{e}",spec.name))?;
                if link_exit {
                    Ok::<_,String>(format!("已独立启动 {}（本次不是可管理的协作桌面入口，不纳入联动退出）",spec.name))
                } else {
                    Ok::<_,String>(format!("已独立启动 {}",spec.name))
                }
            }).await.map_err(|e|e.to_string())??;
            let snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "pickCustomPath" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            let title = format!("选择 {} 可执行程序", spec.name);
            let chosen = tokio::task::spawn_blocking(move || {
                rfd::FileDialog::new()
                    .set_title(title)
                    .add_filter("可执行程序", &["exe"])
                    .pick_file()
            })
            .await
            .map_err(|e| e.to_string())?;
            let Some(path) = chosen else {
                let mut snap =
                    tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, None))
                        .await
                        .map_err(|e| e.to_string())?;
                snap.cancelled = Some(true);
                return to_value(snap);
            };
            if !is_valid_binary(&path) {
                return Err("所选文件不是有效的 Windows 可执行程序（PE 头校验失败）".into());
            }
            let p_str = path.to_string_lossy().to_string();
            match spec.integration_kind {
                AppIntegrationKind::Zpaq => {
                    managed_tools::update_tools_config(|map| {
                        map.insert(CONFIG_KEY_CUSTOM_ZPAQ.into(), Value::String(p_str));
                    })
                    .map_err(|e| e.to_string())?;
                }
                AppIntegrationKind::TraceDraw => {
                    managed_tools::update_tools_config(|map| {
                        map.insert(CONFIG_KEY_CUSTOM_TRACEDRAW.into(), Value::String(p_str));
                    })
                    .map_err(|e| e.to_string())?;
                }
                AppIntegrationKind::LmStudio => {
                    let p_clone = p_str.clone();
                    managed_tools::update_tools_config(|map| {
                        map.insert(CONFIG_KEY_CUSTOM_LMSTUDIO.into(), Value::String(p_clone));
                    })
                    .map_err(|e| e.to_string())?;
                    update_override(&spec.id, |ov| ov.custom_path = Some(p_str))?;
                }
                _ => {
                    update_override(&spec.id, |ov| ov.custom_path = Some(p_str))?;
                }
            }
            let msg = format!("已关联本地 {}", spec.name);
            let mut snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            snap.cancelled = Some(false);
            to_value(snap)
        }

        "setCustomPath" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            let raw = req.custom_path.unwrap_or_default();
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !is_valid_binary(Path::new(trimmed)) {
                return Err("所选文件不是有效的可执行程序".into());
            }
            let val = (!trimmed.is_empty()).then(|| trimmed.to_string());
            match spec.integration_kind {
                AppIntegrationKind::Zpaq => {
                    managed_tools::update_tools_config(|map| match val {
                        Some(v) => {
                            map.insert(CONFIG_KEY_CUSTOM_ZPAQ.into(), Value::String(v));
                        }
                        None => {
                            map.remove(CONFIG_KEY_CUSTOM_ZPAQ);
                        }
                    })
                    .map_err(|e| e.to_string())?;
                }
                AppIntegrationKind::TraceDraw => {
                    managed_tools::update_tools_config(|map| match val {
                        Some(v) => {
                            map.insert(CONFIG_KEY_CUSTOM_TRACEDRAW.into(), Value::String(v));
                        }
                        None => {
                            map.remove(CONFIG_KEY_CUSTOM_TRACEDRAW);
                        }
                    })
                    .map_err(|e| e.to_string())?;
                }
                AppIntegrationKind::LmStudio => {
                    let val_clone = val.clone();
                    managed_tools::update_tools_config(|map| match val_clone {
                        Some(v) => {
                            map.insert(CONFIG_KEY_CUSTOM_LMSTUDIO.into(), Value::String(v));
                        }
                        None => {
                            map.remove(CONFIG_KEY_CUSTOM_LMSTUDIO);
                        }
                    })
                    .map_err(|e| e.to_string())?;
                    update_override(&spec.id, |ov| ov.custom_path = val)?;
                }
                _ => {
                    update_override(&spec.id, |ov| ov.custom_path = val)?;
                }
            }
            let msg = format!("已更新 {} 路径设置", spec.name);
            let snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "clearCustomPath" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            match spec.integration_kind {
                AppIntegrationKind::Zpaq => {
                    managed_tools::update_tools_config(|map| {
                        map.remove(CONFIG_KEY_CUSTOM_ZPAQ);
                    })
                    .map_err(|e| e.to_string())?;
                }
                AppIntegrationKind::TraceDraw => {
                    managed_tools::update_tools_config(|map| {
                        map.remove(CONFIG_KEY_CUSTOM_TRACEDRAW);
                    })
                    .map_err(|e| e.to_string())?;
                }
                AppIntegrationKind::LmStudio => {
                    managed_tools::update_tools_config(|map| {
                        map.remove(CONFIG_KEY_CUSTOM_LMSTUDIO);
                    })
                    .map_err(|e| e.to_string())?;
                    update_override(&spec.id, |ov| ov.custom_path = None)?;
                }
                _ => {
                    update_override(&spec.id, |ov| ov.custom_path = None)?;
                }
            }
            let msg = format!("已清除 {} 的自定义路径", spec.name);
            let snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "clearAppData" => {
            let id = req.app_id.ok_or("缺少 appId")?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &id)?;
            let overrides = read_overrides_from(&config);
            let package = overrides.get(&id).and_then(|o| o.downloaded.as_ref()).ok_or("没有可清理的下载包")?;
            github_package::clear_package(&spec, package)?;
            update_override(&id, |o| o.downloaded = None)?;
            to_value(build_snapshot(&empty_releases, Some(format!("已清理 {} 的安装包和下载记录", spec.name))))
        }
        "uninstall" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            let ov = read_overrides_from(&config);
            if let Some(ov) = ov.get(&app_id).filter(|o| o.portable_entry.is_some()) {
                github_package::remove_owned_portable(&spec, ov)?;
            } else {
            if spec.integration_kind==AppIntegrationKind::None && ov.get(&app_id).and_then(|o|o.installed_asset.as_ref()).is_none() {
                return Err("没有此旧版目录的托管安装记录，未删除任何文件；请从打开目录查看".into())
            }
            match spec.integration_kind {
                AppIntegrationKind::Zpaq => {
                    let exe = managed_tools::managed_tools_dir()?.join("zpaqfranz.exe");
                    if exe.exists() {
                        fs::remove_file(&exe).map_err(|e| e.to_string())?;
                    }
                }
                AppIntegrationKind::TraceDraw => {
                    let dir = managed_dir_for(&spec)?;
                    if dir.exists() {
                        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
                    }
                }
                AppIntegrationKind::WinFsp => {
                    return Err("WinFsp 为系统驱动，请在 Windows「已安装的应用」中卸载".into());
                }
                AppIntegrationKind::LmStudio | AppIntegrationKind::None => {
                    let dir = managed_dir_for(&spec)?;
                    if dir.exists() {
                        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
                    }
                }
            }
            }
            update_override(&spec.id, |ov| {
                ov.portable_entry = None;
                ov.installed_version = None;
                ov.installed_asset = None;
                ov.installed_at = None;
            })?;
            let msg = format!("已移除 {} 的托管副本", spec.name);
            let snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "reveal" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let overrides = read_overrides_from(&config);
            let spec = find_spec(&config, &app_id)?;
            let status = detect_app_status(&installed::read(), &spec, &config, &overrides, None, None);
            let target = status
                .path
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(&status.managed_dir));
            if let Some(parent) = if target.is_file() {
                target.parent()
            } else {
                Some(target.as_path())
            } {
                let _ = fs::create_dir_all(parent);
            }
            let _ = transfer::reveal_path(&target);
            let snap = tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, None))
                .await
                .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "openInstalledApps" => {
            let spec = find_spec(&managed_tools::read_tools_config(),req.app_id.as_deref().ok_or("缺少 appId")?)?;
            github_package::open_installed_apps()?;
            to_value(build_snapshot(&empty_releases,Some(format!("已打开 Windows 已安装的应用，请在系统中管理 {}",spec.name))))
        }

        "openHomepage" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let config = managed_tools::read_tools_config();
            let spec = find_spec(&config, &app_id)?;
            transfer::open_https_url(&spec.homepage_url)?;
            let url = spec.homepage_url.clone();
            let mut snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, None))
                    .await
                    .map_err(|e| e.to_string())?;
            snap.opened_url = Some(url);
            to_value(snap)
        }

        "upsertCustomApp" => {
            let spec = req.app.ok_or_else(|| "缺少自定义应用信息".to_string())?;
            let cfg_path = managed_tools::tools_config_path()?;
            let name = spec.name.clone();
            upsert_custom_app_at(&cfg_path, spec)?;
            let msg = format!("已保存自定义软件：{name}");
            let snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        "resolveGithubUrl" => {
            let url = req
                .github_url
                .ok_or_else(|| "请输入 GitHub 仓库链接".to_string())?;
            let mirror = req
                .mirror_prefix
                .unwrap_or_else(managed_tools::read_shared_mirror_prefix);
            let (spec, _rel, msg) = resolve_github_app_spec(&url, &mirror).await?;
            let mut snap =
                tokio::task::spawn_blocking(move || build_snapshot(&empty_releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            snap.resolved_app = Some(spec);
            to_value(snap)
        }

        "addFromGithubUrl" => {
            let url = req
                .github_url
                .ok_or_else(|| "请输入 GitHub 仓库链接".to_string())?;
            let mirror = req
                .mirror_prefix
                .unwrap_or_else(managed_tools::read_shared_mirror_prefix);
            let (spec, rel_opt, msg) = resolve_github_app_spec(&url, &mirror).await?;
            let cfg_path = managed_tools::tools_config_path()?;
            upsert_custom_app_at(&cfg_path, spec.clone())?;
            let mut releases = HashMap::new();
            if let Some(rel) = rel_opt {
                releases.insert(spec.id.clone(), Ok(rel));
            }
            let mut snap =
                tokio::task::spawn_blocking(move || build_snapshot(&releases, Some(msg)))
                    .await
                    .map_err(|e| e.to_string())?;
            snap.resolved_app = Some(spec);
            to_value(snap)
        }

        "removeCustomApp" => {
            let app_id = req.app_id.ok_or_else(|| "缺少 appId".to_string())?;
            let cfg_path = managed_tools::tools_config_path()?;
            remove_custom_app_at(&cfg_path, &app_id)?;
            let snap = tokio::task::spawn_blocking(move || {
                build_snapshot(&empty_releases, Some("已移除自定义软件".into()))
            })
            .await
            .map_err(|e| e.to_string())?;
            to_value(snap)
        }

        other => Err(format!("未知应用管理操作：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_contains_all_expected_apps_and_repos() {
        let catalog = builtin_catalog();
        assert_eq!(catalog.len(), 17);
        assert!(catalog.iter().any(|app| app.id == "lmstudio"));
        let expected = [
            ("zpaqfranz", "fcorbelli/zpaqfranz"),
            ("winfsp", "winfsp/winfsp"),
            ("tracedraw", "tracedraw/tracedraw"),
            ("argus", "Ray-lea/Argus"),
            ("light-c", "Chunyu33/light-c"),
            ("tools3000", "yuan278501381/Tools3000"),
            ("winc", "DEEIX-AI/Winc"),
            ("zed", "zed-industries/zed"),
            ("wezterm", "wezterm/wezterm"),
            ("prism", "FortoGraphy/prism-download-manager"),
            ("vestigo", "ipavlin98/vestigo"),
            ("ardia", "ardia-browser/ardia"),
            ("windinput", "huanfeng/WindInput"),
            ("freetype-ime", "OUBIGFA/FreeType"),
            ("artcraft", "storytold/artcraft"),
            ("solidcraft", "tangency-labs/solidcraft"),
        ];
        for (id, repo_fragment) in expected {
            let spec = catalog
                .iter()
                .find(|s| s.id == id)
                .unwrap_or_else(|| panic!("missing catalog entry {id}"));
            assert!(
                spec.homepage_url.contains(repo_fragment),
                "{id} homepage {} missing {repo_fragment}",
                spec.homepage_url
            );
        }
    }

    #[test]
    fn wildcard_and_windows_asset_selection() {
        assert!(wildcard_match("*win*x64*.zip", "Argus-win-x64-portable.zip"));
        assert!(!wildcard_match("*win*x64*.zip", "Argus-linux-x64.tar.gz"));

        let assets = vec![
            ("app-linux-x64.tar.gz".into(), "https://example/linux".into()),
            ("app-macos-arm64.dmg".into(), "https://example/mac".into()),
            ("app-windows-arm64.zip".into(), "https://example/arm".into()),
            ("app-windows-x64.zip".into(), "https://example/win64zip".into()),
            ("app-setup.exe".into(), "https://example/setup".into()),
        ];
        let picked = select_windows_asset(&assets, &["*nonexistent*.msi".into()]);
        assert_eq!(picked.unwrap().0, "app-windows-x64.zip");

        let exact = select_windows_asset(&assets, &["*setup*.exe".into()]);
        assert_eq!(exact.unwrap().0, "app-setup.exe");
    }

    #[test]
    fn compares_versions_for_updates() {
        assert!(is_newer_version("1.2.3", "v1.2.4"));
        assert!(is_newer_version("v0.9.0", "1.0.0"));
        assert!(!is_newer_version("1.2.3", "v1.2.3"));
        assert!(!is_newer_version("2.0.0", "1.9.9"));
        assert!(!is_newer_version("65.11", "65.11"));
        assert!(is_newer_version("65.10", "65.11"));
    }

    #[test]
    fn custom_app_upsert_and_remove_preserve_existing_keys() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("config.json");
        managed_tools::update_tools_config_at(&cfg, |map| {
            map.insert(CONFIG_KEY_CUSTOM_ZPAQ.into(), Value::String("C:/zpaq.exe".into()));
            map.insert(CONFIG_KEY_CUSTOM_TRACEDRAW.into(), Value::String("C:/td.exe".into()));
            map.insert("mirrorPrefix".into(), Value::String("https://ghfast.top/".into()));
        })
        .unwrap();

        let custom = ManagedAppSpec {
            id: "my-tool".into(),
            name: "My Tool".into(),
            category: AppCategory::Custom,
            description: "Custom app".into(),
            homepage_url: "https://example.com".into(),
            builtin: false,
            integration_kind: AppIntegrationKind::None,
            source: AppDownloadSource::ManualPage {
                download_page_url: "https://example.com/download".into(),
            },
            install_kind: AppInstallKind::Manual,
            executable_name: Some("mytool.exe".into()),
            system_paths: Vec::new(),
            launch_args: Vec::new(),
            notes: None,
        };
        upsert_custom_app_at(&cfg, custom).unwrap();

        let loaded = managed_tools::read_tools_config_at(&cfg);
        assert_eq!(loaded.get(CONFIG_KEY_CUSTOM_ZPAQ).and_then(Value::as_str), Some("C:/zpaq.exe"));
        assert_eq!(loaded.get(CONFIG_KEY_CUSTOM_TRACEDRAW).and_then(Value::as_str), Some("C:/td.exe"));
        assert_eq!(loaded.get("mirrorPrefix").and_then(Value::as_str), Some("https://ghfast.top/"));
        assert_eq!(read_custom_apps_from(&loaded).len(), 1);

        remove_custom_app_at(&cfg, "my-tool").unwrap();
        let after = managed_tools::read_tools_config_at(&cfg);
        assert_eq!(read_custom_apps_from(&after).len(), 0);
        assert_eq!(after.get(CONFIG_KEY_CUSTOM_ZPAQ).and_then(Value::as_str), Some("C:/zpaq.exe"));
    }

    #[test]
    fn parses_github_urls_and_shorthand() {
        assert_eq!(
            parse_github_url("https://github.com/Ray-lea/Argus"),
            Some(("Ray-lea".into(), "Argus".into()))
        );
        assert_eq!(
            parse_github_url("https://github.com/zed-industries/zed/releases/tag/v0.180.0?foo=1"),
            Some(("zed-industries".into(), "zed".into()))
        );
        assert_eq!(
            parse_github_url("https://github.com/wezterm/wezterm.git"),
            Some(("wezterm".into(), "wezterm".into()))
        );
        assert_eq!(
            parse_github_url("owner-name/repo_name"),
            Some(("owner-name".into(), "repo_name".into()))
        );
        assert_eq!(parse_github_url("https://example.com/owner/repo"), None);
        assert_eq!(parse_github_url(""), None);
    }

    #[test]
    fn derives_version_agnostic_asset_patterns() {
        assert_eq!(
            derive_asset_pattern("MyApp-v1.2.3-win-x64.zip"),
            "MyApp-*-win-x64.zip"
        );
        assert_eq!(
            derive_asset_pattern("Tool_0.4.0_x64-setup.exe"),
            "Tool_*_x64-setup.exe"
        );
        assert_eq!(derive_asset_pattern("app-win-x64.zip"), "app-win-x64.zip");
    }

    #[test]
    fn infers_categories_from_topics_and_description() {
        assert_eq!(
            infer_category(&["windows".into()], "Fast task manager with 30 days history"),
            AppCategory::System
        );
        assert_eq!(
            infer_category(&["terminal".into()], "GPU accelerated"),
            AppCategory::Dev
        );
        assert_eq!(
            infer_category(&[], "Open source CAD app for 3D design"),
            AppCategory::Productivity
        );
        assert_eq!(infer_category(&[], "Something else"), AppCategory::Custom);
    }

    #[test]
    fn builtin_catalog_includes_lmstudio() {
        let lm = builtin_catalog()
            .into_iter()
            .find(|app| app.id == "lmstudio")
            .expect("lmstudio must be in builtin catalog");
        assert_eq!(lm.integration_kind, AppIntegrationKind::LmStudio);
        assert_eq!(lm.category, AppCategory::Builtin);
    }
}
