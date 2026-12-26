use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use ignore::{WalkBuilder, WalkState};

use crate::core::EventBus;
use crate::shared::protocol::{
    FsChunkReadyPayload, FsScanCompletePayload, ScanDirectoryRequest, ScanDirectoryResponse,
    events,
};

use super::arena::{
    RawScannedEntry, SharedIndexArena, is_ignored_entry_name, system_time_to_ms,
};

pub const DEFAULT_INITIAL_WINDOW_LIMIT: usize = 500;
pub const DEFAULT_MAX_CHUNK_SIZE: usize = 200;
pub const STREAM_FLUSH_INTERVAL: Duration = Duration::from_millis(50);

/// Tracks active directory scans and their cooperative cancellation flags.
#[derive(Clone, Default)]
pub struct ScanRegistry {
    tasks: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    seq: Arc<AtomicU64>,
}

impl ScanRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn allocate(&self) -> (String, Arc<AtomicBool>) {
        let id = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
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
            initial_window_limit,
            max_chunk_size,
            arena,
            events,
            registry,
            cancel_flag,
        );
    });

    response
}

#[allow(clippy::too_many_arguments)]
fn run_scan_blocking(
    task_id: String,
    root_path: String,
    initial_window_limit: usize,
    max_chunk_size: usize,
    arena: SharedIndexArena,
    events: Arc<EventBus>,
    registry: ScanRegistry,
    cancel_flag: Arc<AtomicBool>,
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
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);

        let walker = WalkBuilder::new(&walker_root)
            .hidden(false)
            .ignore(false)
            .git_ignore(false)
            .filter_entry(|entry| {
                if entry.depth() == 0 {
                    return true;
                }
                let name = entry.file_name().to_string_lossy();
                !is_ignored_entry_name(&name)
            })
            .threads(threads)
            .build_parallel();

        walker.run(|| {
            let tx = tx.clone();
            let cancel = Arc::clone(&walker_cancel);
            Box::new(move |result| {
                if cancel.load(Ordering::Relaxed) {
                    return WalkState::Quit;
                }
                let Ok(entry) = result else {
                    return WalkState::Continue;
                };
                if entry.depth() == 0 {
                    return WalkState::Continue;
                }

                let is_dir = entry.file_type().is_some_and(|ft| ft.is_dir());
                let (size, mtime_ms) = match entry.metadata() {
                    Ok(meta) => (
                        if is_dir { 0 } else { meta.len() },
                        meta.modified().map(system_time_to_ms).unwrap_or(0),
                    ),
                    Err(_) => (0, 0),
                };

                let raw = RawScannedEntry {
                    path: entry.into_path(),
                    is_dir,
                    size,
                    mtime_ms,
                };
                if tx.send(raw).is_err() {
                    return WalkState::Quit;
                }
                WalkState::Continue
            })
        });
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
