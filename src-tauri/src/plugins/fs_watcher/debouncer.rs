use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, UNIX_EPOCH};

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};
use sha2::{Digest, Sha256};

use crate::core::{EventBus, IndexUpdateService, preview, thumb_revision::SourceRevision};
use crate::shared::domain::{FsChangeEvent, FsChangeKind, IndexedEntrySummary};
use crate::shared::protocol::{FsItemsChangedPayload, events};

/// Debounce window required by the FileLane architecture contract.
pub const DEBOUNCE_DURATION: Duration = Duration::from_millis(300);

/// Polling interval used by the write-settling worker to confirm that large
/// files have finished saving before emitting `fs:items-changed`.
const SETTLE_POLL_INTERVAL: Duration = Duration::from_millis(200);

/// Minimum quiet period (stable size + mtime and no active writer) before a
/// modified regular file is emitted to the frontend.
const FILE_QUIET_DURATION: Duration = Duration::from_millis(350);

/// Safety valve for applications that keep a write handle open permanently
/// while an edited document sits idle: if size and mtime have been completely
/// unchanged for this duration, emit once anyway.
const BUSY_IDLE_EMIT_DURATION: Duration = Duration::from_millis(1800);

/// Suppress duplicate observations of the same settled source revision.
const DUPLICATE_SUPPRESS_WINDOW: Duration = Duration::from_secs(2);
const MAX_EMITTED_CACHE: usize = 4096;

/// Handle owning both the OS filesystem debouncer and the write-settling worker.
/// Dropping this handle cleanly stops watching and joins the settler thread.
pub struct WatchedDirectory {
    _debouncer: Debouncer<RecommendedWatcher>,
    settler: Arc<SettlerState>,
    worker: Option<JoinHandle<()>>,
}

impl Drop for WatchedDirectory {
    fn drop(&mut self) {
        self.settler.shutdown();
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Debug, Clone)]
struct PendingFile {
    size: u64,
    mtime_ms: u64,
    last_event: Instant,
    last_meta_change: Instant,
}

#[derive(Debug, Default)]
struct SettlerInner {
    pending: HashMap<PathBuf, PendingFile>,
    last_emitted: HashMap<PathBuf, (SourceRevision, Instant)>,
    shutdown: bool,
}

struct SettlerState {
    inner: Mutex<SettlerInner>,
    condvar: Condvar,
}

impl SettlerState {
    fn new() -> Self {
        Self {
            inner: Mutex::new(SettlerInner::default()),
            condvar: Condvar::new(),
        }
    }

    fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.shutdown = true;
            guard.pending.clear();
            self.condvar.notify_all();
        }
    }

    fn track_file(&self, path: PathBuf, size: u64, mtime_ms: u64, now: Instant) {
        if let Ok(mut guard) = self.inner.lock() {
            if guard.shutdown {
                return;
            }
            if let Some(existing) = guard.pending.get_mut(&path) {
                existing.last_event = now;
                if existing.size != size || existing.mtime_ms != mtime_ms {
                    existing.size = size;
                    existing.mtime_ms = mtime_ms;
                    existing.last_meta_change = now;
                }
            } else {
                // Size and millisecond mtime alone are not write identity (e.g.
                // replace preserving timestamp). Deduplicate after settling.
                guard.pending.insert(
                    path,
                    PendingFile {
                        size,
                        mtime_ms,
                        last_event: now,
                        last_meta_change: now,
                    },
                );
            }
            self.condvar.notify_all();
        }
    }

    fn forget_path(&self, path: &Path) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.pending.remove(path);
            guard.last_emitted.remove(path);
        }
    }

    fn record_emitted(guard: &mut SettlerInner, path: PathBuf, revision: SourceRevision, now: Instant) {
        if guard.last_emitted.len() >= MAX_EMITTED_CACHE {
            guard
                .last_emitted
                .retain(|_, (_, at)| now.saturating_duration_since(*at) < DUPLICATE_SUPPRESS_WINDOW);
            if guard.last_emitted.len() >= MAX_EMITTED_CACHE {
                guard.last_emitted.clear();
            }
        }
        guard.last_emitted.insert(path, (revision, now));
    }

    fn drain_settled(&self, now: Instant) -> Vec<FsChangeEvent> {
        let candidates: Vec<(PathBuf, PendingFile)> = {
            let Ok(guard) = self.inner.lock() else {
                return Vec::new();
            };
            if guard.pending.is_empty() {
                return Vec::new();
            }
            guard
                .pending
                .iter()
                .map(|(p, entry)| (p.clone(), entry.clone()))
                .collect()
        };

        let mut ready = Vec::new();
        let mut removed_paths = Vec::new();
        let mut updated_meta = Vec::new();
        let mut settled_records = Vec::new();

        for (path, tracked) in candidates {
            match std::fs::metadata(&path) {
                Ok(meta) => {
                    let is_dir = meta.is_dir();
                    if is_dir {
                        ready.push(build_entry_change(&path, &meta));
                        removed_paths.push(path);
                        continue;
                    }
                    let size = meta.len();
                    let mtime_ms = meta_mtime_ms(&meta);
                    if size != tracked.size || mtime_ms != tracked.mtime_ms {
                        // Still actively changing — reset stability timer.
                        updated_meta.push((path, size, mtime_ms));
                        continue;
                    }

                    let busy = is_file_busy_for_write(&path);
                    let quiet_since_event = now.saturating_duration_since(tracked.last_event);
                    let quiet_since_meta = now.saturating_duration_since(tracked.last_meta_change);
                    let ready_to_emit = if busy {
                        quiet_since_event >= BUSY_IDLE_EMIT_DURATION
                            && quiet_since_meta >= BUSY_IDLE_EMIT_DURATION
                    } else {
                        quiet_since_event >= FILE_QUIET_DURATION
                            && quiet_since_meta >= FILE_QUIET_DURATION
                    };

                    if ready_to_emit {
                        // One metadata-only attribute query per *settled* candidate:
                        // never read source bytes or probe revisions in the hot callback.
                        let revision = SourceRevision::read(&path);
                        let change = build_entry_change(&path, &meta);
                        settled_records.push((path, size, mtime_ms, tracked.last_event, revision, change));
                    }
                }
                Err(_) => {
                    // File disappeared before settling (e.g. short-lived temp or deleted file).
                    ready.push(FsChangeEvent {
                        kind: FsChangeKind::Removed,
                        path: normalize_path(&path),
                        entry: None,
                    });
                    removed_paths.push(path);
                }
            }
        }

        if let Ok(mut guard) = self.inner.lock() {
            for (path, size, mtime_ms) in updated_meta {
                if let Some(entry) = guard.pending.get_mut(&path) {
                    entry.size = size;
                    entry.mtime_ms = mtime_ms;
                    entry.last_meta_change = now;
                }
            }
            for path in removed_paths {
                guard.pending.remove(&path);
                guard.last_emitted.remove(&path);
            }
            for (path, size, mtime_ms, last_event, revision, change) in settled_records {
                if let Some(entry) = guard.pending.get(&path)
                    && entry.size == size
                    && entry.mtime_ms == mtime_ms
                    && entry.last_event == last_event
                {
                    guard.pending.remove(&path);
                    let duplicate = revision.is_some_and(|rev| guard.last_emitted.get(&path)
                        .is_some_and(|&(old, at)| old == rev && now.saturating_duration_since(at) < DUPLICATE_SUPPRESS_WINDOW));
                    if !duplicate {
                        ready.push(change);
                        if let Some(rev) = revision {
                            Self::record_emitted(&mut guard, path, rev, now);
                        }
                    }
                }
            }
        }

        ready
    }
}

