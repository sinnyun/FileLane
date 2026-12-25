pub mod arena;
pub mod scanner;
pub mod search;

use std::borrow::Cow;
use std::convert::Infallible;
use std::sync::{Arc, RwLock};

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::{BoxFuture, BridgeRegistry, EventBus, IndexUpdateService};
use crate::shared::protocol::{
    CancelScanRequest, CancelScanResponse, QueryIndexRequest, ScanDirectoryRequest, commands,
};

use self::arena::{ArenaIndexUpdateProvider, IndexArena, SharedIndexArena};
use self::scanner::{ScanRegistry, start_scan};
use self::search::query_index;

/// Backend `cordis-rs` plugin providing streaming parallel filesystem indexing,
/// compact parent-deduplicated arena storage, and `nucleo-matcher` fuzzy search.
#[derive(Default)]
pub struct FsIndexerPlugin;

impl Plugin for FsIndexerPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("fs_indexer")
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

        let arena: SharedIndexArena = Arc::new(RwLock::new(IndexArena::new()));
        let scan_registry = ScanRegistry::new();

        // Publish IndexUpdateService so fs_watcher can push incremental updates
        // without any cross-plugin module import.
        let updater = Arc::new(IndexUpdateService(Arc::new(ArenaIndexUpdateProvider(
            Arc::clone(&arena),
        ))));
        let _ = ctx.provide(updater).map_err(|err| {
            std::io::Error::other(format!("Failed to provide IndexUpdateService: {err}"))
        })?;

        let scan_arena = Arc::clone(&arena);
        let scan_events = Arc::clone(&events);
        let scan_reg = scan_registry.clone();
        let dispose_scan = bridge.register_typed(
            commands::FS_SCAN_DIRECTORY,
            move |req: ScanDirectoryRequest| {
                let arena = Arc::clone(&scan_arena);
                let events = Arc::clone(&scan_events);
                let registry = scan_reg.clone();
                async move { Ok(start_scan(req, arena, events, registry)) }
            },
        );

        let cancel_reg = scan_registry.clone();
        let dispose_cancel =
            bridge.register_typed(commands::FS_CANCEL_SCAN, move |req: CancelScanRequest| {
                let cancelled = cancel_reg.cancel(&req.task_id);
                async move {
                    Ok(CancelScanResponse {
                        cancelled,
                        task_id: req.task_id,
                    })
                }
            });

        let query_arena = Arc::clone(&arena);
        let dispose_query =
            bridge.register_typed(commands::FS_QUERY_INDEX, move |req: QueryIndexRequest| {
                let arena = Arc::clone(&query_arena);
                async move {
                    tokio::task::spawn_blocking(move || query_index(req, &arena))
                        .await
                        .map_err(|err| format!("Query worker join error: {err}"))?
                }
            });

        let cleanup_registry = scan_registry;
        let _ = ctx
            .effect_sync(move || {
                cleanup_registry.cancel_all();
                dispose_scan();
                dispose_cancel();
                dispose_query();
            })
            .map_err(|err| {
                std::io::Error::other(format!("Failed to register fs_indexer cleanup: {err}"))
            })?;

        Ok(())
    }
}

/// Spawn the `fs_indexer` plugin fiber onto the given `cordis-rs` context.
pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(FsIndexerPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn fs_indexer plugin: {err}"))
    })
}
