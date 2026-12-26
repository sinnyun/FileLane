use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};
use sha2::{Digest, Sha256};

use crate::core::{EventBus, IndexUpdateService};
use crate::shared::domain::{CanvasItemKind, FsChangeEvent, FsChangeKind, IndexedEntrySummary};
use crate::shared::protocol::{FsItemsChangedPayload, events};

/// Debounce window required by the FileLane architecture contract.
pub const DEBOUNCE_DURATION: Duration = Duration::from_millis(300);

/// Create and start a 300ms debounced recursive watcher for `root_path`.
///
/// Dropping the returned [`Debouncer`] stops watching cleanly.
pub fn create_debouncer(
    root_path: String,
    events: Arc<EventBus>,
    index_updater: Option<Arc<IndexUpdateService>>,
) -> Result<Debouncer<RecommendedWatcher>, String> {
    let root_for_handler = root_path.clone();

    let mut debouncer = new_debouncer(DEBOUNCE_DURATION, move |res: DebounceEventResult| {
        handle_debounced_result(&root_for_handler, res, &events, index_updater.as_deref());
    })
    .map_err(|err| format!("Failed to create debouncer for '{root_path}': {err}"))?;

    debouncer
        .watcher()
        .watch(Path::new(&root_path), RecursiveMode::Recursive)
        .map_err(|err| format!("Failed to watch directory '{root_path}': {err}"))?;

    Ok(debouncer)
}

fn is_ignored_watch_path(path: &Path) -> bool {
    path.components().any(|comp| {
        let name = comp.as_os_str().to_string_lossy().to_ascii_lowercase();
        matches!(
            name.as_str(),
            ".filelane" | ".lane" | ".git" | "node_modules" | ".ds_store" | "thumbs.db" | "desktop.ini"
        )
    })
}

fn handle_debounced_result(
    root_path: &str,
    result: DebounceEventResult,
    events: &EventBus,
    index_updater: Option<&IndexUpdateService>,
) {
    match result {
        Ok(DebouncedEventBatch::Events(batch)) => {
            let mut seen = HashSet::<PathBuf>::new();
            let mut changes = Vec::new();

            for event in batch {
                if is_ignored_watch_path(&event.path) {
                    continue;
                }
                if seen.insert(event.path.clone()) {
                    changes.push(classify_change(&event.path));
                }
            }

            if changes.is_empty() {
                return;
            }

            if let Some(updater) = index_updater {
                updater.0.apply_fs_changes(root_path, &changes);
            }

            events.emit(
                events::FS_ITEMS_CHANGED,
                &FsItemsChangedPayload {
                    root_path: root_path.to_string(),
                    changes,
                    rescan_required: false,
                },
            );
        }
        Ok(DebouncedEventBatch::Rescan) => {
            events.emit(
                events::FS_ITEMS_CHANGED,
                &FsItemsChangedPayload {
                    root_path: root_path.to_string(),
                    changes: Vec::new(),
                    rescan_required: true,
                },
            );
        }
        Ok(_) => {}
        Err(err) => {
            tracing::warn!(root_path = %root_path, error = %err, "filesystem watcher error");
        }
    }
}

fn classify_change(path: &Path) -> FsChangeEvent {
    let normalized = path.to_string_lossy().replace('\\', "/");

    match std::fs::metadata(path) {
        Ok(meta) => {
            let is_dir = meta.is_dir();
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
                .unwrap_or(0);
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| normalized.clone());
            let (kind, mime_type) = classify_entry(path, is_dir);
            let entry = IndexedEntrySummary {
                id: stable_entry_id(&normalized),
                name,
                path: normalized.clone(),
                kind,
                size: if is_dir { 0 } else { meta.len() },
                mtime_ms,
                mime_type,
            };

            FsChangeEvent {
                kind: FsChangeKind::Modified,
                path: normalized,
                entry: Some(entry),
            }
        }
        Err(_) => FsChangeEvent {
            kind: FsChangeKind::Removed,
            path: normalized,
            entry: None,
        },
    }
}

fn stable_entry_id(normalized_path: &str) -> String {
    let digest = Sha256::digest(normalized_path.as_bytes());
    let mut hex = String::with_capacity(24);
    for byte in &digest[..12] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn classify_entry(path: &Path, is_dir: bool) -> (CanvasItemKind, Option<String>) {
    if is_dir {
        return (CanvasItemKind::Folder, None);
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());

    match ext.as_deref() {
        Some("jpg" | "jpeg") => (CanvasItemKind::Image, Some("image/jpeg".to_string())),
        Some("png") => (CanvasItemKind::Image, Some("image/png".to_string())),
        Some("webp") => (CanvasItemKind::Image, Some("image/webp".to_string())),
        Some("gif") => (CanvasItemKind::Image, Some("image/gif".to_string())),
        Some("bmp") => (CanvasItemKind::Image, Some("image/bmp".to_string())),
        Some("ico") => (CanvasItemKind::Image, Some("image/x-icon".to_string())),
        Some("svg") => (CanvasItemKind::Image, Some("image/svg+xml".to_string())),
        Some("avif") => (CanvasItemKind::Image, Some("image/avif".to_string())),
        Some("tif" | "tiff") => (CanvasItemKind::Image, Some("image/tiff".to_string())),
        Some("zip") => (CanvasItemKind::Archive, Some("application/zip".to_string())),
        Some("7z") => (
            CanvasItemKind::Archive,
            Some("application/x-7z-compressed".to_string()),
        ),
        Some("rar") => (
            CanvasItemKind::Archive,
            Some("application/vnd.rar".to_string()),
        ),
        Some("pdf") => (CanvasItemKind::File, Some("application/pdf".to_string())),
        Some("json") => (CanvasItemKind::File, Some("application/json".to_string())),
        Some("md") => (CanvasItemKind::File, Some("text/markdown".to_string())),
        Some("txt" | "log" | "csv") => (CanvasItemKind::File, Some("text/plain".to_string())),
        _ => (CanvasItemKind::File, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_internal_filelane_and_lane_paths_case_insensitively() {
        assert!(is_ignored_watch_path(Path::new(
            "D:/Proj/.filelane/thumbnails/sub/poster.png.12345678.lod1.png"
        )));
        assert!(is_ignored_watch_path(Path::new(
            "D:/Proj/.FileLane/project.json"
        )));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/.lane/state.json")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/Thumbs.db")));
        assert!(!is_ignored_watch_path(Path::new("D:/Proj/design/poster.psd")));
    }
}

