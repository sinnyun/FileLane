use crate::shared::domain::PluginsConfigFile;
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::Path;

// A persisted switch is a host-owned edit to one key, never a snapshot of a
// settings page. All writers, including an explicit full restore, use this gate.
// The stable adjacent file also serializes two FileLane processes sharing a config
// directory. Readers see either complete version because publication is atomic.
fn value(path: &Path) -> Result<Value, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Ok(serde_json::json!({"version":1,"frontend":{},"backend":{}}));
        }
        Err(e) => return Err(format!("插件配置读取失败 ({}): {e}", path.display())),
    };
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("插件配置损坏 ({}): {e}", path.display()))?;
    // Reject invalid/future schemas without overwriting them. Preserve unknown
    // additive v1 fields during ordinary edits rather than round-tripping a DTO.
    decode(path, &value)?;
    Ok(value)
}

fn decode(path: &Path, value: &Value) -> Result<PluginsConfigFile, String> {
    let cfg: PluginsConfigFile = serde_json::from_value(value.clone())
        .map_err(|e| format!("插件配置结构无效 ({}): {e}", path.display()))?;
    if cfg.version != 1 {
        return Err(format!(
            "不支持的插件配置版本 {} ({})",
            cfg.version,
            path.display()
        ));
    }
    Ok(cfg)
}

pub(super) fn read(path: &Path) -> Result<PluginsConfigFile, String> {
    decode(path, &value(path)?)
}

fn edit(path: &Path, update: impl FnOnce(&mut Value)) -> Result<(), String> {
    let dir = path.parent().ok_or("插件配置缺少父目录")?;
    let contextual = |e: std::io::Error| format!("插件配置写入失败 ({}): {e}", path.display());
    fs::create_dir_all(dir).map_err(contextual)?;
    let gate = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("plugins-config.lock"))
        .map_err(contextual)?;
    gate.lock().map_err(contextual)?;
    // Keep the lock from the validated read through publication, not just rename.
    let mut current = value(path)?;
    update(&mut current);
    decode(path, &current)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(contextual)?;
    serde_json::to_writer_pretty(&mut temp, &current).map_err(|e| e.to_string())?;
    temp.flush().map_err(contextual)?;
    temp.as_file().sync_all().map_err(contextual)?;
    temp.persist(path).map_err(|e| contextual(e.error))?;
    Ok(())
}

pub(super) fn replace(path: &Path, cfg: &PluginsConfigFile) -> Result<(), String> {
    let cfg = serde_json::to_value(cfg).map_err(|e| e.to_string())?;
    edit(path, |current| *current = cfg)
}

pub(super) fn patch_toggle(
    path: &Path,
    frontend: bool,
    id: &str,
    enabled: bool,
) -> Result<(), String> {
    if id.trim().is_empty() {
        return Err("插件 ID 不能为空".into());
    }
    edit(path, |current| {
        current[if frontend { "frontend" } else { "backend" }][id]["enabled"] =
            Value::Bool(enabled);
    })
}

#[cfg(test)]
#[path = "plugin_config_tests.rs"]
mod tests;
