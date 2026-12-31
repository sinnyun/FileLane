use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use cordis::{Context, FiberHandle};

use crate::core::bridge::{BoxFuture, BridgeRegistry, EventBus, EventSink};
use crate::core::services::{AssetMediaRegistry, HostPaths};
use crate::shared::domain::PluginsConfigFile;

pub const PLUGINS_CONFIG_FILENAME: &str = "plugins-config.json";

/// Factory closure that spawns a backend plugin fiber onto the kernel context.
pub type PluginFactory =
    Arc<dyn Fn(&Context) -> BoxFuture<Result<FiberHandle, String>> + Send + Sync>;

/// Backend `cordis-rs` microkernel owning the root context, core services,
/// plugin factories, and active plugin fibers.
pub struct BackendKernel {
    ctx: Context,
    bridge: Arc<BridgeRegistry>,
    events: Arc<EventBus>,
    paths: Arc<HostPaths>,
    factories: RwLock<HashMap<String, PluginFactory>>,
    active: tokio::sync::Mutex<HashMap<String, FiberHandle>>,
    enabled_ids: RwLock<BTreeSet<String>>,
}

impl BackendKernel {
    /// Initialize a new backend kernel and publish core host services on its
    /// root `cordis-rs` context.
    pub fn new(cache_dir: PathBuf, config_dir: PathBuf) -> Result<Self, String> {
        let ctx = Context::new();
        let bridge = Arc::new(BridgeRegistry::new());
        let events = Arc::new(EventBus::new());
        let paths = Arc::new(HostPaths::new(cache_dir, config_dir));
        let asset_media = Arc::new(AssetMediaRegistry::new());

        let _ = ctx
            .provide(Arc::clone(&bridge))
            .map_err(|err| format!("Failed to provide BridgeRegistry service: {err}"))?;
        let _ = ctx
            .provide(Arc::clone(&events))
            .map_err(|err| format!("Failed to provide EventBus service: {err}"))?;
        let _ = ctx
            .provide(Arc::clone(&paths))
            .map_err(|err| format!("Failed to provide HostPaths service: {err}"))?;
        let _ = ctx
            .provide(Arc::clone(&asset_media))
            .map_err(|err| format!("Failed to provide AssetMediaRegistry service: {err}"))?;

        Ok(Self {
            ctx,
            bridge,
            events,
            paths,
            factories: RwLock::new(HashMap::new()),
            active: tokio::sync::Mutex::new(HashMap::new()),
            enabled_ids: RwLock::new(BTreeSet::new()),
        })
    }

    pub fn ctx(&self) -> &Context {
        &self.ctx
    }

    pub fn bridge(&self) -> &Arc<BridgeRegistry> {
        &self.bridge
    }

    pub fn events(&self) -> &Arc<EventBus> {
        &self.events
    }

    pub fn paths(&self) -> &Arc<HostPaths> {
        &self.paths
    }

    pub fn set_event_sink(&self, sink: Arc<dyn EventSink>) {
        self.events.set_sink(sink);
    }

    /// Register a plugin factory under a stable plugin identifier.
    pub fn register_plugin_factory(&self, id: &str, factory: PluginFactory) {
        if let Ok(mut map) = self.factories.write() {
            map.insert(id.to_string(), factory);
        } else {
            tracing::error!(plugin_id = %id, "plugin factory registry write lock poisoned");
        }
    }

