use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use crate::core::EventBus;
use crate::core::fs_walk::{WalkPolicy, walk_streaming};
use crate::shared::protocol::{
    FsChunkReadyPayload, FsScanCompletePayload, ScanDirectoryRequest, ScanDirectoryResponse,
    events,
};

use super::arena::{RawScannedEntry, SharedIndexArena};

pub const DEFAULT_INITIAL_WINDOW_LIMIT: usize = 500;
pub const DEFAULT_MAX_CHUNK_SIZE: usize = 200;
pub const STREAM_FLUSH_INTERVAL: Duration = Duration::from_millis(50);

// Scan IDs travel across IPC and can outlive an enabled plugin instance.
// Share the sequence across registry generations, not cancellation state.
static NEXT_SCAN_ID: AtomicU64 = AtomicU64::new(0);

/// Tracks active directory scans and their cooperative cancellation flags.
#[derive(Clone, Default)]
pub struct ScanRegistry {
    tasks: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl ScanRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn allocate(&self) -> (String, Arc<AtomicBool>) {
        let id = NEXT_SCAN_ID.fetch_add(1, Ordering::Relaxed) + 1;
        let task_id = format!("scan-{id}");
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.tasks.lock() {
            map.insert(task_id.clone(), Arc::clone(&flag));
        }
        (task_id, flag)
    }

    pub fn cancel(&self, task_id: &str) -> bool {
        if let Ok(map) = self.tasks.lock()
            && let Some(flag) = map.get(task_id)
        {
            flag.store(true, Ordering::Relaxed);
            return true;
        }
        false
    }

    pub fn cancel_all(&self) {
        if let Ok(mut map) = self.tasks.lock() {
            for flag in map.values() {
                flag.store(true, Ordering::Relaxed);
            }
            map.clear();
        }
    }

    fn finish(&self, task_id: &str) {
        if let Ok(mut map) = self.tasks.lock() {
            map.remove(task_id);
        }
    }
}

/// Start a non-blocking streaming directory scan on a background thread pool.
///
/// Always returns immediately (< 1ms) with `{ taskId, rootPath }`; discovered
/// entries are indexed 100% into `arena` and streamed via `fs:chunk-ready`
/// and `fs:scan-complete`.
pub fn start_scan(
    req: ScanDirectoryRequest,
    arena: SharedIndexArena,
    events: Arc<EventBus>,
    registry: ScanRegistry,
    cache:Option<PathBuf>,
) -> ScanDirectoryResponse {
    let (task_id, cancel_flag) = registry.allocate();
    let root_path = req.root_path;
    let initial_window_limit = req
        .initial_window_limit
        .unwrap_or(DEFAULT_INITIAL_WINDOW_LIMIT);
    let max_chunk_size = req
        .max_chunk_size
        .unwrap_or(DEFAULT_MAX_CHUNK_SIZE)
        .max(1);

    let response = ScanDirectoryResponse {
        task_id: task_id.clone(),
        root_path: root_path.clone(),
    };

    tokio::task::spawn_blocking(move || {
        run_scan_blocking(
            task_id,
            root_path,
            req.excluded_dirs,
            initial_window_limit,
            max_chunk_size,
            arena,
            events,
            registry,
            cancel_flag,cache,
        );
    });

    response
}

