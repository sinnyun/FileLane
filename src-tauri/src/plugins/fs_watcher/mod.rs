pub mod debouncer;

use std::borrow::Cow;
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::{BoxFuture, BridgeRegistry, EventBus, IndexUpdateService};
use crate::shared::protocol::{
    UnwatchDirectoryRequest, UnwatchDirectoryResponse, WatchDirectoryRequest,
    WatchDirectoryResponse, commands,
};

use self::debouncer::{WatchedDirectory, create_debouncer};

type WatcherMap = Arc<Mutex<HashMap<(String, bool), WatchedDirectory>>>;

/// Backend `cordis-rs` plugin watching workspace directories with a 300ms
/// debouncer and pushing `fs:items-changed` events without cross-plugin imports.
#[derive(Default)]
pub struct FsWatcherPlugin;

impl Plugin for FsWatcherPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("fs_watcher")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(EventBus::NAME)
    }

    fn prepare(&self, _config: Self::Config) -> Result<Self::Input, Self::PrepareError> {
        Ok(())
    }

    async fn apply(&self, ctx: Context, _input: &Self::Input) -> Result<(), Self::ApplyError> {
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(|err| std::io::Error::other(format!("BridgeRegistry unavailable: {err}")))?;
        let events = ctx
            .try_service::<EventBus>()
            .map_err(|err| std::io::Error::other(format!("EventBus unavailable: {err}")))?;

        let watchers: WatcherMap = Arc::new(Mutex::new(HashMap::new()));

        let watch_ctx = ctx.clone();
        let watch_events = Arc::clone(&events);
        let watch_map = Arc::clone(&watchers);
        let dispose_watch = bridge.register_typed(
            commands::FS_WATCH_DIRECTORY,
            move |req: WatchDirectoryRequest| {
                let ctx = watch_ctx.clone();
                let events = Arc::clone(&watch_events);
                let map = Arc::clone(&watch_map);
                async move {
                    // Resolve IndexUpdateService dynamically so fs_watcher stays
                    // completely decoupled from fs_indexer.
                    let updater = ctx.try_service::<IndexUpdateService>().ok();
                    let root_path = req.root_path;
                    let recursive = req.recursive.unwrap_or(true);
                    let mut guard = map
                        .lock()
                        .map_err(|_| "Watcher registry lock poisoned".to_string())?;
                    let key = (root_path.replace('\\', "/").trim_end_matches('/').to_lowercase(), recursive);
                    if let std::collections::hash_map::Entry::Vacant(slot) = guard.entry(key) {
                        slot.insert(create_debouncer(root_path.clone(), recursive, events, updater)?);
                    }
                    Ok(WatchDirectoryResponse {
                        watching: true,
                        root_path,
                    })
                }
            },
        );

        let unwatch_map = Arc::clone(&watchers);
        let dispose_unwatch = bridge.register_typed(
            commands::FS_UNWATCH_DIRECTORY,
            move |req: UnwatchDirectoryRequest| {
                let map = Arc::clone(&unwatch_map);
                async move {
                    let mut guard = map
                        .lock()
                        .map_err(|_| "Watcher registry lock poisoned".to_string())?;
                    if let Some(root_path) = req.root_path {
                        guard.remove(&(root_path.replace('\\', "/").trim_end_matches('/').to_lowercase(), req.recursive.unwrap_or(true)));
                    } else {
                        guard.clear();
                    }
                    Ok(UnwatchDirectoryResponse {
                        watching: !guard.is_empty(),
                    })
                }
            },
        );

        let cleanup_map = watchers;
        let _ = ctx
            .effect_sync(move || {
                dispose_watch();
                dispose_unwatch();
                if let Ok(mut guard) = cleanup_map.lock() {
                    guard.clear();
                }
            })
            .map_err(|err| {
                std::io::Error::other(format!("Failed to register fs_watcher cleanup: {err}"))
            })?;

        Ok(())
    }
}

/// Spawn the `fs_watcher` plugin fiber onto the given `cordis-rs` context.
pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(FsWatcherPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn fs_watcher plugin: {err}"))
    })
}
