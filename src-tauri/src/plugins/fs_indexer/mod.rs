pub mod arena;
pub mod scanner;
#[cfg(windows)]
mod incremental;
pub mod search;

use std::borrow::Cow;
use std::convert::Infallible;
use std::sync::{Arc, RwLock};

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::{BoxFuture, BridgeRegistry, EventBus, IndexSnapshotService, IndexUpdateService};
use crate::shared::protocol::{
    CancelScanRequest, CancelScanResponse, DriveCategory, DriveEntry, ListChildrenRequest,
    ListChildrenResponse, ListDrivesResponse, QueryIndexRequest, ScanDirectoryRequest, commands,
};

use self::arena::{
    ArenaIndexSnapshotProvider, ArenaIndexUpdateProvider, IndexArena, SharedIndexArena,
    list_direct_children_from_disk,
};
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

        let snapshot = Arc::new(IndexSnapshotService(Arc::new(ArenaIndexSnapshotProvider(
            Arc::clone(&arena),
        ))));
        let _ = ctx.provide(snapshot).map_err(|err| {
            std::io::Error::other(format!("Failed to provide IndexSnapshotService: {err}"))
        })?;

        let cache=ctx.try_service::<crate::core::HostPaths>().ok().map(|paths|paths.cache_dir.join("usn-v1"));
        let scan_arena = Arc::clone(&arena);
        let scan_events = Arc::clone(&events);
        let scan_reg = scan_registry.clone();
        let dispose_scan = bridge.register_typed(
            commands::FS_SCAN_DIRECTORY,
            move |req: ScanDirectoryRequest| {
                let arena = Arc::clone(&scan_arena);
                let events = Arc::clone(&scan_events);
                let registry = scan_reg.clone();
                let cache=cache.clone();
                async move { Ok(start_scan(req, arena, events, registry,cache)) }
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

        #[cfg(windows)]
        let dispose_windows_search = {
            let index = Arc::clone(&arena);
            bridge.register_typed(commands::FS_WINDOWS_SEARCH, move |req| {
                let index = Arc::clone(&index);
                async move {
                    tokio::task::spawn_blocking(move || search::windows_search(req, &index))
                        .await
                        .map_err(|err| format!("Windows Search worker: {err}"))?
                }
            })
        };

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

        let list_arena = Arc::clone(&arena);
        let dispose_list_children = bridge.register_typed(
            commands::FS_LIST_CHILDREN,
            move |req: ListChildrenRequest| {
                let arena = Arc::clone(&list_arena);
                async move {
                    tokio::task::spawn_blocking(move || {
                        let offset = req.offset.unwrap_or(0);
                        let limit = req.limit.unwrap_or(100).clamp(1, 500);
                        let include_hidden = req.include_hidden.unwrap_or(false);
                        let (entries, total_count, direct_folder_count, direct_file_count, total_recursive_count) = {
                            let guard = arena
                                .read()
                                .map_err(|_| "Index arena read lock poisoned".to_string())?;
                            // A single transfer/watcher event never constitutes a full listing.
                            // A project scan can omit build/temp directories and has no Windows attributes.
                            if !req.read_from_disk.unwrap_or(false) && !include_hidden && guard.has_scan(&req.parent_path) {
                                guard.list_direct_children(&req.parent_path, offset, limit, false)
                            } else {
                                drop(guard);
                                list_direct_children_from_disk(
                                    &req.parent_path,
                                    offset,
                                    limit,
                                    include_hidden,
                                )?
                            }
                        };
                        Ok::<ListChildrenResponse, String>(ListChildrenResponse {
                            parent_path: req.parent_path,
                            entries,
                            total_count,
                            direct_folder_count,
                            direct_file_count,
                            total_recursive_count,
                        })
                    })
                    .await
                    .map_err(|err| format!("List children worker join error: {err}"))?
                }
            },
        );

        let dispose_list_drives = bridge.register_typed(
            commands::FS_LIST_DRIVES,
            move |_req: serde_json::Value| async move {
                tokio::task::spawn_blocking(|| {
                    Ok::<ListDrivesResponse, String>(ListDrivesResponse {
                        drives: list_system_drives(),
                    })
                })
                .await
                .map_err(|err| format!("List drives worker join error: {err}"))?
            },
        );

        let cleanup_registry = scan_registry;
        let _ = ctx
            .effect_sync(move || {
                cleanup_registry.cancel_all();
                dispose_scan();
                dispose_cancel();
                dispose_query();
                #[cfg(windows)]
                dispose_windows_search();
                dispose_list_children();
                dispose_list_drives();
            })
            .map_err(|err| {
                std::io::Error::other(format!("Failed to register fs_indexer cleanup: {err}"))
            })?;

        Ok(())
    }
}

fn is_virtual_fs(fs: &str) -> bool {
    let lower = fs.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    const VIRTUAL_FS_MARKERS: &[&str] = &[
        "winfsp", "fuse", "dokan", "imdisk", "ramdisk", "rclone", "zpaq",
    ];
    VIRTUAL_FS_MARKERS.iter().any(|marker| lower.contains(marker))
}

#[cfg(any(windows, test))]
#[allow(dead_code)]
fn classify_drive_category(
    is_ramdisk: bool,
    is_network: bool,
    is_virtual_bus: bool,
    is_system_drive: bool,
    fs: &str,
) -> DriveCategory {
    if is_ramdisk || is_virtual_fs(fs) || (is_virtual_bus && !is_system_drive) {
        DriveCategory::Virtual
    } else if is_network {
        DriveCategory::Network
    } else {
        DriveCategory::Local
    }
}

