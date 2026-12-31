//! Built-in backend `cordis` plugins, gated by Cargo features for zero-plugin builds.

#[cfg(feature = "plugin-archive-vfs")]
pub mod archive_vfs;

#[cfg(feature = "plugin-fs-indexer")]
pub mod fs_indexer;

#[cfg(feature = "plugin-fs-watcher")]
pub mod fs_watcher;

#[cfg(feature = "plugin-thumb-generator")]
pub mod thumb_generator;

#[cfg(feature = "plugin-project-intelligence")]
pub mod project_intelligence;

#[cfg(feature = "plugin-project-library")]
pub mod project_library;

#[cfg(feature = "plugin-tracedraw-bridge")]
pub mod tracedraw_bridge;

#[cfg(feature = "plugin-review-pdf")]
pub mod review_pdf;

#[cfg(feature = "plugin-order-pack")]
pub mod order_pack;

#[cfg(feature = "plugin-asset-vault")]
pub mod asset_vault;

#[cfg(feature = "plugin-extension-host")]
pub mod extension_host;
