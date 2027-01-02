use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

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
    factories: RwLock<HashMap<String, Arc<PluginSlot>>>,
    enabled_ids: RwLock<BTreeSet<String>>,
    closing: AtomicBool,
    // An invalidation token for the initial preference snapshot, not another
    // store of plugin state. Ordinary startup still reads the config only once.
    backend_config_revision: AtomicU64,
}

struct PluginSlot {
    factory: PluginFactory,
    instance: Arc<tokio::sync::Mutex<Option<PluginInstance>>>,
}

struct PluginInstance {
    handle: FiberHandle,
    // If an IPC caller drops a disable future, Cordis continues disposal. Keep
    // the exact handle so the next transition also joins that disposal barrier.
    stopping: bool,
}

/// Same-ID operation guard. Configuration writes may use it to order their
/// persistence with the lifecycle transition; unrelated plugins never share it.
pub(super) struct PluginTransition<'a> {
    kernel: &'a BackendKernel,
    id: String,
    factory: PluginFactory,
    instance: tokio::sync::OwnedMutexGuard<Option<PluginInstance>>,
}

impl PluginTransition<'_> {
    pub(super) fn is_enabled(&self) -> bool {
        self.instance.as_ref().is_some_and(|instance| !instance.stopping)
    }

    fn publish_enabled(&self, enabled: bool) {
        if let Ok(mut ids) = self.kernel.enabled_ids.write() {
            if enabled {
                ids.insert(self.id.clone());
            } else {
                ids.remove(&self.id);
            }
        }
    }

    async fn finish_stop(&mut self) -> Result<(), String> {
        let Some(instance) = self.instance.as_ref() else {
            return Ok(());
        };
        if !instance.stopping {
            return Ok(());
        }
        // Keep the slot and handle until Cordis completes disposal (or the
        // caller cancels). dispose() is an idempotent completion barrier.
        if let Err(err) = instance.handle.dispose().await {
            // Cordis refuses recursive disposal before admission.
            self.instance.as_mut().expect("stopping instance").stopping = false;
            self.publish_enabled(true);
            return Err(format!("Failed to dispose backend plugin '{}': {err}", self.id));
        }
        *self.instance = None;
        tracing::info!(plugin_id = %self.id, "disabled backend plugin");
        Ok(())
    }

    pub(super) async fn set_enabled(&mut self, enabled: bool) -> Result<bool, String> {
        self.finish_stop().await?;
        if self.is_enabled() == enabled {
            return Ok(false);
        }
        if enabled {
            let handle = (self.factory)(&self.kernel.ctx).await?;
            *self.instance = Some(PluginInstance { handle, stopping: false });
            // Preserve the existing admitted-fiber meaning, including Pending
            // when Cordis is waiting for a required service.
            self.publish_enabled(true);
            tracing::info!(plugin_id = %self.id, "enabled backend plugin");
        } else {
            self.instance.as_mut().expect("active instance").stopping = true;
            self.publish_enabled(false);
            self.finish_stop().await?;
        }
        Ok(true)
    }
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
            enabled_ids: RwLock::new(BTreeSet::new()),
            closing: AtomicBool::new(false),
            backend_config_revision: AtomicU64::new(0),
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
            if map.contains_key(id) {
                tracing::error!(plugin_id = %id, "duplicate plugin factory ignored");
                return;
            }
            if self.closing.load(Ordering::Acquire) {
                tracing::warn!(plugin_id = %id, "plugin factory registration ignored during shutdown");
                return;
            }
            map.insert(id.to_string(), Arc::new(PluginSlot {
                factory,
                instance: Arc::new(tokio::sync::Mutex::new(None)),
            }));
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

    async fn transition(&self, id: &str, allow_shutdown: bool) -> Result<PluginTransition<'_>, String> {
        let slot = self.factories.read()
            .map_err(|_| "Plugin factory registry read lock poisoned".to_string())?
            .get(id).cloned()
            .ok_or_else(|| format!("Backend plugin '{id}' is not registered or not compiled in"))?;
        let instance = slot.instance.clone().lock_owned().await;
        if !allow_shutdown && self.closing.load(Ordering::Acquire) {
            return Err("Backend kernel is shutting down".to_string());
        }
        let mut transition = PluginTransition {
            kernel: self,
            id: id.to_string(),
            factory: slot.factory.clone(),
            instance,
        };
        transition.finish_stop().await?;
        Ok(transition)
    }

    /// Join any unfinished disposal before opening a transition to this ID.
    pub(super) async fn lock_plugin(&self, id: &str) -> Result<PluginTransition<'_>, String> {
        self.transition(id, false).await
    }

    pub async fn enable_plugin(&self, id: &str) -> Result<bool, String> {
        self.lock_plugin(id).await?.set_enabled(true).await
    }

    pub async fn disable_plugin(&self, id: &str) -> Result<bool, String> {
        // Preserve the existing no-op behavior for absent compiled plugins.
        let registered = self.factories.read()
            .map_err(|_| "Plugin factory registry read lock poisoned".to_string())?
            .contains_key(id);
        if !registered { return Ok(false); }
        self.lock_plugin(id).await?.set_enabled(false).await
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

    /// Only a missing file means first run. Preserve unreadable/malformed files.
    pub fn read_plugins_config(&self) -> Result<PluginsConfigFile, String> {
        super::plugin_config::read(&self.plugins_config_path())
    }

    /// Explicit full replace (compatibility/import). Routine switches use a field patch.
    pub fn write_plugins_config(&self, cfg: &PluginsConfigFile) -> Result<(), String> {
        super::plugin_config::replace(&self.plugins_config_path(), cfg)?;
        self.backend_config_revision.fetch_add(1, Ordering::Release);
        Ok(())
    }

    pub(crate) fn patch_plugin_toggle(&self, frontend: bool, id: &str, enabled: bool) -> Result<(), String> {
        super::plugin_config::patch_toggle(&self.plugins_config_path(), frontend, id, enabled)?;
        if !frontend {
            self.backend_config_revision.fetch_add(1, Ordering::Release);
        }
        Ok(())
    }

    /// Read `plugins-config.json` and boot every registered backend plugin
    /// unless explicitly marked `enabled: false`.
    pub async fn boot_configured_plugins(&self) -> Result<(), String> {
        let mut revision = self.backend_config_revision.load(Ordering::Acquire);
        let mut cfg = self.read_plugins_config()?;

        for id in self.registered_plugin_ids() {
            let mut transition = self.lock_plugin(&id).await?;
            // The settings command may already have disabled this ID while
            // a different factory was starting. Check after joining its gate.
            let published = self.backend_config_revision.load(Ordering::Acquire);
            if published != revision {
                cfg = self.read_plugins_config()?;
                revision = published;
            }
            let should_enable = cfg.backend.get(&id).map(|s| s.enabled).unwrap_or(true);
            if should_enable {
                if let Err(err) = transition.set_enabled(true).await {
                    tracing::error!(plugin_id = %id, error = %err, "failed to boot backend plugin");
                }
            } else {
                tracing::info!(plugin_id = %id, "skipping disabled backend plugin");
            }
        }

        Ok(())
    }

    /// Stop admission and await each registered slot's lifecycle barrier.
    pub async fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        // No global registry lock may be held while awaiting plugin cleanup.
        // Sorted reverse order is deterministic; Cordis owns dependency convergence.
        for id in self.registered_plugin_ids().into_iter().rev() {
            let result = match self.transition(&id, true).await {
                Ok(mut transition) => transition.set_enabled(false).await.map(|_| ()),
                Err(err) => Err(err),
            };
            if let Err(err) = result {
                tracing::warn!(plugin_id = %id, error = %err, "error while disposing plugin on shutdown");
            }
        }
    }
}


