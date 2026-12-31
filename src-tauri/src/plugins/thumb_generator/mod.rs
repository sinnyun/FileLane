pub mod cache;
pub mod priority_queue;
pub mod worker;

use std::borrow::Cow;
use std::convert::Infallible;
use std::io;
use std::sync::Arc;

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::{BoxFuture, BridgeRegistry, EventBus, HostPaths};
use crate::shared::protocol::{
    RequestThumbBatchRequest, RequestThumbBatchResponse, SetPriorityViewportRequest,
    SetPriorityViewportResponse, SetThumbProjectRootRequest, SetThumbProjectRootResponse, commands,
};

use self::priority_queue::PriorityThumbQueue;
use self::worker::ThumbWorkerRuntime;

/// `cordis-rs` backend plugin providing multi-core parallel thumbnail decoding,
/// LIFO generation-cancelling prioritization, persistent disk caching, and
/// batched `thumb:batch-ready` event delivery.
pub struct ThumbGeneratorPlugin;

impl Plugin for ThumbGeneratorPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("thumb_generator")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(EventBus::NAME)
            .require(HostPaths::NAME)
            .require(crate::core::services::AssetMediaRegistry::NAME)
    }

    fn prepare(&self, _config: Self::Config) -> Result<Self::Input, Self::PrepareError> {
        Ok(())
    }

    async fn apply(&self, ctx: Context, _input: &Self::Input) -> Result<(), Self::ApplyError> {
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(|err| io::Error::other(format!("BridgeRegistry unavailable: {err}")))?;
        let events = ctx
            .try_service::<EventBus>()
            .map_err(|err| io::Error::other(format!("EventBus unavailable: {err}")))?;
        let paths = ctx
            .try_service::<HostPaths>()
            .map_err(|err| io::Error::other(format!("HostPaths unavailable: {err}")))?;

        let queue = Arc::new(PriorityThumbQueue::new());
        let runtime = Arc::new(
            ThumbWorkerRuntime::start(
                ctx.clone(),
                Arc::clone(&queue),
                events,
                paths.cache_dir.clone(),
            )
            .map_err(io::Error::other)?,
        );

        let cache_runtime = Arc::clone(&runtime);
        let global_dir = paths.cache_dir.join("thumbnails");
        let dispose_cache = bridge.register_typed(commands::THUMB_CACHE, move |req: cache::CacheRequest| {
            let dir = global_dir.clone();
            let workers = Arc::clone(&cache_runtime);
            async move {
                tokio::task::spawn_blocking(move || {
                    let clear = matches!(req, cache::CacheRequest::Clear);
                    let result = cache::manage_global(&dir, clear);
                    if clear {
                        workers.forget_global_hits(&dir);
                    }
                    result.map_err(|err| err.to_string())
                }).await.map_err(|err| err.to_string())?
            }
        });

        let viewport_queue = Arc::clone(&queue);
        let viewport_runtime = Arc::clone(&runtime);
        let dispose_viewport = bridge.register_typed(
            commands::THUMB_SET_PRIORITY_VIEWPORT,
            move |req: SetPriorityViewportRequest| {
                let queue = Arc::clone(&viewport_queue);
                let runtime = Arc::clone(&viewport_runtime);
                async move {
                    let (root, epoch) = runtime.project_context();
                    let accepted =
                        queue.set_priority_viewport_with_context(req.generation, req.items, root, epoch);
                    Ok(SetPriorityViewportResponse {
                        accepted,
                        generation: req.generation,
                    })
                }
            },
        );

        let batch_queue = Arc::clone(&queue);
        let batch_runtime = Arc::clone(&runtime);
        let dispose_batch = bridge.register_typed(
            commands::THUMB_REQUEST_BATCH,
            move |req: RequestThumbBatchRequest| {
                let queue = Arc::clone(&batch_queue);
                let runtime = Arc::clone(&batch_runtime);
                async move {
                    let (root, epoch) = runtime.project_context();
                    let queued = queue.enqueue_batch_with_context(
                        req.generation,
                        req.items,
                        req.silent,
                        root,
                        epoch,
                    );
                    Ok(RequestThumbBatchResponse { queued })
                }
            },
        );

        let proj_runtime = Arc::clone(&runtime);
        let dispose_project_root = bridge.register_typed(
            commands::THUMB_SET_PROJECT_ROOT,
            move |req: SetThumbProjectRootRequest| {
                let runtime = Arc::clone(&proj_runtime);
                async move {
                    let normalized = req
                        .root_path
                        .map(|p| p.trim().to_string())
                        .filter(|p| !p.is_empty());
                    let cache_dir = runtime
                        .set_project_root(normalized.as_deref().map(std::path::PathBuf::from))
                        .map(|p| p.to_string_lossy().to_string());
                    Ok(SetThumbProjectRootResponse {
                        root_path: normalized,
                        cache_dir,
                    })
                }
            },
        );

        let _ = ctx
            .effect(move || async move {
                dispose_cache();
                dispose_viewport();
                dispose_batch();
                dispose_project_root();
                let _ = tokio::task::spawn_blocking(move || {
                    runtime.shutdown_and_join();
                })
                .await;
            })
            .map_err(|err| io::Error::other(format!("Failed to register cleanup effect: {err}")))?;

        tracing::info!("thumb_generator plugin activated");
        Ok(())
    }
}

/// Spawn the `thumb_generator` plugin fiber onto the provided `cordis-rs` context.
pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(ThumbGeneratorPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn thumb_generator plugin: {err}"))
    })
}
