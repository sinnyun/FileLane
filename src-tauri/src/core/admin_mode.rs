//! FileLane's explicit, per-user preference for admin startup. This never changes UAC
//! policy or grants an account rights. Developer servers never get automatic elevation.
use crate::{core::BackendKernel, shared::protocol::commands};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

const PREF_FILE: &str = "admin-startup.json";
pub(crate) const CHILD_FLAG: &str = "--filelane-admin-start";
#[cfg(windows)]
#[path = "admin_mode_windows.rs"]
mod windows;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Preference {
    enabled: bool,
}
fn read_pref(dir: &Path) -> io::Result<bool> {
    let p = dir.join(PREF_FILE);
    if !crate::core::fs_walk::existing_library_path(&p)? {
        return Ok(false);
    }
    let f = match fs::File::open(p) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    serde_json::from_reader::<_, Preference>(f)
        .map(|p| p.enabled)
        .map_err(io::Error::other)
}
fn store_pref(dir: &Path, enabled: bool) -> io::Result<()> {
    let _ = crate::core::fs_walk::existing_library_path(dir)?;
    fs::create_dir_all(dir)?;
    crate::core::fs_walk::check_library_ancestors(dir)?;
    let _ = crate::core::fs_walk::existing_library_path(&dir.join(PREF_FILE))?;
    let mut f = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut f, &Preference { enabled }).map_err(io::Error::other)?;
    f.flush()?;
    f.as_file().sync_all()?;
    crate::core::fs_walk::check_library_ancestors(dir)?;
    let _ = crate::core::fs_walk::existing_library_path(&dir.join(PREF_FILE))?;
    f.persist(dir.join(PREF_FILE))?;
    Ok(())
}

#[derive(Clone, Debug)]
pub(crate) struct AdminMode {
    // The only elevation preference location is the current Windows user's app-profile
    // config directory. Never read/write this state in the general kernel temp fallback.
    profile: Option<PathBuf>,
    available: bool,
    unavailable_reason: Option<String>,
    startup_error: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    supported: bool,
    enabled: bool,
    current_elevated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    startup_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable_reason: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    enabled: bool,
}
fn auto_launch(
    enabled: bool,
    eligible: bool,
    already_admin: bool,
    embedded: bool,
    plain_start: bool,
) -> bool {
    enabled && eligible && !already_admin && embedded && plain_start
}

#[cfg(windows)]
pub(crate) fn account_sid_for_process(
    process: windows_sys::Win32::Foundation::HANDLE,
) -> std::io::Result<String> {
    windows::sid_for_process(process)
}
#[cfg(windows)]
pub(crate) fn checked_process_elevation() -> std::io::Result<bool> {
    windows::is_elevated()
}

