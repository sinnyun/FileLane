pub mod reader;

use std::borrow::Cow;
use std::convert::Infallible;
use std::io;
use std::path::Path;
use std::sync::Arc;

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::{ArchiveStreamService, BoxFuture, BridgeRegistry};
use crate::shared::protocol::{ListArchiveEntriesRequest, ListArchiveEntriesResponse, commands};

use self::reader::RarchiveStreamProvider;

/// `cordis-rs` backend plugin providing zero-temp-directory archive browsing
/// and entry byte streaming via `rarchive`.
pub struct ArchiveVfsPlugin;

impl Plugin for ArchiveVfsPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("archive_vfs")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none().require(BridgeRegistry::NAME)
    }

    fn prepare(&self, _config: Self::Config) -> Result<Self::Input, Self::PrepareError> {
        Ok(())
    }

    async fn apply(&self, ctx: Context, _input: &Self::Input) -> Result<(), Self::ApplyError> {
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(|err| io::Error::other(format!("BridgeRegistry unavailable: {err}")))?;

        let stream_service = Arc::new(ArchiveStreamService(Arc::new(RarchiveStreamProvider)));
        let _ = ctx
            .provide(stream_service)
            .map_err(|err| io::Error::other(format!("Failed to provide ArchiveStreamService: {err}")))?;

        let dispose_list = bridge.register_typed(
            commands::ARCHIVE_LIST_ENTRIES,
            |req: ListArchiveEntriesRequest| async move {
                let archive_path = req.archive_path;
                let images_only = req.images_only.unwrap_or(false);
                let path_for_task = archive_path.clone();

                let (entries, total_entries) = tokio::task::spawn_blocking(move || {
                    reader::list_entries(Path::new(&path_for_task), images_only)
                })
                .await
                .map_err(|err| format!("Archive listing task failed: {err}"))??;

                Ok(ListArchiveEntriesResponse {
                    archive_path,
                    entries,
                    total_entries,
                })
            },
        );

        let _ = ctx
            .effect_sync(dispose_list)
            .map_err(|err| io::Error::other(format!("Failed to register cleanup effect: {err}")))?;

        tracing::info!("archive_vfs plugin activated");
        Ok(())
    }
}

/// Spawn the `archive_vfs` plugin fiber onto the provided `cordis-rs` context.
pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(ArchiveVfsPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn archive_vfs plugin: {err}"))
    })
}