    /// Return all registered plugin IDs in sorted order.
    pub fn registered_plugin_ids(&self) -> Vec<String> {
        let mut ids = self
            .factories
            .read()
            .map(|map| map.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        ids.sort();
        ids
    }

    /// Enable and spawn a registered plugin fiber if it is not already active.
    /// Returns `Ok(true)` if the plugin was newly started, `Ok(false)` if it
    /// was already active.
    pub async fn enable_plugin(&self, id: &str) -> Result<bool, String> {
        let mut active = self.active.lock().await;
        if active.contains_key(id) {
            return Ok(false);
        }

        let factory = {
            let map = self
                .factories
                .read()
                .map_err(|_| "Plugin factory registry read lock poisoned".to_string())?;
            map.get(id).cloned()
        }
        .ok_or_else(|| format!("Backend plugin '{id}' is not registered or not compiled in"))?;

        let handle = factory(&self.ctx).await?;
        active.insert(id.to_string(), handle);
        if let Ok(mut enabled) = self.enabled_ids.write() {
            enabled.insert(id.to_string());
        }
        tracing::info!(plugin_id = %id, "enabled backend plugin");
        Ok(true)
    }

    /// Disable and dispose an active plugin fiber if present.
    /// Returns `Ok(true)` if an active fiber was disposed, `Ok(false)` otherwise.
    pub async fn disable_plugin(&self, id: &str) -> Result<bool, String> {
        let handle = {
            let mut active = self.active.lock().await;
            active.remove(id)
        };

        if let Ok(mut enabled) = self.enabled_ids.write() {
            enabled.remove(id);
        }

        if let Some(handle) = handle {
            handle
                .dispose()
                .await
                .map_err(|err| format!("Failed to dispose backend plugin '{id}': {err}"))?;
            tracing::info!(plugin_id = %id, "disabled backend plugin");
            Ok(true)
        } else {
            Ok(false)
        }
    }

    /// Return the sorted list of currently enabled/active plugin IDs.
    pub fn enabled_plugin_ids(&self) -> Vec<String> {
        self.enabled_ids
            .read()
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn plugins_config_path(&self) -> PathBuf {
        self.paths.config_dir.join(PLUGINS_CONFIG_FILENAME)
    }

    /// Read `plugins-config.json` from the host config directory, falling back
    /// to [`PluginsConfigFile::default`] if missing or invalid.
    pub fn read_plugins_config(&self) -> PluginsConfigFile {
        let path = self.plugins_config_path();
        match std::fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str::<PluginsConfigFile>(&raw).unwrap_or_else(|err| {
                tracing::warn!(path = %path.display(), error = %err, "invalid plugins-config.json, using defaults");
                PluginsConfigFile::default()
            }),
            Err(_) => PluginsConfigFile::default(),
        }
    }

    /// Persist `plugins-config.json` atomically to the host config directory.
    pub fn write_plugins_config(&self, cfg: &PluginsConfigFile) -> Result<(), String> {
        let path = self.plugins_config_path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|err| {
                format!(
                    "Failed to create config directory '{}': {err}",
                    parent.display()
                )
            })?;
        }
        let encoded = serde_json::to_string_pretty(cfg)
            .map_err(|err| format!("Failed to serialize plugins config: {err}"))?;
        let tmp_path = path.with_extension("json.tmp");
        std::fs::write(&tmp_path, encoded).map_err(|err| {
            format!(
                "Failed to write temp plugins config '{}': {err}",
                tmp_path.display()
            )
        })?;
        std::fs::rename(&tmp_path, &path).map_err(|err| {
            format!(
                "Failed to replace plugins config '{}': {err}",
                path.display()
            )
        })?;
        Ok(())
    }

    /// Read `plugins-config.json` and boot every registered backend plugin
    /// unless explicitly marked `enabled: false`.
    pub async fn boot_configured_plugins(&self) -> Result<(), String> {
        let cfg = self.read_plugins_config();
        let registered = self.registered_plugin_ids();

        for id in registered {
            let should_enable = cfg.backend.get(&id).map(|s| s.enabled).unwrap_or(true);
            if should_enable {
                if let Err(err) = self.enable_plugin(&id).await {
                    tracing::error!(plugin_id = %id, error = %err, "failed to boot backend plugin");
                }
            } else {
                tracing::info!(plugin_id = %id, "skipping disabled backend plugin");
            }
        }

        Ok(())
    }

    /// Dispose all active plugin fibers in reverse-friendly order.
    pub async fn shutdown(&self) {
        let drained: Vec<(String, FiberHandle)> = {
            let mut active = self.active.lock().await;
            active.drain().collect()
        };
        if let Ok(mut enabled) = self.enabled_ids.write() {
            enabled.clear();
        }
        for (id, handle) in drained {
            if let Err(err) = handle.dispose().await {
                tracing::warn!(plugin_id = %id, error = %err, "error while disposing plugin on shutdown");
            }
        }
    }
}
