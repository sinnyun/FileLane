use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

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

/// An explicit user-selected read-only template scanner capability. The native
/// host validates this against its actual installed, enabled Cordis child.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateScanSelection {
    pub id: String,
    pub capability_id: String,
}

pub trait TemplateScanProvider: Send + Sync + 'static {
    /// None = selected implementation is unavailable before admission; callers
    /// may use the built-in fallback. Once admitted, failure must be an Err.
    fn scan(
        &self, selection: TemplateScanSelection, path: PathBuf,
    ) -> BoxFuture<Result<Option<Vec<crate::shared::domain::TemplateSlotDescriptor>>, String>>;
}

#[derive(Clone)]
pub struct TemplateScanService(pub Arc<dyn TemplateScanProvider>);

impl Service for TemplateScanService {
    const NAME: &'static str = "template_scan";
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

struct MediaRegistration<T: ?Sized> {
    id: String,
    owner: Arc<()>,
    provider: Arc<T>,
}

type MediaEntries<T> = Arc<RwLock<Vec<MediaRegistration<T>>>>;
type MediaDisposer = Box<dyn FnOnce() + Send + 'static>;

/// Create a registration-specific disposer. Reusing a provider ID (or even the
/// same Arc) must not let an earlier generation unregister a newer one.
fn register_media<T: Send + Sync + 'static + ?Sized>(
    entries: &MediaEntries<T>,
    id: String,
    provider: Arc<T>,
    sort: impl FnOnce(&mut Vec<MediaRegistration<T>>),
) -> MediaDisposer {
    let owner = Arc::new(());
    if let Ok(mut list) = entries.write() {
        list.retain(|entry| entry.id != id);
        list.push(MediaRegistration { id, owner: owner.clone(), provider });
        sort(&mut list);
    }
    let entries = entries.clone();
    Box::new(move || {
        if let Ok(mut list) = entries.write() {
            list.retain(|entry| !Arc::ptr_eq(&entry.owner, &owner));
        }
    })
}

fn sort_media(list: &mut Vec<MediaRegistration<dyn AssetThumbProvider>>) {
    list.sort_by(|a, b| b.provider.priority().cmp(&a.provider.priority())
        .then_with(|| a.id.cmp(&b.id)));
}

