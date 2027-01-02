pub(crate) mod admin_mode;
pub mod bridge;
pub mod disk_cache;
pub mod file_drag;
#[cfg(windows)]
pub mod file_drop;
pub mod fs_walk;
pub mod host;
pub mod kernel;
mod plugin_config;
pub mod managed_apps;
pub mod managed_tools;
pub mod preview;
pub(crate) mod thumb_revision;
pub mod public_archive;
pub mod tdraw;
pub mod services;
pub mod shell_menu;
mod system_quicklook;
pub mod transfer;
pub mod win_path;
mod workspace_publish;
#[cfg(windows)]
pub mod file_tools;

pub use bridge::{BoxFuture, BridgeRegistry, CommandHandler, EventBus, EventSink};
pub use host::{
    NoopQuickAccessProvider, NoopQuickLookController, QuickAccessProvider, QuickLookController,
    TauriQuickAccessProvider, TauriQuickLookController, register_host_commands,
};
pub use kernel::{BackendKernel, PLUGINS_CONFIG_FILENAME, PluginFactory};
pub use services::{
    ArchiveStreamProvider, ArchiveStreamService, AssetMediaRegistry, AssetMetaExtractor,
    AssetThumbProvider, AssetThumbResolver, AssetThumbResolverService, ExtractedMetaPatch,
    HostPaths, IndexSnapshotProvider, IndexSnapshotService, IndexUpdateProvider,
    IndexUpdateService, PublicArchiveVaultBridge, PublicArchiveVaultBridgeService, RawThumbOutput,
    ThumbCostTier, TraceDrawProvider, TraceDrawService,
};
