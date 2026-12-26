use std::collections::HashSet;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cordis::Context;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::FilterType;
use image::ImageEncoder;

use crate::core::{ArchiveStreamService, EventBus};
use crate::shared::domain::ThumbReadyItem;
use crate::shared::protocol::{ThumbBatchReadyPayload, events};

use super::cache;
use super::priority_queue::{PriorityThumbQueue, ThumbJob};

const MAX_WORKER_THREADS: usize = 4;
const BATCH_MAX_ITEMS: usize = 16;
const BATCH_FLUSH_INTERVAL: Duration = Duration::from_millis(40);
const MAX_FAILED_CACHE: usize = 2048;
const MAX_HIT_CACHE: usize = 8192;

fn is_decodable_raster_path(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return true;
    };
    #[cfg(windows)]
    if rf_win::design::is_design_ext(&ext.to_ascii_lowercase()) {
        return true;
    }
    !matches!(
        ext.to_ascii_lowercase().as_str(),
        "svg" | "ai" | "cdr" | "pdf" | "eps" | "blend" | "blend1"
    )
}

struct ThumbJobResult {
    generation: u64,
    background: bool,
    item: ThumbReadyItem,
}

/// Manages the bounded `rayon` thumbnail decode pool, dispatcher thread, and
/// batched IPC event emitter thread.
pub struct ThumbWorkerRuntime {
    queue: Arc<PriorityThumbQueue>,
    project_root: Arc<RwLock<Option<PathBuf>>>,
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
        let project_root: Arc<RwLock<Option<PathBuf>>> = Arc::new(RwLock::new(None));
        let dispatcher_project_root = Arc::clone(&project_root);
        let failed_cache = Arc::new(RwLock::new(HashSet::<String>::new()));
        let hit_cache = Arc::new(RwLock::new(HashSet::<PathBuf>::new()));
        let prune_dir = cache_dir.clone();
        let _ = std::thread::Builder::new()
            .name("filelane-thumb-prune".to_string())
            .spawn(move || {
                let removed = cache::prune_cache_dir(&prune_dir, cache::default_disk_limit_bytes());
                if removed > 0 {
                    tracing::info!(removed, "pruned old thumbnail cache files");
                }
            });
        let dispatcher_handle = std::thread::Builder::new()
            .name("filelane-thumb-dispatcher".to_string())
            .spawn(move || {
                run_dispatcher_loop(
                    pool,
                    ctx,
                    dispatcher_queue,
                    cache_dir,
                    dispatcher_project_root,
                    tx,
                    failed_cache,
                    hit_cache,
                );
            })
            .map_err(|err| format!("Failed to spawn thumbnail dispatcher thread: {err}"))?;

        Ok(Self {
            queue,
            project_root,
            threads: Mutex::new(vec![dispatcher_handle, emitter_handle]),
        })
    }

    pub fn set_project_root(&self, root: Option<PathBuf>) -> Option<PathBuf> {
        let out_cache = root.as_deref().map(cache::project_thumb_root);
        if let Ok(mut guard) = self.project_root.write() {
            *guard = root;
        }
        out_cache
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
    project_root: Arc<RwLock<Option<PathBuf>>>,
    tx: mpsc::Sender<ThumbJobResult>,
    failed_cache: Arc<RwLock<HashSet<String>>>,
    hit_cache: Arc<RwLock<HashSet<PathBuf>>>,
) {
    while let Some(job) = queue.pop_next() {
        if (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
            continue;
        }

        // Fast-path memory hit check on dispatcher thread avoids rayon scheduling
        // and disk stat syscalls for already-generated thumbnails.
        let active_project_root = project_root.read().ok().and_then(|g| g.clone());
        let out_path =
            cache::resolve_cache_path(&cache_dir, active_project_root.as_deref(), &job.task);
        if hit_cache.read().is_ok_and(|guard| guard.contains(&out_path)) {
            let _ = tx.send(ThumbJobResult {
                generation: job.generation,
                background: job.background,
                item: ThumbReadyItem {
                    id: job.task.id,
                    lod_level: job.task.target_lod,
                    cache_path: out_path.to_string_lossy().to_string(),
                    asset_url: None,
                },
            });
            continue;
        }

        let job_ctx = ctx.clone();
        let job_queue = Arc::clone(&queue);
        let job_cache_dir = cache_dir.clone();
        let job_tx = tx.clone();
        let job_failed = Arc::clone(&failed_cache);
        let job_hits = Arc::clone(&hit_cache);

        pool.spawn(move || {
            process_job(
                &job_ctx,
                &job_queue,
                &job_cache_dir,
                active_project_root.as_deref(),
                job,
                &job_tx,
                &job_failed,
                &job_hits,
            );
        });
    }

    // Wait briefly for in-flight rayon jobs by dropping pool after dispatcher exits.
    drop(tx);
    drop(pool);
}

fn record_failed(failed_cache: &RwLock<HashSet<String>>, key: String) {
    if let Ok(mut guard) = failed_cache.write() {
        if guard.len() >= MAX_FAILED_CACHE {
            guard.clear();
        }
        guard.insert(key);
    }
}

fn record_hit(hit_cache: &RwLock<HashSet<PathBuf>>, path: PathBuf) {
    if let Ok(mut guard) = hit_cache.write() {
        if guard.len() >= MAX_HIT_CACHE {
            guard.clear();
        }
        guard.insert(path);
    }
}