/// Create and start a 300ms debounced + write-settling recursive watcher for `root_path`.
///
/// Dropping the returned [`WatchedDirectory`] stops watching cleanly.
pub fn create_debouncer(
    root_path: String,
    recursive: bool,
    events: Arc<EventBus>,
    index_updater: Option<Arc<IndexUpdateService>>,
) -> Result<WatchedDirectory, String> {
    let settler = Arc::new(SettlerState::new());

    let worker_settler = Arc::clone(&settler);
    let worker_root = root_path.clone();
    let worker_events = Arc::clone(&events);
    let worker_updater = index_updater.clone();
    let worker = std::thread::Builder::new()
        .name("filelane-fs-settler".to_string())
        .spawn(move || {
            run_settler_loop(worker_settler, &worker_root, &worker_events, worker_updater.as_deref());
        })
        .map_err(|err| format!("Failed to spawn fs settler thread for '{root_path}': {err}"))?;

    let handler_root = root_path.clone();
    let handler_settler = Arc::clone(&settler);
    let mut debouncer = new_debouncer(DEBOUNCE_DURATION, move |res: DebounceEventResult| {
        handle_debounced_result(
            &handler_root,
            recursive,
            res,
            &events,
            index_updater.as_deref(),
            &handler_settler,
        );
    })
    .map_err(|err| {
        settler.shutdown();
        format!("Failed to create debouncer for '{root_path}': {err}")
    })?;

    if let Err(err) = debouncer
        .watcher()
        .watch(Path::new(&root_path), if recursive { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive })
    {
        settler.shutdown();
        let _ = worker.join();
        return Err(format!("Failed to watch directory '{root_path}': {err}"));
    }

    Ok(WatchedDirectory {
        _debouncer: debouncer,
        settler,
        worker: Some(worker),
    })
}