#[allow(clippy::too_many_arguments)]
fn run_scan_blocking(
    task_id: String,
    root_path: String,
    excluded_dirs: Vec<String>,
    initial_window_limit: usize,
    max_chunk_size: usize,
    arena: SharedIndexArena,
    events: Arc<EventBus>,
    registry: ScanRegistry,
    cancel_flag: Arc<AtomicBool>,
    cache:Option<PathBuf>,
) {
    let started = Instant::now();
    let root = PathBuf::from(&root_path);

    if !root.exists() {
        registry.finish(&task_id);
        events.emit(
            events::FS_SCAN_COMPLETE,
            &FsScanCompletePayload {
                task_id,
                root_path,
                total_indexed: 0,
                emitted_count: 0,
                elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                cancelled: false,
            },
        );
        return;
    }

    if let Ok(mut guard) = arena.write() {
        guard.clear_root(&root);
    }

    let (tx, rx) = mpsc::channel::<RawScannedEntry>();
    let walker_root = root.clone();
    let walker_cancel = Arc::clone(&cancel_flag);

    let walker_handle = std::thread::spawn(move || {
        #[cfg(windows)]
        if excluded_dirs.is_empty() && let Some(dir)=cache && super::incremental::stream(&walker_root,&dir,&walker_cancel,&tx){return}
        #[cfg(not(windows))]
        let _=cache;
        walk_streaming(
            &walker_root,
            WalkPolicy { excluded_dirs, ..WalkPolicy::workspace_index() },
            walker_cancel,
            move |entry| {
                let raw = RawScannedEntry {
                    path: entry.path,
                    is_dir: entry.is_dir,
                    size: entry.size,
                    mtime_ms: entry.mtime_ms,
                };
                tx.send(raw).is_ok()
            },
        );
    });

    let mut total_indexed = 0usize;
    let mut emitted_count = 0usize;
    let mut window_truncated = false;
    let mut pending_raw: Vec<RawScannedEntry> = Vec::with_capacity(max_chunk_size);
    let mut last_flush = Instant::now();

    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }

        let remaining_timeout = STREAM_FLUSH_INTERVAL.saturating_sub(last_flush.elapsed());
        match rx.recv_timeout(remaining_timeout) {
            Ok(item) => {
                pending_raw.push(item);
                // Drain any additional immediately queued items up to chunk size.
                while pending_raw.len() < max_chunk_size {
                    match rx.try_recv() {
                        Ok(next) => pending_raw.push(next),
                        Err(_) => break,
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if !pending_raw.is_empty() {
                    flush_batch(
                        &pending_raw,
                        &arena,
                        &events,
                        &task_id,
                        &root_path,
                        initial_window_limit,
                        &mut total_indexed,
                        &mut emitted_count,
                        &mut window_truncated,
                    );
                    pending_raw.clear();
                }
                break;
            }
        }

        let should_flush = !pending_raw.is_empty()
            && (pending_raw.len() >= max_chunk_size
                || last_flush.elapsed() >= STREAM_FLUSH_INTERVAL);
        if should_flush {
            flush_batch(
                &pending_raw,
                &arena,
                &events,
                &task_id,
                &root_path,
                initial_window_limit,
                &mut total_indexed,
                &mut emitted_count,
                &mut window_truncated,
            );
            pending_raw.clear();
            last_flush = Instant::now();
        }
    }

    let cancelled = cancel_flag.load(Ordering::Relaxed);
    drop(rx);
    if walker_handle.join().is_ok() && !cancelled && let Ok(mut guard) = arena.write() {
        guard.finish_scan(&root_path);
    }
    registry.finish(&task_id);

    events.emit(
        events::FS_SCAN_COMPLETE,
        &FsScanCompletePayload {
            task_id,
            root_path,
            total_indexed,
            emitted_count,
            elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            cancelled,
        },
    );
}

#[allow(clippy::too_many_arguments)]
fn flush_batch(
    batch: &[RawScannedEntry],
    arena: &SharedIndexArena,
    events: &EventBus,
    task_id: &str,
    root_path: &str,
    initial_window_limit: usize,
    total_indexed: &mut usize,
    emitted_count: &mut usize,
    window_truncated: &mut bool,
) {
    let summaries = match arena.write() {
        Ok(mut guard) => guard.insert_batch(batch.iter().cloned()),
        Err(_) => {
            tracing::error!("index arena write lock poisoned during scan flush");
            return;
        }
    };

    *total_indexed += summaries.len();

    if *emitted_count >= initial_window_limit {
        *window_truncated = true;
        return;
    }

    let remaining = initial_window_limit.saturating_sub(*emitted_count);
    let take_count = summaries.len().min(remaining);
    let overflowed = summaries.len() > remaining;
    let slice = summaries.into_iter().take(take_count).collect::<Vec<_>>();
    *emitted_count += slice.len();

    if overflowed || *emitted_count >= initial_window_limit {
        *window_truncated = true;
    }

    if !slice.is_empty() {
        events.emit(
            events::FS_CHUNK_READY,
            &FsChunkReadyPayload {
                task_id: task_id.to_string(),
                root_path: root_path.to_string(),
                entries: slice,
                total_indexed: *total_indexed,
                window_truncated: *window_truncated,
            },
        );
    }
}


#[cfg(test)]
mod task_identity_tests {
    use super::*;

    #[test]
    fn scan_ids_do_not_repeat_across_plugin_registry_generations() {
        let old = ScanRegistry::new();
        let (old_id, old_flag) = old.allocate();
        let new = ScanRegistry::new();
        let (new_id, new_flag) = new.allocate();
        assert_ne!(old_id, new_id);
        assert!(!new.cancel(&old_id));
        assert!(!old.cancel(&new_id));
        assert!(old.cancel(&old_id));
        assert!(old_flag.load(Ordering::Relaxed));
        assert!(!new_flag.load(Ordering::Relaxed));
        new.finish(&new_id);
        assert!(!new.cancel(&new_id));
    }
}