pub(crate) fn is_process_elevated() -> bool {
    #[cfg(windows)]
    {
        windows::is_elevated().unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

impl AdminMode {
    /// None means the verified child is being started (or malformed internal launch arguments
    /// were rejected). Do not initialize a second GUI in that process.
    pub(crate) fn startup(config: &tauri::Config) -> Option<Self> {
        let args: Vec<_> = std::env::args_os().collect();
        let child = args.get(1).is_some_and(|arg| arg == CHILD_FLAG);
        let mut mode = Self {
            profile: None,
            available: false,
            unavailable_reason: Some("当前平台不支持 Windows 管理员启动".into()),
            startup_error: None,
        };
        #[cfg(windows)]
        {
            // Refuse arbitrary appDirectoriesOverride and invalid identifiers at startup.
            // A normally compiled dev or release build with the same identifier shares the preference.
            let static_assets = !cfg!(dev)
                && config
                    .app
                    .windows
                    .iter()
                    .all(|w| matches!(&w.url, tauri::WebviewUrl::App(_)));
            if config.app.app_directories_override.is_some()
                || config.identifier.is_empty()
                || config.identifier.len() > 250
                || !config
                    .identifier
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
                || config.identifier == "."
                || config.identifier == ".."
                || config.identifier.ends_with('.')
            {
                mode.unavailable_reason = Some(
                    "此构建使用自定义数据目录或标识，已禁止自动管理员启动以保持用户数据隔离".into(),
                );
                return if child { None } else { Some(mode) };
            }
            match windows::profile(&config.identifier) {
                Ok(profile) => mode.profile = Some(profile),
                Err(e) => {
                    mode.unavailable_reason =
                        Some(format!("无法确定当前 Windows 用户配置目录：{e}"));
                    return if child { None } else { Some(mode) };
                }
            }
            let eligible = windows::same_account_admin().unwrap_or(false);
            mode.available = eligible;
            mode.unavailable_reason = if !eligible {
                Some("当前 Windows 账户无法使用自身管理员令牌。可保留普通模式，归档等操作按需使用 Windows 独立授权。".into())
            } else if !static_assets {
                Some("当前是本地开发服务器模式，为避免将网页开发服务提升为管理员，仅保存偏好。请关闭应用后使用正式版或项目的静态一键启动脚本。".into())
            } else {
                None
            };
            let enabled = match read_pref(mode.profile.as_ref().unwrap()) {
                Ok(v) => v,
                Err(e) => {
                    mode.startup_error =
                        Some(format!("管理员启动偏好无法读取，按普通模式启动：{e}"));
                    false
                }
            };
            if child {
                if static_assets
                    && enabled
                    && is_process_elevated()
                    && windows::ack_child(&args).is_ok()
                {
                    return Some(mode);
                }
                return None;
            }
            if auto_launch(
                enabled,
                eligible,
                is_process_elevated(),
                static_assets,
                args.len() == 1,
            ) {
                match windows::launch_self() {
                    Ok(()) => return None,
                    Err(e) => mode.startup_error = Some(e),
                }
            } else if enabled
                && static_assets
                && eligible
                && !is_process_elevated()
                && args.len() != 1
            {
                mode.startup_error=Some("本次启动含其他命令行参数，为安全起见未重新提权；请下次从正常入口手动打开 FileLane。".into());
            }
        }
        #[cfg(not(windows))]
        let _ = config;
        if child { None } else { Some(mode) }
    }
    fn status(&self) -> Status {
        let preference = self.profile.as_ref().map(|dir| read_pref(dir));
        let enabled = matches!(&preference, Some(Ok(true)));
        let startup_error = match preference {
            Some(Err(e)) => Some(format!("无法读取管理员启动偏好：{e}")),
            _ => self.startup_error.clone(),
        };
        Status {
            supported: self.available,
            enabled,
            current_elevated: is_process_elevated(),
            startup_error,
            unavailable_reason: self.unavailable_reason.clone(),
        }
    }
    fn set(&mut self, enabled: bool) -> Result<Status, String> {
        if !self.available {
            return Err(self
                .unavailable_reason
                .clone()
                .unwrap_or_else(|| "此账户不支持管理员启动".into()));
        }
        let profile = self.profile.as_ref().ok_or("未找到用户配置目录")?;
        store_pref(profile, enabled).map_err(|e| format!("无法保存管理员启动偏好：{e}"))?;
        self.startup_error = None;
        Ok(self.status())
    }
    pub(crate) fn register(self, kernel: &Arc<BackendKernel>) {
        let state = Arc::new(std::sync::Mutex::new(self));
        let get = Arc::clone(&state);
        let _ = kernel
            .bridge()
            .register_typed(commands::HOST_GET_ADMIN_MODE, move |_: ()| {
                let get = Arc::clone(&get);
                async move {
                    get.lock()
                        .map_err(|_| "管理员启动设置暂不可用".into())
                        .map(|s| s.status())
                }
            });
        let _ =
            kernel
                .bridge()
                .register_typed(commands::HOST_SET_ADMIN_MODE, move |req: Request| {
                    let state = Arc::clone(&state);
                    async move {
                        state
                            .lock()
                            .map_err(|_| "管理员启动设置暂不可用".to_owned())?
                            .set(req.enabled)
                    }
                });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn app_admin_preference_defaults_off_and_persists_per_profile() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        assert!(!read_pref(&a).unwrap());
        store_pref(&a, true).unwrap();
        assert!(read_pref(&a).unwrap());
        assert!(!read_pref(&b).unwrap());
        store_pref(&a, false).unwrap();
        assert!(!read_pref(&a).unwrap());
        fs::write(a.join(PREF_FILE), br#"{"enabled":"yes"}"#).unwrap();
        assert!(read_pref(&a).is_err());
        fs::write(
            a.join(PREF_FILE),
            br#"{"enabled":true,"runas":"something"}"#,
        )
        .unwrap();
        assert!(read_pref(&a).is_err());
    }
    #[test]
    fn app_admin_launch_is_explicit_same_user_embedded_and_once() {
        assert!(auto_launch(true, true, false, true, true));
        assert!(!auto_launch(false, true, false, true, true));
        assert!(!auto_launch(true, false, false, true, true));
        assert!(!auto_launch(true, true, true, true, true));
        assert!(!auto_launch(true, true, false, false, true));
        assert!(!auto_launch(true, true, false, true, false));
    }
    #[tokio::test]
    async fn app_admin_settings_ipc_only_saves_preference_in_synthetic_profile() {
        let tmp = tempfile::tempdir().unwrap();
        let profile = tmp.path().join("admin-pref");
        let kernel = Arc::new(
            BackendKernel::new(tmp.path().join("cache"), tmp.path().join("config")).unwrap(),
        );
        AdminMode {
            profile: Some(profile.clone()),
            available: true,
            unavailable_reason: None,
            startup_error: None,
        }
        .register(&kernel);
        let bridge = kernel.bridge();
        let actual = is_process_elevated();
        let get = bridge
            .invoke(commands::HOST_GET_ADMIN_MODE, serde_json::Value::Null)
            .await
            .unwrap();
        assert_eq!(get["enabled"], false);
        assert_eq!(get["currentElevated"], actual);
        let set = bridge
            .invoke(
                commands::HOST_SET_ADMIN_MODE,
                serde_json::json!({"enabled":true}),
            )
            .await
            .unwrap();
        assert_eq!(set["enabled"], true);
        assert_eq!(set["currentElevated"], actual);
        assert!(read_pref(&profile).unwrap());
        let invalid = bridge
            .invoke(
                commands::HOST_SET_ADMIN_MODE,
                serde_json::json!({"enabled":false,"restart":true}),
            )
            .await;
        assert!(invalid.is_err());
        assert!(read_pref(&profile).unwrap());
        let off = bridge
            .invoke(
                commands::HOST_SET_ADMIN_MODE,
                serde_json::json!({"enabled":false}),
            )
            .await
            .unwrap();
        assert_eq!(off["enabled"], false);
        assert_eq!(off["currentElevated"], actual);
        assert!(!read_pref(&profile).unwrap());
    }
}