fn run_settler_loop(
    settler: Arc<SettlerState>,
    root_path: &str,
    events: &EventBus,
    index_updater: Option<&IndexUpdateService>,
) {
    loop {
        {
            let Ok(mut guard) = settler.inner.lock() else {
                break;
            };
            while guard.pending.is_empty() && !guard.shutdown {
                guard = match settler.condvar.wait(guard) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
            if guard.shutdown {
                break;
            }
            let (next_guard, _) = match settler.condvar.wait_timeout(guard, SETTLE_POLL_INTERVAL) {
                Ok(pair) => pair,
                Err(_) => return,
            };
            if next_guard.shutdown {
                break;
            }
        }

        let settled = settler.drain_settled(Instant::now());
        if !settled.is_empty() {
            emit_changes(root_path, settled, events, index_updater);
        }
    }
}

fn emit_changes(
    root_path: &str,
    changes: Vec<FsChangeEvent>,
    events: &EventBus,
    index_updater: Option<&IndexUpdateService>,
) {
    if changes.is_empty() {
        return;
    }
    for change in &changes {
        preview::notify_shell_item_changed(Path::new(&change.path));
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

fn is_ignored_watch_path(path: &Path) -> bool {
    if path.components().any(|comp| {
        let name = comp.as_os_str().to_string_lossy().to_ascii_lowercase();
        matches!(
            name.as_str(),
            ".filelane" | ".lane" | ".git" | "node_modules" | ".ds_store" | "thumbs.db" | "desktop.ini"
        )
    }) {
        return true;
    }

    if let Some(file_name) = path.file_name().and_then(|n| n.to_str()) {
        let lower = file_name.to_ascii_lowercase();
        if lower.starts_with("~$")
            || lower.starts_with(".~")
            || lower.starts_with(".#")
            || lower.ends_with('~')
        {
            return true;
        }
    }

    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        let lower = ext.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "tmp"
                | "temp"
                | "part"
                | "crdownload"
                | "partial"
                | "filepart"
                | "opdownload"
                | "swp"
                | "swo"
        ) {
            return true;
        }
    }

    false
}

fn handle_debounced_result(
    root_path: &str,
    recursive: bool,
    result: DebounceEventResult,
    events: &EventBus,
    index_updater: Option<&IndexUpdateService>,
    settler: &SettlerState,
) {
    match result {
        Ok(DebouncedEventBatch::Events(batch)) => {
            let now = Instant::now();
            let mut seen = HashSet::<PathBuf>::new();
            let mut immediate_changes = Vec::new();

            for event in batch {
                if is_ignored_watch_path(&event.path) {
                    continue;
                }
                if !seen.insert(event.path.clone()) {
                    continue;
                }
                match std::fs::metadata(&event.path) {
                    Ok(meta) if meta.is_dir() => {
                        immediate_changes.push(build_entry_change(&event.path, &meta));
                    }
                    Ok(meta) => {
                        let size = meta.len();
                        let mtime_ms = meta_mtime_ms(&meta);
                        settler.track_file(event.path, size, mtime_ms, now);
                    }
                    Err(_) => {
                        settler.forget_path(&event.path);
                        immediate_changes.push(FsChangeEvent {
                            kind: FsChangeKind::Removed,
                            path: normalize_path(&event.path),
                            entry: None,
                        });
                    }
                }
            }

            if !immediate_changes.is_empty() {
                emit_changes(root_path, immediate_changes, events, index_updater);
            }
        }
        Ok(DebouncedEventBatch::Rescan) => {
            if let Some(updater) = index_updater {
                updater.0.invalidate_listings(root_path, recursive);
            }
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

fn normalize_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn meta_mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn build_entry_change(path: &Path, meta: &std::fs::Metadata) -> FsChangeEvent {
    let normalized = normalize_path(path);
    // A summary has no visibility flags. Ask each browser to reconcile with its own filter.
    #[cfg(windows)]
    let hidden = crate::core::fs_walk::hidden_for_browsing(meta);
    #[cfg(not(windows))]
    let hidden = path.file_name().is_some_and(|name| name.to_string_lossy().starts_with('.'));
    if hidden {
        return FsChangeEvent { kind: FsChangeKind::Modified, path: normalized, entry: None };
    }
    let is_dir = meta.is_dir();
    let mtime_ms = meta_mtime_ms(meta);
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| normalized.clone());
    let (kind, mime_type) = preview::classify_entry(path, is_dir);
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

#[cfg(windows)]
fn is_file_busy_for_write(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const ERROR_SHARING_VIOLATION: i32 = 32;
    const ERROR_LOCK_VIOLATION: i32 = 33;

    match std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
    {
        Ok(_) => false,
        Err(err) => matches!(
            err.raw_os_error(),
            Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
        ),
    }
}

#[cfg(not(windows))]
fn is_file_busy_for_write(_path: &Path) -> bool {
    false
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::domain::CanvasItemKind;

    #[test]
    fn ignores_internal_and_transient_save_paths_case_insensitively() {
        assert!(is_ignored_watch_path(Path::new(
            "D:/Proj/.filelane/thumbnails/sub/poster.png.12345678.lod1.png"
        )));
        assert!(is_ignored_watch_path(Path::new(
            "D:/Proj/.FileLane/project.json"
        )));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/.lane/state.json")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/Thumbs.db")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/psAB12.tmp")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/poster.psd.TMP")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/~$poster.psd")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/poster.psd~")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/export.crdownload")));
        assert!(is_ignored_watch_path(Path::new("D:/Proj/render.part")));
        assert!(!is_ignored_watch_path(Path::new("D:/Proj/design/poster.psd")));
        assert!(!is_ignored_watch_path(Path::new("D:/Proj/design/hero.png")));
    }

    #[cfg(windows)]
    #[test]
    fn classifies_design_and_psd_files_as_images_matching_indexer() {
        let dir = tempfile::tempdir().unwrap();
        let psd = dir.path().join("poster.psd");
        std::fs::write(&psd, b"8BPS").unwrap();
        let meta = std::fs::metadata(&psd).unwrap();
        let change = build_entry_change(&psd, &meta);
        let entry = change.entry.expect("entry summary");
        assert_eq!(entry.kind, CanvasItemKind::Image);
        assert_eq!(entry.mime_type.as_deref(), Some("image/vnd.adobe.photoshop"));
    }

    #[test]
    fn same_length_save_with_original_mtime_is_not_lost_inside_duplicate_window() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("same-size.png");
        std::fs::write(&file, b"red").unwrap();
        let original = std::fs::metadata(&file).unwrap();
        let modified = original.modified().unwrap();
        let mtime_ms = meta_mtime_ms(&original);
        let t0 = Instant::now();
        let settler = SettlerState::new();
        settler.track_file(file.clone(), 3, mtime_ms, t0);
        assert_eq!(settler.drain_settled(t0 + Duration::from_millis(400)).len(), 1);
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&file, b"new").unwrap();
        std::fs::OpenOptions::new().write(true).open(&file).unwrap().set_modified(modified).unwrap();
        let meta = std::fs::metadata(&file).unwrap();
        assert_eq!((meta.len(), meta_mtime_ms(&meta)), (3, mtime_ms));
        settler.track_file(file.clone(), 3, mtime_ms, t0 + Duration::from_millis(450));
        assert_eq!(settler.drain_settled(t0 + Duration::from_millis(850)).len(), 1);
        settler.track_file(file, 3, mtime_ms, t0 + Duration::from_millis(900));
        assert!(settler.drain_settled(t0 + Duration::from_millis(1300)).is_empty());
    }

    #[test]
    fn settler_waits_for_write_quiet_and_suppresses_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("large.psd");
        std::fs::write(&file, vec![1u8; 64]).unwrap();
        let meta1 = std::fs::metadata(&file).unwrap();

        let settler = SettlerState::new();
        let t0 = Instant::now();
        settler.track_file(file.clone(), meta1.len(), meta_mtime_ms(&meta1), t0);

        // Before quiet window elapses, nothing is emitted.
        assert!(settler.drain_settled(t0 + Duration::from_millis(100)).is_empty());

        // File keeps growing mid-save: settler resets stability window instead of emitting.
        std::fs::write(&file, vec![2u8; 128]).unwrap();
        assert!(settler.drain_settled(t0 + Duration::from_millis(400)).is_empty());

        // After writes finish and quiet window passes, emits exactly once with final size.
        let ready = settler.drain_settled(t0 + Duration::from_millis(800));
        assert_eq!(ready.len(), 1);
        assert_eq!(ready[0].entry.as_ref().unwrap().size, 128);

        // Immediate duplicate notification with identical (size, mtime) is suppressed.
        let meta2 = std::fs::metadata(&file).unwrap();
        settler.track_file(
            file.clone(),
            meta2.len(),
            meta_mtime_ms(&meta2),
            t0 + Duration::from_millis(850),
        );
        assert!(settler.drain_settled(t0 + Duration::from_millis(1300)).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn settler_defers_while_file_is_open_for_write() {
        use std::io::Write;
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("saving.psd");
        let mut handle = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .share_mode(0x1) // FILE_SHARE_READ (typical app write handle)
            .open(&file)
            .unwrap();
        handle.write_all(b"partial").unwrap();
        handle.flush().unwrap();

        assert!(is_file_busy_for_write(&file));

        let meta = std::fs::metadata(&file).unwrap();
        let settler = SettlerState::new();
        let t0 = Instant::now();
        settler.track_file(file.clone(), meta.len(), meta_mtime_ms(&meta), t0);

        // Still held open for writing at +500ms -> must NOT emit prematurely.
        assert!(settler.drain_settled(t0 + Duration::from_millis(500)).is_empty());

        // Release write handle -> emits once quiet window elapses.
        drop(handle);
        assert!(!is_file_busy_for_write(&file));
        let ready = settler.drain_settled(t0 + Duration::from_millis(550));
        assert_eq!(ready.len(), 1);
    }
}