#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    use cordis::{InjectSpec, Plugin, PreparedPlugin, Service};
    use std::borrow::Cow;
    use std::convert::Infallible;
    use std::io;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;
    use tokio::sync::Notify;

    struct Probe {
        generation: usize,
        cleanup_started: Arc<Notify>,
        release_cleanup: Arc<Notify>,
    }

    impl Plugin for Probe {
        type Config = ();
        type Input = ();
        type PrepareError = Infallible;
        type ApplyError = io::Error;

        fn name(&self) -> Cow<'_, str> { Cow::Borrowed("lifecycle-probe") }
        fn inject(&self) -> InjectSpec { InjectSpec::none().require(BridgeRegistry::NAME) }
        fn prepare(&self, _: ()) -> Result<(), Infallible> { Ok(()) }
        async fn apply(&self, ctx: Context, _: &()) -> Result<(), io::Error> {
            let bridge = ctx.try_service::<BridgeRegistry>().map_err(io::Error::other)?;
            let generation = self.generation;
            let dispose = bridge.register_typed("test:plugin-generation", move |_: ()| async move { Ok(generation) });
            let started = self.cleanup_started.clone();
            let release = self.release_cleanup.clone();
            let _ = ctx.effect(move || async move {
                if generation == 1 {
                    started.notify_one();
                    release.notified().await;
                }
                dispose();
            }).map_err(io::Error::other)?;
            Ok(())
        }
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        kernel: Arc<BackendKernel>,
        starts: Arc<AtomicUsize>,
        cleanup_started: Arc<Notify>,
        release_cleanup: Arc<Notify>,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let kernel = Arc::new(BackendKernel::new(dir.path().join("cache"), dir.path().join("config")).unwrap());
        let starts = Arc::new(AtomicUsize::new(0));
        let cleanup_started = Arc::new(Notify::new());
        let release_cleanup = Arc::new(Notify::new());
        kernel.register_plugin_factory("test-plugin", {
            let starts = starts.clone();
            let cleanup_started = cleanup_started.clone();
            let release_cleanup = release_cleanup.clone();
            Arc::new(move |ctx| {
                let ctx = ctx.clone();
                let plugin = Probe {
                    generation: starts.fetch_add(1, Ordering::SeqCst) + 1,
                    cleanup_started: cleanup_started.clone(),
                    release_cleanup: release_cleanup.clone(),
                };
                Box::pin(async move {
                    ctx.spawn(PreparedPlugin::from_input(plugin, ())).await
                        .map_err(|err| err.to_string())
                })
            })
        });
        // This factory need not be invoked; its gate must remain independently
        // available while test-plugin is disposing.
        kernel.register_plugin_factory("other-plugin", Arc::new(|_| {
            Box::pin(async { Err("unused test factory".to_string()) })
        }));
        Fixture { _dir: dir, kernel, starts, cleanup_started, release_cleanup }
    }

    async fn wait_for_cleanup(f: &Fixture) {
        tokio::time::timeout(Duration::from_secs(5), f.cleanup_started.notified())
            .await.expect("first generation reached cleanup");
    }

    async fn generation(f: &Fixture) -> usize {
        serde_json::from_value(f.kernel.bridge().invoke("test:plugin-generation", serde_json::Value::Null)
            .await.unwrap()).unwrap()
    }

    async fn join_transition(t: tokio::task::JoinHandle<Result<bool, String>>) -> bool {
        tokio::time::timeout(Duration::from_secs(5), t).await.unwrap().unwrap().unwrap()
    }

    #[tokio::test]
    async fn same_id_enable_waits_for_cleanup_without_locking_other_plugin() {
        let f = fixture();
        assert!(f.kernel.enable_plugin("test-plugin").await.unwrap());
        assert_eq!(generation(&f).await, 1);
        let k = f.kernel.clone();
        let disable = tokio::spawn(async move { k.disable_plugin("test-plugin").await });
        wait_for_cleanup(&f).await;
        assert!(f.kernel.enabled_plugin_ids().is_empty());
        let k = f.kernel.clone();
        let mut enable = tokio::spawn(async move { k.enable_plugin("test-plugin").await });
        assert!(tokio::time::timeout(Duration::from_millis(30), &mut enable).await.is_err());
        assert_eq!(f.starts.load(Ordering::SeqCst), 1);
        let other = tokio::time::timeout(Duration::from_secs(1), f.kernel.lock_plugin("other-plugin"))
            .await.unwrap().unwrap();
        drop(other);
        f.release_cleanup.notify_one();
        assert!(join_transition(disable).await);
        assert!(join_transition(enable).await);
        assert_eq!(generation(&f).await, 2);
        assert!(!f.kernel.enable_plugin("test-plugin").await.unwrap());
        assert!(f.kernel.disable_plugin("test-plugin").await.unwrap());
        assert!(!f.kernel.disable_plugin("test-plugin").await.unwrap());
        assert!(f.kernel.bridge().registered_commands().is_empty());
        f.kernel.shutdown().await;
    }

    #[tokio::test]
    async fn cancelled_disable_is_joined_before_reenable() {
        let f = fixture();
        f.kernel.enable_plugin("test-plugin").await.unwrap();
        let k = f.kernel.clone();
        let disable = tokio::spawn(async move { k.disable_plugin("test-plugin").await });
        wait_for_cleanup(&f).await;
        disable.abort();
        assert!(disable.await.unwrap_err().is_cancelled());

        let k = f.kernel.clone();
        let mut enable = tokio::spawn(async move { k.enable_plugin("test-plugin").await });
        assert!(tokio::time::timeout(Duration::from_millis(30), &mut enable).await.is_err());
        assert_eq!(f.starts.load(Ordering::SeqCst), 1);
        f.release_cleanup.notify_one();
        assert!(join_transition(enable).await);
        assert_eq!(generation(&f).await, 2);
        f.kernel.shutdown().await;
        assert!(f.kernel.enabled_plugin_ids().is_empty());
        assert!(f.kernel.bridge().registered_commands().is_empty());
    }

    #[tokio::test]
    async fn shutdown_awaits_disposal_and_refuses_new_admission() {
        let f = fixture();
        f.kernel.enable_plugin("test-plugin").await.unwrap();
        let k = f.kernel.clone();
        let exit = tokio::spawn(async move { k.shutdown().await });
        wait_for_cleanup(&f).await;
        assert!(!exit.is_finished());
        assert!(f.kernel.lock_plugin("other-plugin").await.is_err());
        f.release_cleanup.notify_one();
        tokio::time::timeout(Duration::from_secs(5), exit).await.unwrap().unwrap();
        assert!(f.kernel.enable_plugin("test-plugin").await.is_err());
        assert!(f.kernel.bridge().registered_commands().is_empty());
        assert!(f.kernel.enabled_plugin_ids().is_empty());
        f.kernel.shutdown().await;
    }
}