fn process_job(
    ctx: &Context,
    queue: &PriorityThumbQueue,
    cache_dir: &Path,
    project_root: Option<&Path>,
    job: ThumbJob,
    tx: &mpsc::Sender<ThumbJobResult>,
    failed_cache: &RwLock<HashSet<String>>,
    hit_cache: &RwLock<HashSet<PathBuf>>,
) {
    if (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
        return;
    }

    if let Some(ref src_path) = job.task.source_path {
        if !is_decodable_raster_path(src_path) {
            return;
        }
    }

    let fail_key = format!(
        "{}:{}",
        job.task.source_path.as_deref().unwrap_or(""),
        job.task.mtime_ms
    );
    if !fail_key.starts_with(':')
        && failed_cache
            .read()
            .is_ok_and(|guard| guard.contains(&fail_key))
    {
        return;
    }

    let out_path = cache::resolve_cache_path(cache_dir, project_root, &job.task);
    if cache::is_fresh(&out_path, job.task.mtime_ms) {
        record_hit(hit_cache, out_path.clone());
        let _ = tx.send(ThumbJobResult {
            generation: job.generation,
            background: job.background,
            item: ThumbReadyItem {
                id: job.task.id,
                lod_level: job.task.target_lod,
                cache_path: out_path.to_string_lossy().to_string(),
                asset_url: None,
            },
        });
        return;
    }

    let max_dim = cache::target_max_dim(job.task.target_lod);
    let decoded = match decode_source(ctx, &job, max_dim) {
        Ok(img) => img,
        Err(err) => {
            tracing::debug!(id = %job.task.id, error = %err, "thumbnail unavailable");
            if !fail_key.starts_with(':') {
                record_failed(failed_cache, fail_key);
            }
            return;
        }
    };
    if (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
        return;
    }

    // Triangle (bilinear) resize is 4x-8x faster than Lanczos3 on large photos,
    // and we skip resizing altogether when the source already fits within max_dim.
    let resized = if decoded.width() <= max_dim && decoded.height() <= max_dim {
        decoded
    } else {
        decoded.resize(max_dim, max_dim, FilterType::Triangle)
    };

    // Fast-compression PNG encoding is 5x-10x faster than default zlib level
    // while preserving lossless alpha compatibility and existing `.png` cache paths.
    let rgba = resized.to_rgba8();
    let mut encoded = Vec::with_capacity((rgba.width() * rgba.height()) as usize);
    let encoder = PngEncoder::new_with_quality(
        Cursor::new(&mut encoded),
        CompressionType::Fast,
        PngFilterType::Sub,
    );
    if let Err(err) = encoder.write_image(
        rgba.as_raw(),
        rgba.width(),
        rgba.height(),
        image::ExtendedColorType::Rgba8,
    ) {
        tracing::warn!(id = %job.task.id, error = %err, "failed to encode thumbnail PNG");
        return;
    }

    if let Err(err) = cache::write_atomic(&out_path, &encoded) {
        tracing::warn!(id = %job.task.id, path = %out_path.display(), error = %err, "failed to write thumbnail cache");
        return;
    }

    record_hit(hit_cache, out_path.clone());

    if (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
        return;
    }

    let _ = tx.send(ThumbJobResult {
        generation: job.generation,
        background: job.background,
        item: ThumbReadyItem {
            id: job.task.id,
            lod_level: job.task.target_lod,
            cache_path: out_path.to_string_lossy().to_string(),
            asset_url: None,
        },
    });
}

fn decode_source(ctx: &Context, job: &ThumbJob, _size: u32) -> Result<image::DynamicImage, String> {
    #[cfg(windows)]
    if job.task.archive_source.is_none()
        && let Some(path) = job.task.source_path.as_deref().map(Path::new)
    {
        use rf_win::{design, embedded_thumb, psd_thumb, thumbs};
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        let design_file = design::is_design_ext(&ext);
        if design_file && let Some(image) = design::preview(path) {
            return Ok(image::DynamicImage::ImageRgba8(image));
        }
        let photoshop = psd_thumb::handles(path);
        let embedded = embedded_thumb::handles(path);
        let preview = if photoshop {
            psd_thumb::thumbnail(path, _size)
        } else if embedded {
            embedded_thumb::thumbnail(path, _size)
        } else {
            None
        };
        // Shell providers can return a tiny cached thumbnail. Keep full decoding for higher LOD.
        let native_only = design_file || photoshop || matches!(ext.as_str(), "arw" | "cr2" | "cr3" | "nef" | "dng" | "avif");
        let preview = preview.or_else(|| {
            (native_only || _size <= 256).then(|| thumbs::picture_only(path, _size)).flatten()
        });
        if let Some(mut bgra) = preview {
            for pixel in bgra.data.chunks_exact_mut(4) {
                pixel.swap(0, 2);
            }
            return image::RgbaImage::from_raw(bgra.width, bgra.height, bgra.data)
                .map(image::DynamicImage::ImageRgba8)
                .ok_or_else(|| "Invalid native thumbnail".into());
        }
        if native_only {
            return Err("No native preview available".into());
        }
    }
    match image::load_from_memory(&load_source_bytes(ctx, job)?) {
        Ok(img) => Ok(img),
        Err(err) => {
            // Fall back to Windows shell thumbnail when raster decode hits memory limits
            // (e.g. massive print posters) or unsupported pixel layouts.
            #[cfg(windows)]
            if job.task.archive_source.is_none()
                && let Some(path) = job.task.source_path.as_deref().map(Path::new)
                && let Some(mut bgra) = rf_win::thumbs::picture_only(path, _size)
            {
                for pixel in bgra.data.chunks_exact_mut(4) {
                    pixel.swap(0, 2);
                }
                if let Some(rgba) = image::RgbaImage::from_raw(bgra.width, bgra.height, bgra.data) {
                    return Ok(image::DynamicImage::ImageRgba8(rgba));
                }
            }
            Err(err.to_string())
        }
    }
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
                if !result.background && queue.is_stale(result.generation) {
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
