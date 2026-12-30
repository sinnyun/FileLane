//! Backend `cordis-rs` plugin providing Project Library indexing, ZPAQ archive
//! workflows, Eagle thumbnail repair, external tool management, and EventBus-backed
//! workflow progress notifications.

pub mod archive;
pub mod eagle;
pub mod progress;
pub mod scan;
pub mod tools;

use std::borrow::Cow;
use std::convert::Infallible;
use std::io;
use std::path::PathBuf;
use std::sync::{LazyLock, RwLock};

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::{BoxFuture, BridgeRegistry, EventBus, HostPaths};
use crate::shared::protocol::{
    LibraryDragRequest, LibraryEagleRequest, LibraryExtractRequest, LibraryProgressSnapshotRequest,
    LibraryScanRequest, commands,
};

static ACTIVE_CONTEXT: LazyLock<RwLock<Option<Context>>> = LazyLock::new(|| RwLock::new(None));

/// Access the currently active `cordis::Context` if the plugin is mounted.
/// Used by transactional file operations to notify `IndexUpdateService` without
/// threading `Context` through every archive helper signature.
pub(crate) fn active_context() -> Option<Context> {
    ACTIVE_CONTEXT.read().ok().and_then(|g| g.clone())
}

#[derive(Default)]
pub struct ProjectLibraryPlugin;

impl Plugin for ProjectLibraryPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("project_library")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(EventBus::NAME)
            .require(HostPaths::NAME)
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

        if let Ok(mut guard) = ACTIVE_CONTEXT.write() {
            *guard = Some(ctx.clone());
        }
        progress::attach_event_bus(events);

        let dispose_scan = bridge.register_typed(
            commands::LIBRARY_SCAN,
            move |req: LibraryScanRequest| async move {
                scan::handle_scan(req.path, req.root).await
            },
        );

        let dispose_extract = bridge.register_typed(
            commands::LIBRARY_EXTRACT,
            move |req: LibraryExtractRequest| async move {
                scan::handle_extract(req.endpoint, req.model, req.key, req.prompt, req.sample).await
            },
        );

        let archive_cache = paths.cache_dir.clone();
        let archive_config = paths.config_dir.clone();
        let dispose_archive = bridge.register_typed(
            commands::LIBRARY_ARCHIVE,
            move |req: archive::Request| {
                let cache_dir = archive_cache.clone();
                let config_dir = archive_config.clone();
                async move { archive::handle_archive(cache_dir, config_dir, req).await }
            },
        );

        let drag_cache = paths.cache_dir.clone();
        let dispose_drag = bridge.register_typed(
            commands::LIBRARY_DRAG,
            move |req: LibraryDragRequest| {
                let cache_dir = drag_cache.clone();
                async move {
                    archive::drag::handle(cache_dir, req).await
                }
            },
        );

        let eagle_cache = paths.cache_dir.clone();
        let eagle_config = paths.config_dir.clone();
        let dispose_eagle = bridge.register_typed(
            commands::LIBRARY_EAGLE,
            move |req: LibraryEagleRequest| {
                let cache_dir = eagle_cache.clone();
                let config = eagle_config.clone();
                async move {
                    let root = PathBuf::from(req.root);
                    if req.action == "generate" {
                        archive::check_thumbnail_write(&config, &root).map_err(|e| e.to_string())?;
                    }
                    eagle::handle_eagle(cache_dir, req.action, root, req.rel)
                        .await
                }
            },
        );

        let dispose_tools = bridge.register_typed(
            commands::LIBRARY_TOOLS,
            move |req: tools::ToolsRequest| async move { tools::handle_tools(req).await },
        );

        let dispose_progress = bridge.register_typed(
            commands::LIBRARY_PROGRESS,
            move |_req: serde_json::Value| async move { Ok(progress::current_message()) },
        );

        let dispose_progress_snapshot = bridge.register_typed(
            commands::LIBRARY_PROGRESS_SNAPSHOT,
            move |req: LibraryProgressSnapshotRequest| async move {
                Ok(progress::snapshot_for(req.task_id.as_deref()))
            },
        );

        let _ = ctx
            .effect_sync(move || {
                dispose_scan();
                dispose_extract();
                dispose_archive();
                dispose_drag();
                dispose_eagle();
                dispose_tools();
                dispose_progress();
                dispose_progress_snapshot();
                archive::shutdown();
                progress::detach_event_bus();
                if let Ok(mut guard) = ACTIVE_CONTEXT.write() {
                    *guard = None;
                }
            })
            .map_err(|err| {
                io::Error::other(format!("Failed to register project_library cleanup: {err}"))
            })?;

        tracing::info!("project_library plugin activated");
        Ok(())
    }
}

/// Spawn the `project_library` plugin fiber onto the given `cordis-rs` context.
pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(ProjectLibraryPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn project_library plugin: {err}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::EventSink;
    use serde_json::{Value, json};
    use std::sync::{Arc, Mutex};

    struct CaptureSink(Arc<Mutex<Vec<(String, Value)>>>);
    impl EventSink for CaptureSink {
        fn emit(&self, event: &str, payload: Value) {
            if let Ok(mut guard) = self.0.lock() {
                guard.push((event.to_string(), payload));
            }
        }
    }

    #[tokio::test]
    async fn registers_commands_on_bridge_and_emits_progress_events() {
        let cache = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        let lib_root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(lib_root.path().join("ProjectA/sub")).unwrap();
        std::fs::write(lib_root.path().join("ProjectA/sub/doc.txt"), b"hello").unwrap();

        let kernel = crate::build_headless_kernel(
            cache.path().to_path_buf(),
            config.path().to_path_buf(),
        )
        .await
        .unwrap();

        let captured = Arc::new(Mutex::new(Vec::new()));
        kernel.set_event_sink(Arc::new(CaptureSink(Arc::clone(&captured))));

        // Ensure library:scan works end-to-end via BackendKernel BridgeRegistry.
        let root_res = kernel
            .bridge()
            .invoke(
                commands::LIBRARY_SCAN,
                json!({ "path": lib_root.path().to_string_lossy(), "root": true }),
            )
            .await
            .unwrap();
        assert_eq!(root_res["projects"], json!(["ProjectA"]));

        // Ensure workflow progress transitions emit `library:progress` over EventBus.
        let task_id = progress::begin_workflow(
            "test",
            "测试任务",
            "ProjectA",
            &lib_root.path().join("ProjectA").to_string_lossy(),
            &[("s1", "步骤一")],
        );
        progress::finish_workflow("succeeded", "完成", None);

        let snap = kernel
            .bridge()
            .invoke(
                commands::LIBRARY_PROGRESS_SNAPSHOT,
                json!({ "taskId": task_id }),
            )
            .await
            .unwrap();
        assert_eq!(snap["status"], "succeeded");
        assert_eq!(snap["taskId"], task_id);

        let events = captured.lock().unwrap();
        assert!(
            events
                .iter()
                .any(|(evt, payload)| evt == crate::shared::protocol::events::LIBRARY_PROGRESS
                    && payload["snapshot"]["taskId"] == task_id),
            "expected library:progress event on EventBus"
        );

        kernel.shutdown().await;
    }
}
