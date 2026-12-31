//! Optional, per-app normal-close requests for explicitly launched desktop apps.
//! Owning a Child process handle is essential: a PID or image name alone cannot
//! distinguish a previous session or the real target of a single-instance launcher.

use super::{AppIntegrationKind, CONFIG_KEY_APP_OVERRIDES, ManagedAppSpec, find_spec};
use crate::core::managed_tools;
use serde_json::{Map, Value, json};
use std::path::Path;

/// Declare lifecycle at the real integration boundary, never infer collaboration
/// from an executable filename, install type, or ordinary custom launcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LifecycleKind {
    Collaborative,
    Independent,
    Internal,
}

pub(super) fn lifecycle_kind(spec: &ManagedAppSpec) -> LifecycleKind {
    match spec.integration_kind {
        AppIntegrationKind::TraceDraw => LifecycleKind::Collaborative,
        AppIntegrationKind::None | AppIntegrationKind::LmStudio => LifecycleKind::Independent,
        AppIntegrationKind::Zpaq | AppIntegrationKind::WinFsp => LifecycleKind::Internal,
    }
}

pub(super) fn supports_policy(spec: &ManagedAppSpec) -> bool {
    cfg!(windows) && lifecycle_kind(spec) == LifecycleKind::Collaborative
}

pub(super) fn configured_policy(config: &Map<String, Value>, spec: &ManagedAppSpec) -> bool {
    supports_policy(spec)
        && config
            .get(CONFIG_KEY_APP_OVERRIDES)
            .and_then(|overrides| overrides.get(&spec.id))
            .and_then(|entry| entry.get("closeOnExit"))
            .and_then(Value::as_bool)
            == Some(true)
}

pub(super) fn set_close_on_exit_at(path: &Path, app_id: &str, enabled: bool) -> Result<(), String> {
    // Keep unrelated app/tool overrides intact by updating only this property.
    managed_tools::try_update_tools_config_at(path, |config| {
        let spec = find_spec(config, app_id)?;
        if !supports_policy(&spec) {
            return Err(
                "仅支持与 FileLane 有协作关系的桌面工具设置联动退出；普通应用保持独立".into(),
            );
        }
        let overrides = config
            .entry(CONFIG_KEY_APP_OVERRIDES)
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or("应用配置格式无效")?;
        let app = overrides
            .entry(app_id)
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or("应用覆盖配置格式无效")?;
        app.insert("closeOnExit".into(), Value::Bool(enabled));
        Ok(())
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(any(windows, test))]
fn desktop_entry(exe: &Path) -> bool {
    // The install/download actions are never recorded. Also decline launch
    // entries that are explicitly installer, updater or maintenance binaries.
    let name = exe
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let extension = exe.extension().and_then(|s| s.to_str()).unwrap_or("");
    extension.eq_ignore_ascii_case("exe")
        && !name.is_empty()
        && !exe
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case("_installers"))
        && !name.starts_with("unins")
        && ![
            "setup",
            "installer",
            "uninstall",
            "updater",
            "msiexec",
            "crashpad",
            "crashreporter",
        ]
        .iter()
        .any(|marker| name.contains(marker))
}

#[cfg(windows)]
mod win;
#[cfg(windows)]
pub(super) fn managed_entry_allowed(spec: &ManagedAppSpec, exe: &Path) -> bool {
    supports_policy(spec) && desktop_entry(exe)
}
#[cfg(windows)]
pub(super) fn record_verified_launch(
    spec: &ManagedAppSpec,
    exe: &Path,
    handle: std::os::windows::io::OwnedHandle,
    pid: u32,
) -> bool {
    managed_entry_allowed(spec, exe) && win::record(spec.id.clone(), handle, pid)
}

/// Called once for a normal host exit. No process waits, termination, restart, or
/// requests to other instances. The tool's own close/save confirmation stays in control.
pub(crate) fn close_managed_launches_on_exit() {
    #[cfg(windows)]
    {
        let config = managed_tools::read_tools_config();
        win::close_on_exit(|id| {
            find_spec(&config, id).is_ok_and(|spec| configured_policy(&config, &spec))
        });
    }
}

#[cfg(test)]
mod tests;
