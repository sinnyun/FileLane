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

// ── Unified Asset Library media plugin registry & host bridges ───────

/// Cost tier separating fast image decoders from heavy video/3D/large-document decoders.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbCostTier {
    Fast,
    Heavy,
}

/// Raw RGBA output returned by an [`AssetThumbProvider`]. The asset vault framework
/// owns SIMD resizing, WebP encoding, disk caching, and OKLab color extraction.
#[derive(Debug, Clone)]
pub struct RawThumbOutput {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub source_width: Option<u32>,
    pub source_height: Option<u32>,
}

/// Metadata patch returned by an [`AssetMetaExtractor`], stored in `entries.extensions[plugin_id]`.
#[derive(Debug, Clone, Default)]
pub struct ExtractedMetaPatch {
    pub duration_ms: Option<u64>,
    pub width_px: Option<u32>,
    pub height_px: Option<u32>,
    pub extra: serde_json::Value,
}

pub trait AssetThumbProvider: Send + Sync + 'static {
    fn id(&self) -> &str;
    fn version(&self) -> &str;
    fn priority(&self) -> i32;
    fn is_external(&self) -> bool { false }
    fn cost_tier(&self) -> ThumbCostTier;
    fn supports_ext(&self, ext_lower: &str) -> bool;
    fn generate(&self, path: &Path, max_dim: u32) -> Result<RawThumbOutput, String>;
}

pub trait AssetMetaExtractor: Send + Sync + 'static {
    fn plugin_id(&self) -> &'static str;
    fn schema_version(&self) -> u32;
    fn supports_ext(&self, ext_lower: &str) -> bool;
    fn extract(&self, path: &Path) -> Result<ExtractedMetaPatch, String>;
}

/// Core-owned registry allowing backend plugins to contribute thumbnail providers
/// and metadata extractors for any file format without modifying `asset_vault`.
pub struct AssetMediaRegistry {
    thumb_providers: std::sync::RwLock<Vec<Arc<dyn AssetThumbProvider>>>,
    preview_providers: std::sync::RwLock<Vec<Arc<dyn AssetThumbProvider>>>,
    meta_extractors: std::sync::RwLock<Vec<Arc<dyn AssetMetaExtractor>>>,
}

impl Service for AssetMediaRegistry {
    const NAME: &'static str = "asset_media_registry";
}

impl Default for AssetMediaRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl AssetMediaRegistry {
    pub fn new() -> Self {
        let registry = Self {
            thumb_providers: std::sync::RwLock::new(Vec::new()),
            preview_providers: std::sync::RwLock::new(Vec::new()),
            meta_extractors: std::sync::RwLock::new(Vec::new()),
        };
        registry.register_thumb_provider(Arc::new(BuiltinRasterDesignThumbProvider));
        registry
    }

    pub fn register_thumb_provider(&self, provider: Arc<dyn AssetThumbProvider>) {
        if let Ok(mut list) = self.thumb_providers.write() {
            list.retain(|p| p.id() != provider.id());
            list.push(provider);
            list.sort_by(|a, b| b.priority().cmp(&a.priority()).then_with(|| a.id().cmp(b.id())));
        }
    }

    pub fn unregister_thumb_provider(&self, id: &str) {
        if let Ok(mut list) = self.thumb_providers.write() {
            list.retain(|p| p.id() != id);
        }
    }

    pub fn register_preview_provider(&self, provider: Arc<dyn AssetThumbProvider>) {
        if let Ok(mut list) = self.preview_providers.write() {
            list.retain(|p| p.id()!=provider.id()); list.push(provider);
            list.sort_by(|a,b| b.priority().cmp(&a.priority()).then_with(||a.id().cmp(b.id())));
        }
    }
    pub fn unregister_preview_provider(&self,id:&str) {
        if let Ok(mut list)=self.preview_providers.write(){list.retain(|p|p.id()!=id);}
    }
    pub fn resolve_preview_provider(&self,ext:&str)->Option<Arc<dyn AssetThumbProvider>> {
        let lower=ext.trim().trim_start_matches('.').to_ascii_lowercase();
        self.preview_providers.read().ok()?.iter().find(|p|p.supports_ext(&lower)).cloned()
    }
    pub fn register_meta_extractor(&self, extractor: Arc<dyn AssetMetaExtractor>) {
        if let Ok(mut list) = self.meta_extractors.write() {
            list.retain(|e| e.plugin_id() != extractor.plugin_id());
            list.push(extractor);
        }
    }

    pub fn unregister_meta_extractor(&self, plugin_id: &str) {
        if let Ok(mut list) = self.meta_extractors.write() {
            list.retain(|e| e.plugin_id() != plugin_id);
        }
    }

    pub fn resolve_thumb_provider(&self, ext: &str) -> Option<Arc<dyn AssetThumbProvider>> {
        let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
        if lower.is_empty() {
            return None;
        }
        self.thumb_providers
            .read()
            .ok()?
            .iter()
            .find(|p| p.supports_ext(&lower))
            .cloned()
    }