#[cfg(any(windows, test))]
#[allow(dead_code)]
fn format_drive_label(
    letter: char,
    raw_label: &str,
    category: DriveCategory,
    removable: bool,
    optical: bool,
    ramdisk: bool,
) -> String {
    let trimmed = raw_label.trim();
    if !trimmed.is_empty() {
        return format!("{trimmed} ({letter}:)");
    }
    let fallback = match category {
        DriveCategory::Network => "网络驱动器",
        DriveCategory::Virtual if ramdisk => "虚拟磁盘",
        DriveCategory::Virtual => "虚拟驱动器",
        DriveCategory::Local if optical => "光盘驱动器",
        DriveCategory::Local if removable => "可移动磁盘",
        DriveCategory::Local => "本地磁盘",
    };
    format!("{fallback} ({letter}:)")
}

/// Enumerate available system drives with real volume names and Local / Network / Virtual categories.
pub fn list_system_drives() -> Vec<DriveEntry> {
    let mut drives = Vec::new();
    #[cfg(windows)]
    {
        let system_drive = std::env::var("SystemDrive")
            .ok()
            .and_then(|s| s.trim().chars().next())
            .map(|c| c.to_ascii_uppercase());

        for d in rf_win::drives::visible_drives() {
            let is_system = system_drive.is_some_and(|sys| sys == d.letter.to_ascii_uppercase());
            let is_ramdisk = d.kind == rf_win::drives::DriveKind::RamDisk;
            let is_network = d.kind == rf_win::drives::DriveKind::Network;
            let is_optical = d.kind == rf_win::drives::DriveKind::Optical;
            let is_removable = d.kind == rf_win::drives::DriveKind::Removable || d.external;
            let is_virtual_bus = if d.kind == rf_win::drives::DriveKind::Fixed
                && !is_system
                && !is_virtual_fs(&d.fs)
            {
                rf_win::drives::disk_info(&d.root).bus == Some(rf_win::drives::Bus::Virtual)
            } else {
                false
            };

            let kind = classify_drive_category(
                is_ramdisk,
                is_network,
                is_virtual_bus,
                is_system,
                &d.fs,
            );
            let label = format_drive_label(
                d.letter,
                &d.label,
                kind,
                is_removable,
                is_optical,
                is_ramdisk,
            );
            let fs = {
                let t = d.fs.trim();
                (!t.is_empty()).then(|| t.to_string())
            };

            drives.push(DriveEntry {
                name: format!("{}:", d.letter),
                path: d.root.to_string_lossy().into_owned(),
                label,
                kind,
                fs,
                removable: is_removable && kind == DriveCategory::Local,
            });
        }
    }
    #[cfg(not(windows))]
    {
        drives.push(DriveEntry {
            name: "/".to_string(),
            label: "根目录 (/)".to_string(),
            path: "/".to_string(),
            kind: DriveCategory::Local,
            fs: None,
            removable: false,
        });
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() && trimmed != "/" && std::path::Path::new(trimmed).exists() {
                drives.push(DriveEntry {
                    name: "主目录".to_string(),
                    label: format!("主目录 ({trimmed})"),
                    path: trimmed.to_string(),
                    kind: DriveCategory::Local,
                    fs: None,
                    removable: false,
                });
            }
        }
    }
    drives
}

#[cfg(test)]
mod drive_tests {
    use super::{DriveCategory, classify_drive_category, format_drive_label};

    #[test]
    fn classifies_local_network_and_virtual_drives() {
        assert_eq!(
            classify_drive_category(false, false, false, true, "NTFS"),
            DriveCategory::Local
        );
        // System drive in a VM should remain local even on a virtual bus
        assert_eq!(
            classify_drive_category(false, false, true, true, "NTFS"),
            DriveCategory::Local
        );
        // Secondary virtual bus / VHD / RAM disk / WinFsp / FUSE mounts are virtual
        assert_eq!(
            classify_drive_category(false, false, true, false, "NTFS"),
            DriveCategory::Virtual
        );
        assert_eq!(
            classify_drive_category(true, false, false, false, "FAT32"),
            DriveCategory::Virtual
        );
        assert_eq!(
            classify_drive_category(false, false, false, false, "WinFsp.Np"),
            DriveCategory::Virtual
        );
        assert_eq!(
            classify_drive_category(false, true, false, false, "FUSE-rclone"),
            DriveCategory::Virtual
        );
        // Standard SMB/NAS mapped drives are network
        assert_eq!(
            classify_drive_category(false, true, false, false, "NTFS"),
            DriveCategory::Network
        );
        assert_eq!(
            classify_drive_category(false, true, false, false, ""),
            DriveCategory::Network
        );
    }

    #[test]
    fn formats_real_volume_labels_and_chinese_fallbacks() {
        assert_eq!(
            format_drive_label('D', "工作资料", DriveCategory::Local, false, false, false),
            "工作资料 (D:)"
        );
        assert_eq!(
            format_drive_label('Z', r"media (\\nas)", DriveCategory::Network, false, false, false),
            r"media (\\nas) (Z:)"
        );
        assert_eq!(
            format_drive_label('C', "", DriveCategory::Local, false, false, false),
            "本地磁盘 (C:)"
        );
        assert_eq!(
            format_drive_label('E', "", DriveCategory::Local, true, false, false),
            "可移动磁盘 (E:)"
        );
        assert_eq!(
            format_drive_label('F', "", DriveCategory::Local, false, true, false),
            "光盘驱动器 (F:)"
        );
        assert_eq!(
            format_drive_label('Y', "", DriveCategory::Network, false, false, false),
            "网络驱动器 (Y:)"
        );
        assert_eq!(
            format_drive_label('R', "", DriveCategory::Virtual, false, false, true),
            "虚拟磁盘 (R:)"
        );
        assert_eq!(
            format_drive_label('V', "", DriveCategory::Virtual, false, false, false),
            "虚拟驱动器 (V:)"
        );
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
