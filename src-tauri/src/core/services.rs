use std::path::{Path, PathBuf};
use std::sync::Arc;

use cordis::Service;

use crate::core::bridge::BoxFuture;
use crate::shared::domain::{FsChangeEvent, IndexedEntrySummary};

/// Host-managed filesystem directories provided as a core `cordis-rs` service.
#[derive(Debug, Clone)]
pub struct HostPaths {
    pub cache_dir: PathBuf,
    pub config_dir: PathBuf,
}

impl HostPaths {
    pub fn new(cache_dir: PathBuf, config_dir: PathBuf) -> Self {
        Self {
            cache_dir,
            config_dir,
        }
    }
}

impl Service for HostPaths {
    const NAME: &'static str = "host_paths";
}

/// Core-owned abstraction for reading raw bytes from an archive entry.
/// Implemented by the archive VFS plugin when enabled; consumed by other plugins
/// (such as thumbnail generation) without cross-plugin module imports.
pub trait ArchiveStreamProvider: Send + Sync + 'static {
    fn read_entry_bytes(&self, archive_path: &Path, entry_path: &str) -> Result<Vec<u8>, String>;
}

/// `cordis-rs` service slot exposing the active [`ArchiveStreamProvider`].
#[derive(Clone)]
pub struct ArchiveStreamService(pub Arc<dyn ArchiveStreamProvider>);

impl Service for ArchiveStreamService {
    const NAME: &'static str = "archive_stream";
}

/// Core-owned abstraction for feeding incremental filesystem change events into
/// the active in-memory index without coupling the watcher plugin to the indexer.
pub trait IndexUpdateProvider: Send + Sync + 'static {
    fn apply_fs_changes(&self, root_path: &str, changes: &[FsChangeEvent]);
    /// Previously scanned listings cannot be trusted after a notification overflow.
    fn invalidate_listings(&self, _root_path: &str, _recursive: bool) {}
}

/// `cordis-rs` service slot exposing the active [`IndexUpdateProvider`].
#[derive(Clone)]
pub struct IndexUpdateService(pub Arc<dyn IndexUpdateProvider>);

impl Service for IndexUpdateService {
    const NAME: &'static str = "index_update";
}

/// Core-owned read-only snapshot abstraction allowing intelligence/analytics
/// plugins to inspect indexed project entries without importing `fs_indexer`.
pub trait IndexSnapshotProvider: Send + Sync + 'static {
    fn list_project_entries(&self, root_path: &str) -> Vec<IndexedEntrySummary>;
}

/// `cordis-rs` service slot exposing the active [`IndexSnapshotProvider`].
#[derive(Clone)]
pub struct IndexSnapshotService(pub Arc<dyn IndexSnapshotProvider>);

impl Service for IndexSnapshotService {
    const NAME: &'static str = "index_snapshot";
}

/// Core-owned abstraction for driving the managed TraceDraw vector/CDR engine
/// via MCP without coupling workflow plugins to `tracedraw_bridge`.
pub trait TraceDrawProvider: Send + Sync + 'static {
    fn status(&self) -> serde_json::Value;

    fn call_tool<'a>(
        &'a self,
        tool_name: &'a str,
        arguments: serde_json::Value,
    ) -> BoxFuture<Result<serde_json::Value, String>>;

    fn run_script<'a>(
        &'a self,
        file_path: Option<&'a str>,
        script: &'a str,
        params: serde_json::Value,
    ) -> BoxFuture<Result<serde_json::Value, String>>;
}

/// `cordis-rs` service slot exposing the active [`TraceDrawProvider`].
#[derive(Clone)]
pub struct TraceDrawService(pub Arc<dyn TraceDrawProvider>);

impl Service for TraceDrawService {
    const NAME: &'static str = "tracedraw";
}