    pub fn supports_thumb(&self, ext: &str) -> bool {
        self.resolve_thumb_provider(ext).is_some()
    }

    /// Stable signature `<provider_id>@<version>` used to selectively re-queue
    /// previously `none`/`failed` entries when a new plugin is installed or upgraded.
    pub fn provider_signature_for_ext(&self, ext: &str) -> Option<String> {
        let p = self.resolve_thumb_provider(ext)?;
        Some(format!("{}@{}", p.id(), p.version()))
    }

    pub fn matching_extractors(&self, ext: &str) -> Vec<Arc<dyn AssetMetaExtractor>> {
        let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
        if lower.is_empty() {
            return Vec::new();
        }
        self.meta_extractors
            .read()
            .map(|list| {
                list.iter()
                    .filter(|e| e.supports_ext(&lower))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn registered_thumb_provider_signatures(&self) -> Vec<String> {
        self.thumb_providers
            .read()
            .map(|list| list.iter().map(|p| format!("{}@{}", p.id(), p.version())).collect())
            .unwrap_or_default()
    }
}

/// Built-in provider wrapping `crate::core::preview::decode_path_preview`.
pub struct BuiltinRasterDesignThumbProvider;

impl BuiltinRasterDesignThumbProvider {
    const FAST_EXTS: &'static [&'static str] = &[
        "jpg", "jpeg", "jfif", "png", "webp", "gif", "bmp", "ico", "avif",
    ];
    const HEAVY_EXTS: &'static [&'static str] = &[
        "tif", "tiff", "psd", "psb", "pdd", "pdf", "svg", "ai", "eps", "cdr", "raw", "dng",
        "cr2", "cr3", "nef", "arw", "rw2", "orf", "raf", "srw", "heic", "heif", "tdraw",
        "blend", "indd", "sketch", "fig",
    ];
}

impl AssetThumbProvider for BuiltinRasterDesignThumbProvider {
    fn id(&self) -> &str {
        "builtin-raster-design"
    }

    fn version(&self) -> &str {
        "1"
    }

    fn priority(&self) -> i32 {
        10
    }

    fn cost_tier(&self) -> ThumbCostTier {
        ThumbCostTier::Fast
    }

    fn supports_ext(&self, ext_lower: &str) -> bool {
        if Self::FAST_EXTS.contains(&ext_lower) || Self::HEAVY_EXTS.contains(&ext_lower) {
            return true;
        }
        #[cfg(windows)]
        {
            if rf_win::design::is_design_ext(ext_lower) || rf_win::look::decode::is_raw(ext_lower) {
                return true;
            }
        }
        false
    }

    fn generate(&self, path: &Path, max_dim: u32) -> Result<RawThumbOutput, String> {
        let img = crate::core::preview::decode_path_preview(path, max_dim)?;
        let source_width = Some(img.width());
        let source_height = Some(img.height());
        let rgba_img = img.into_rgba8();
        let (width, height) = rgba_img.dimensions();
        Ok(RawThumbOutput {
            rgba: rgba_img.into_raw(),
            width,
            height,
            source_width,
            source_height,
        })
    }
}

/// Core-owned async thumbnail byte resolver consumed by the `thumb://` custom protocol
/// handler in `lib.rs` without importing `crate::plugins::asset_vault`.
pub trait AssetThumbResolver: Send + Sync + 'static {
    fn resolve_thumb_webp(
        &self,
        vault_id: &str,
        entry_id: &str,
        width: u32,
    ) -> BoxFuture<Result<Vec<u8>, String>>;
}

#[derive(Clone)]
pub struct AssetThumbResolverService(pub Arc<dyn AssetThumbResolver>);

impl Service for AssetThumbResolverService {
    const NAME: &'static str = "asset_thumb_resolver";
}

/// Optional bridge allowing legacy `public-archive:*` IPC commands to stay synchronized
/// with the active Asset Vault's `managed` source when `asset_vault` is enabled.
pub trait PublicArchiveVaultBridge: Send + Sync + 'static {
    fn load_store(&self) -> Result<(PathBuf, crate::shared::domain::PublicArchiveStoreFile), String>;
    fn save_store_checked(
        &self,
        store: &crate::shared::domain::PublicArchiveStoreFile,
        expected: Option<&str>,
    ) -> Result<(PathBuf, crate::shared::domain::PublicArchiveStoreFile), String>;
    fn set_directory(
        &self,
        directory: &str,
    ) -> Result<(PathBuf, crate::shared::domain::PublicArchiveStoreFile), String>;
    fn import_files(
        &self,
        req: crate::core::public_archive::ImportRequest,
    ) -> Result<serde_json::Value, String>;
}

#[derive(Clone)]
pub struct PublicArchiveVaultBridgeService(pub Arc<dyn PublicArchiveVaultBridge>);

impl Service for PublicArchiveVaultBridgeService {
    const NAME: &'static str = "public_archive_vault_bridge";
}
