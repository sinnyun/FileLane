use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cordis::Context;
use image::ImageFormat;

use crate::core::{ArchiveStreamService, EventBus};
use crate::shared::domain::ThumbReadyItem;
use crate::shared::protocol::{ThumbBatchReadyPayload, events};

use super::cache;
use super::priority_queue::{PriorityThumbQueue, ThumbJob};

const MAX_WORKER_THREADS: usize = 4;
const BATCH_MAX_ITEMS: usize = 16;
const BATCH_FLUSH_INTERVAL: Duration = Duration::from_millis(40);

struct ThumbJobResult {
    generation: u64,
    item: ThumbReadyItem,
}

/// Manages the bounded `rayon` thumbnail decode pool, dispatcher thread, and
/// batched IPC event emitter thread.
pub struct ThumbWorkerRuntime {
    queue: Arc<PriorityThumbQueue>,
    threads: Mutex<Vec<JoinHandle<()>>>,
}

impl ThumbWorkerRuntime {
    pub fn start(
        ctx: Context,
        queue: Arc<PriorityThumbQueue>,
        events: Arc<EventBus>,
        cache_dir: PathBuf,
    ) -> Result<Self, String> {
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, MAX_WORKER_THREADS))
            .unwrap_or(2);

        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(worker_count)
            .thread_name(|idx| format!("filelane-thumb-{idx}"))
            .build()
            .map_err(|err| format!("Failed to build thumbnail rayon pool: {err}"))?;

        let (tx, rx) = mpsc::channel::<ThumbJobResult>();

        let emitter_queue = Arc::clone(&queue);
        let emitter_handle = std::thread::Builder::new()
            .name("filelane-thumb-emitter".to_string())
            .spawn(move || run_emitter_loop(rx, events, emitter_queue))
            .map_err(|err| format!("Failed to spawn thumbnail emitter thread: {err}"))?;

        let dispatcher_queue = Arc::clone(&queue);
        let dispatcher_handle = std::thread::Builder::new()
            .name("filelane-thumb-dispatcher".to_string())
            .spawn(move || {
                run_dispatcher_loop(pool, ctx, dispatcher_queue, cache_dir, tx);
            })
            .map_err(|err| format!("Failed to spawn thumbnail dispatcher thread: {err}"))?;

        Ok(Self {
            queue,
            threads: Mutex::new(vec![dispatcher_handle, emitter_handle]),
        })
    }

    pub fn shutdown_and_join(&self) {
        self.queue.shutdown();
        let handles = match self.threads.lock() {
            Ok(mut guard) => std::mem::take(&mut *guard),
            Err(_) => return,
        };
        for handle in handles {
            let _ = handle.join();
        }
    }
}

fn run_dispatcher_loop(
    pool: rayon::ThreadPool,
    ctx: Context,
    queue: Arc<PriorityThumbQueue>,
    cache_dir: PathBuf,
    tx: mpsc::Sender<ThumbJobResult>,
) {
    while let Some(job) = queue.pop_next() {
        if queue.is_stale(job.generation) || queue.is_shutdown() {
            continue;
        }

        let job_ctx = ctx.clone();
        let job_queue = Arc::clone(&queue);
        let job_cache_dir = cache_dir.clone();
        let job_tx = tx.clone();

        pool.spawn(move || {
            process_job(&job_ctx, &job_queue, &job_cache_dir, job, &job_tx);
        });
    }

    // Wait briefly for in-flight rayon jobs by dropping pool after dispatcher exits.
    drop(tx);
    drop(pool);
}