/// Core-owned registry allowing backend plugins to contribute thumbnail providers
/// and metadata extractors for any file format without modifying `asset_vault`.
pub struct AssetMediaRegistry {
    thumb_providers: MediaEntries<dyn AssetThumbProvider>,
    preview_providers: MediaEntries<dyn AssetThumbProvider>,
    meta_extractors: MediaEntries<dyn AssetMetaExtractor>,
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
            thumb_providers: Arc::new(RwLock::new(Vec::new())),
            preview_providers: Arc::new(RwLock::new(Vec::new())),
            meta_extractors: Arc::new(RwLock::new(Vec::new())),
        };
        // The built-in provider is root-owned for the registry's lifetime.
        let _ = registry.register_thumb_provider(Arc::new(BuiltinRasterDesignThumbProvider));
        registry
    }

    /// Register one owner of an ID. The returned disposer removes only this
    /// registration. Dropping it without calling it leaves the provider in the
    /// registry for its lifetime (useful for root-owned providers).
    pub fn register_thumb_provider(&self, provider: Arc<dyn AssetThumbProvider>) -> MediaDisposer {
        register_media(&self.thumb_providers, provider.id().to_string(), provider, sort_media)
    }

    pub fn register_preview_provider(&self, provider: Arc<dyn AssetThumbProvider>) -> MediaDisposer {
        register_media(&self.preview_providers, provider.id().to_string(), provider, sort_media)
    }

    pub fn resolve_preview_provider(&self, ext: &str) -> Option<Arc<dyn AssetThumbProvider>> {
        let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
        self.preview_providers.read().ok()?.iter()
            .find(|entry| entry.provider.supports_ext(&lower))
            .map(|entry| entry.provider.clone())
    }

    pub fn register_meta_extractor(&self, extractor: Arc<dyn AssetMetaExtractor>) -> MediaDisposer {
        register_media(&self.meta_extractors, extractor.plugin_id().to_string(), extractor, |_| {})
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
            .find(|entry| entry.provider.supports_ext(&lower))
            .map(|entry| entry.provider.clone())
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
                    .filter(|entry| entry.provider.supports_ext(&lower))
                    .map(|entry| entry.provider.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn registered_thumb_provider_signatures(&self) -> Vec<String> {
        self.thumb_providers
            .read()
            .map(|list| list.iter().map(|entry| format!("{}@{}", entry.id, entry.provider.version())).collect())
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


#[cfg(test)]
mod tests {
    use super::*;

    struct TestProvider(&'static str, &'static str, i32);
    impl AssetThumbProvider for TestProvider {
        fn id(&self) -> &str { self.0 }
        fn version(&self) -> &str { self.1 }
        fn priority(&self) -> i32 { self.2 }
        fn cost_tier(&self) -> ThumbCostTier { ThumbCostTier::Fast }
        fn supports_ext(&self, ext: &str) -> bool { ext == "fake" }
        fn generate(&self, _: &Path, _: u32) -> Result<RawThumbOutput, String> {
            Err("not needed by test".into())
        }
    }

    struct TestExtractor(u32);
    impl AssetMetaExtractor for TestExtractor {
        fn plugin_id(&self) -> &'static str { "test:metadata" }
        fn schema_version(&self) -> u32 { self.0 }
        fn supports_ext(&self, ext: &str) -> bool { ext == "fake" }
        fn extract(&self, _: &Path) -> Result<ExtractedMetaPatch, String> { Ok(ExtractedMetaPatch::default()) }
    }

    #[test]
    fn late_media_disposer_preserves_replacement_and_provider_order() {
        let registry = AssetMediaRegistry::new();
        let other = registry.register_thumb_provider(Arc::new(TestProvider("other", "0", 10)));
        let initial = Arc::new(TestProvider("test", "1", 20));
        let old_thumb = registry.register_thumb_provider(initial.clone());
        let old_preview = registry.register_preview_provider(initial);
        let old_meta = registry.register_meta_extractor(Arc::new(TestExtractor(1)));
        let new_thumb = registry.register_thumb_provider(Arc::new(TestProvider("test", "2", 20)));
        let new_preview = registry.register_preview_provider(Arc::new(TestProvider("test", "2", 20)));
        let new_meta = registry.register_meta_extractor(Arc::new(TestExtractor(2)));
        old_thumb();
        old_preview();
        old_meta();
        assert_eq!(registry.provider_signature_for_ext("FAKE").as_deref(), Some("test@2"));
        assert_eq!(registry.resolve_preview_provider(".fake").unwrap().version(), "2");
        assert_eq!(registry.matching_extractors("fake")[0].schema_version(), 2);
        new_thumb();
        new_preview();
        new_meta();
        assert_eq!(registry.provider_signature_for_ext("fake").as_deref(), Some("other@0"));
        assert!(registry.resolve_preview_provider("fake").is_none());
        assert!(registry.matching_extractors("fake").is_empty());
        other();
        assert!(!registry.supports_thumb("fake"));
        assert!(registry.supports_thumb("png")); // built-in unaffected
    }

    #[test]
    fn media_registration_identity_is_not_the_provider_arc() {
        let registry = AssetMediaRegistry::new();
        let provider = Arc::new(TestProvider("test", "1", 20));
        let first = registry.register_thumb_provider(provider.clone());
        let second = registry.register_thumb_provider(provider);
        first();
        assert_eq!(registry.resolve_thumb_provider("fake").unwrap().id(), "test");
        second();
        assert!(!registry.supports_thumb("fake"));
    }
}