fn process_job(
    ctx: &Context,
    queue: &PriorityThumbQueue,
    cache_dir: &Path,
    job: ThumbJob,
    tx: &mpsc::Sender<ThumbJobResult>,
) {
    if queue.is_stale(job.generation) || queue.is_shutdown() {
        return;
    }

    let out_path = cache::cache_path(cache_dir, &job.task);
    if cache::exists(&out_path) {
        let _ = tx.send(ThumbJobResult {
            generation: job.generation,
            item: ThumbReadyItem {
                id: job.task.id,
                lod_level: job.task.target_lod,
                cache_path: out_path.to_string_lossy().to_string(),
                asset_url: None,
            },
        });
        return;
    }

    let source_bytes = match load_source_bytes(ctx, &job) {
        Ok(bytes) => bytes,
        Err(err) => {
            tracing::debug!(id = %job.task.id, error = %err, "failed to load thumbnail source bytes");
            return;
        }
    };

    if queue.is_stale(job.generation) || queue.is_shutdown() {
        return;
    }

    let decoded = match image::load_from_memory(&source_bytes) {
        Ok(img) => img,
        Err(err) => {
            tracing::debug!(id = %job.task.id, error = %err, "failed to decode thumbnail source image");
            return;
        }
    };

    let max_dim = cache::target_max_dim(job.task.target_lod);
    let resized = decoded.thumbnail(max_dim, max_dim);

    let mut encoded = Vec::new();
    if let Err(err) = resized.write_to(&mut Cursor::new(&mut encoded), ImageFormat::Png) {
        tracing::warn!(id = %job.task.id, error = %err, "failed to encode thumbnail PNG");
        return;
    }

    if let Err(err) = cache::write_atomic(&out_path, &encoded) {
        tracing::warn!(id = %job.task.id, path = %out_path.display(), error = %err, "failed to write thumbnail cache");
        return;
    }

    if queue.is_stale(job.generation) || queue.is_shutdown() {
        return;
    }

    let _ = tx.send(ThumbJobResult {
        generation: job.generation,
        item: ThumbReadyItem {
            id: job.task.id,
            lod_level: job.task.target_lod,
            cache_path: out_path.to_string_lossy().to_string(),
            asset_url: None,
        },
    });
}

fn load_source_bytes(ctx: &Context, job: &ThumbJob) -> Result<Vec<u8>, String> {
    if let Some(archive_src) = &job.task.archive_source {
        // Resolve archive streaming dynamically via core service slot (no cross-plugin import).
        let service = ctx
            .try_service::<ArchiveStreamService>()
            .map_err(|_| "ArchiveStreamService is not active".to_string())?;
        service
            .0
            .read_entry_bytes(Path::new(&archive_src.archive_path), &archive_src.entry_path)
    } else if let Some(path) = &job.task.source_path {
        std::fs::read(path).map_err(|err| format!("Failed to read '{path}': {err}"))
    } else {
        Err("Thumbnail job has neither source_path nor archive_source".to_string())
    }
}

fn run_emitter_loop(
    rx: mpsc::Receiver<ThumbJobResult>,
    events: Arc<EventBus>,
    queue: Arc<PriorityThumbQueue>,
) {
    let mut buffer: Vec<ThumbReadyItem> = Vec::with_capacity(BATCH_MAX_ITEMS);
    let mut batch_generation: u64 = 0;
    let mut last_flush = Instant::now();

    loop {
        let timeout = BATCH_FLUSH_INTERVAL.saturating_sub(last_flush.elapsed());
        match rx.recv_timeout(timeout) {
            Ok(result) => {
                if queue.is_stale(result.generation) {
                    continue;
                }
                if !buffer.is_empty() && result.generation != batch_generation {
                    flush_batch(&events, batch_generation, &mut buffer);
                    last_flush = Instant::now();
                }
                batch_generation = result.generation;
                buffer.push(result.item);

                if buffer.len() >= BATCH_MAX_ITEMS || last_flush.elapsed() >= BATCH_FLUSH_INTERVAL {
                    flush_batch(&events, batch_generation, &mut buffer);
                    last_flush = Instant::now();
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !buffer.is_empty() {
                    flush_batch(&events, batch_generation, &mut buffer);
                    last_flush = Instant::now();
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if !buffer.is_empty() {
                    flush_batch(&events, batch_generation, &mut buffer);
                }
                break;
            }
        }
    }
}

fn flush_batch(event_bus: &EventBus, generation: u64, buffer: &mut Vec<ThumbReadyItem>) {
    let items = std::mem::take(buffer);
    let payload = ThumbBatchReadyPayload { generation, items };
    event_bus.emit(events::THUMB_BATCH_READY, &payload);
}
