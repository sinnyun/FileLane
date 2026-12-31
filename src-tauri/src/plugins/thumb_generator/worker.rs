use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cordis::Context;
use image::ImageEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::FilterType;

use crate::core::{ArchiveStreamService, EventBus, preview, thumb_revision::SourceRevision};
use crate::shared::domain::{LodLevel, ThumbReadyItem, ThumbTaskDescriptor};
use crate::shared::protocol::{ThumbBatchReadyPayload, events};

use super::cache;
use super::priority_queue::{PriorityThumbQueue, ThumbJob};

const MAX_WORKER_THREADS: usize = 4;
const BATCH_MAX_ITEMS: usize = 16;
const BATCH_FLUSH_INTERVAL: Duration = Duration::from_millis(40);
const PREWARM_DECODE_YIELD: Duration = Duration::from_millis(12);
const MAX_FAILED_CACHE: usize = 2048;
const MAX_HIT_CACHE: usize = 8192;

fn is_decodable_raster_path(path: &str) -> bool {
    preview::is_decodable_raster_path(path)
}

struct ThumbJobResult {
    generation: u64,
    background: bool,
    item: ThumbReadyItem,
}

/// Manages the bounded `rayon` thumbnail decode pool, dispatcher thread,
/// single-threaded low-impact silent prewarm worker, and batched IPC event emitter thread.
pub struct ThumbWorkerRuntime {
    queue: Arc<PriorityThumbQueue>,
    project_root: Arc<RwLock<Option<PathBuf>>>,
    project_epoch: Arc<AtomicU64>,
    hits: Arc<RwLock<HashMap<PathBuf, Stamp>>>,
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
        let project_epoch = Arc::new(AtomicU64::new(0));
        let dispatcher_project_root = Arc::clone(&project_root);
        let dispatcher_project_epoch = Arc::clone(&project_epoch);
        let failed_cache = Arc::new(RwLock::new(HashSet::<String>::new()));
        let hit_cache = Arc::new(RwLock::new(HashMap::<PathBuf, Stamp>::new()));
        let (prewarm_tx, prewarm_rx) = mpsc::channel::<ThumbJob>();

        let prewarm_ctx = ctx.clone();
        let prewarm_queue = Arc::clone(&queue);
        let prewarm_cache_dir = cache_dir.clone();
        let prewarm_project_root = Arc::clone(&project_root);
        let prewarm_project_epoch = Arc::clone(&project_epoch);
        let prewarm_tx_result = tx.clone();
        let prewarm_failed = Arc::clone(&failed_cache);
        let hits = Arc::clone(&hit_cache);
        let prewarm_hits = Arc::clone(&hit_cache);
        let prewarm_handle = std::thread::Builder::new()
            .name("filelane-thumb-prewarm".to_string())
            .spawn(move || {
                run_prewarm_loop(
                    prewarm_rx,
                    prewarm_ctx,
                    prewarm_queue,
                    prewarm_cache_dir,
                    prewarm_project_root,
                    prewarm_project_epoch,
                    prewarm_tx_result,
                    prewarm_failed,
                    prewarm_hits,
                );
            })
            .map_err(|err| format!("Failed to spawn thumbnail prewarm thread: {err}"))?;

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
                    dispatcher_project_epoch,
                    tx,
                    prewarm_tx,
                    failed_cache,
                    hit_cache,
                );
            })
            .map_err(|err| format!("Failed to spawn thumbnail dispatcher thread: {err}"))?;

        Ok(Self {
            queue,
            project_root,
            project_epoch,
            hits,
            threads: Mutex::new(vec![dispatcher_handle, prewarm_handle, emitter_handle]),
        })
    }

    pub fn forget_global_hits(&self, dir: &std::path::Path) {
        if let Ok(mut hits) = self.hits.write() {
            hits.retain(|path, _| !path.starts_with(dir));
        }
    }

    pub fn project_context(&self) -> (Option<PathBuf>, u64) {
        let root = self.project_root.read().ok().and_then(|g| g.clone());
        let epoch = self.project_epoch.load(Ordering::Acquire);
        (root, epoch)
    }

    pub fn set_project_root(&self, root: Option<PathBuf>) -> Option<PathBuf> {
        let out_cache = root.as_deref().map(cache::project_thumb_root);
        let mut changed = false;
        if let Ok(mut guard) = self.project_root.write() {
            if *guard != root {
                *guard = root;
                changed = true;
            }
        }
        if changed {
            self.project_epoch.fetch_add(1, Ordering::AcqRel);
            self.queue.clear_background();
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

fn is_stale_project(job: &ThumbJob, project_epoch: &AtomicU64) -> bool {
    job.background && job.project_epoch != 0 && job.project_epoch != project_epoch.load(Ordering::Acquire)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    mtime: u64,
    real: Option<SourceRevision>,
}
impl Stamp {
    fn fresh(self, path: &Path) -> bool {
        self.real.map_or_else(|| cache::is_fresh(path, self.mtime), |r| r.matches(path))
    }
    fn version(self) -> Option<String> { self.real.map(SourceRevision::token) }
}
fn source_stamp(task: &ThumbTaskDescriptor) -> Stamp {
    let real = if task.archive_source.is_none() {
        task.source_path.as_deref().and_then(|p| SourceRevision::read(Path::new(p)))
    } else { None };
    Stamp { mtime: real.map_or(task.mtime_ms, SourceRevision::millis), real }
}

#[allow(clippy::too_many_arguments)]
fn run_dispatcher_loop(
    pool: rayon::ThreadPool,
    ctx: Context,
    queue: Arc<PriorityThumbQueue>,
    cache_dir: PathBuf,
    project_root: Arc<RwLock<Option<PathBuf>>>,
    project_epoch: Arc<AtomicU64>,
    tx: mpsc::Sender<ThumbJobResult>,
    prewarm_tx: mpsc::Sender<ThumbJob>,
    failed_cache: Arc<RwLock<HashSet<String>>>,
    hit_cache: Arc<RwLock<HashMap<PathBuf, Stamp>>>,
) {
    while let Some(job) = queue.pop_next() {
        if (!job.background && queue.is_stale(job.generation))
            || is_stale_project(&job, &project_epoch)
            || queue.is_shutdown()
        {
            continue;
        }

        // Prefer job-bound project_root so switching/exiting projects never redirects
        // a job into the wrong cache directory.
        let active_project_root = job
            .project_root
            .clone()
            .or_else(|| project_root.read().ok().and_then(|g| g.clone()));
        // Never do source or cache I/O on the single dispatcher. A slow metadata
        // open (or a long silent-prewarm queue) must not serialize visible work.
        if job.silent {
            let _ = prewarm_tx.send(job);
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
    drop(prewarm_tx);
    drop(tx);
    drop(pool);
}

#[allow(clippy::too_many_arguments)]
fn run_prewarm_loop(
    rx: mpsc::Receiver<ThumbJob>,
    ctx: Context,
    queue: Arc<PriorityThumbQueue>,
    cache_dir: PathBuf,
    project_root: Arc<RwLock<Option<PathBuf>>>,
    project_epoch: Arc<AtomicU64>,
    tx: mpsc::Sender<ThumbJobResult>,
    failed_cache: Arc<RwLock<HashSet<String>>>,
    hit_cache: Arc<RwLock<HashMap<PathBuf, Stamp>>>,
) {
    // Match RustyFiles's background I/O + CPU priority so silent prewarming yields
    // disk bandwidth to active design-tool saves and foreground viewport decoding.
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
        };
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN as i32);
    }

    while let Ok(job) = rx.recv() {
        if queue.is_shutdown() {
            break;
        }
        if is_stale_project(&job, &project_epoch) {
            continue;
        }
        let active_project_root = job
            .project_root
            .clone()
            .or_else(|| project_root.read().ok().and_then(|g| g.clone()));
        let decoded = process_job(
            &ctx,
            &queue,
            &cache_dir,
            active_project_root.as_deref(),
            job,
            &tx,
            &failed_cache,
            &hit_cache,
        );
        if decoded && !queue.is_shutdown() {
            std::thread::sleep(PREWARM_DECODE_YIELD);
        }
    }
}

fn record_failed(failed_cache: &RwLock<HashSet<String>>, key: String) {
    if let Ok(mut guard) = failed_cache.write() {
        if guard.len() >= MAX_FAILED_CACHE {
            guard.clear();
        }
        guard.insert(key);
    }
}

fn record_hit(
    hit_cache: &RwLock<HashMap<PathBuf, Stamp>>,
    path: PathBuf,
    stamp: Stamp,
) {
    if let Ok(mut guard) = hit_cache.write() {
        if guard.len() >= MAX_HIT_CACHE {
            guard.clear();
        }
        guard.insert(path, stamp);
    }
}

// Bound lock storage even when scanning millions of files. All tiers of the
// same source share a lock so a waiting smaller job can reuse the larger PNG.
fn source_lock(task: &ThumbTaskDescriptor) -> &'static Mutex<()> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    static LOCKS: [Mutex<()>; 256] = [const { Mutex::new(()) }; 256];
    let mut hash = DefaultHasher::new();
    cache::short_source_id(task).hash(&mut hash);
    &LOCKS[hash.finish() as usize % LOCKS.len()]
}

fn larger_cached_preview(
    cache_dir: &Path,
    project_root: Option<&Path>,
    task: &ThumbTaskDescriptor,
    stamp: Stamp,
) -> Option<image::DynamicImage> {
    let mut larger = task.clone();
    for lod in [LodLevel::Lod1, LodLevel::Lod2, LodLevel::Original] {
        if lod <= task.target_lod {
            continue;
        }
        larger.target_lod = lod;
        let path = cache::resolve_cache_path(cache_dir, project_root, &larger);
        if stamp.fresh(&path)
            && let Ok(img) = image::open(path)
            && img.width().max(img.height()) >= cache::target_max_dim(task.target_lod)
        {
            return Some(img);
        }
    }
    None
}

/// Returns `true` when actual image decoding/encoding work was performed (cache miss).
#[allow(clippy::too_many_arguments)]
fn process_job(
    ctx: &Context,
    queue: &PriorityThumbQueue,
    cache_dir: &Path,
    project_root: Option<&Path>,
    job: ThumbJob,
    tx: &mpsc::Sender<ThumbJobResult>,
    failed_cache: &RwLock<HashSet<String>>,
    hit_cache: &RwLock<HashMap<PathBuf, Stamp>>,
) -> bool {
    if (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
        return false;
    }

    let media=ctx.try_service::<crate::core::services::AssetMediaRegistry>().ok();
    let external=job.task.source_path.as_deref().and_then(|p|Path::new(p).extension()?.to_str()).and_then(|ext|
        media.as_ref()?.resolve_thumb_provider(ext)).filter(|p|p.is_external());
    let external_sig=external.as_ref().map(|p|format!("{}@{}",p.id(),p.version()));
    if let Some(ref src_path) = job.task.source_path {
        if external.is_none() && !is_decodable_raster_path(src_path) {
            return false;
        }
    }

    let _guard = source_lock(&job.task)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
        return false;
    }
    let ext_cache=external_sig.as_ref().map(|sig|cache_dir.join("extension-thumbnails").join(preview::short_id_for_source(sig)));
    let (cache_dir,project_root)=if let Some(dir)=&ext_cache{(dir.as_path(),None)}else{(cache_dir,project_root)};
    let out_path = cache::resolve_cache_path(cache_dir, project_root, &job.task);
    let stamp = source_stamp(&job.task);
    let memory_hit = hit_cache.read().is_ok_and(|hits| hits.get(&out_path) == Some(&stamp));
    if memory_hit || stamp.fresh(&out_path) {
        if let Some(sig)=external_sig.as_deref(){
            let current=job.task.source_path.as_deref().and_then(|p|Path::new(p).extension()?.to_str()).and_then(|ext|media.as_ref()?.resolve_thumb_provider(ext));
            if !current.is_some_and(|p|format!("{}@{}",p.id(),p.version())==sig){return false}
        }
        if !memory_hit { record_hit(hit_cache, out_path.clone(), stamp); }
        if !job.silent {
            let _ = tx.send(ThumbJobResult {
                generation: job.generation,
                background: job.background,
                item: ThumbReadyItem {
                    id: job.task.id,
                    lod_level: job.task.target_lod,
                    cache_path: out_path.to_string_lossy().to_string(),
                    asset_url: None,
                    mtime_ms: Some(stamp.mtime),
                    cache_version: stamp.version(),
                },
            });
        }
        return false;
    }

    let fail_key = format!(
        "{}:{}:{}",
        job.task.source_path.as_deref().unwrap_or(""),
        stamp.mtime,
        format!("{}:{}",stamp.version().as_deref().unwrap_or(""),external_sig.as_deref().unwrap_or(""))
    );
    if !fail_key.starts_with(':')
        && failed_cache
            .read()
            .is_ok_and(|guard| guard.contains(&fail_key))
    {
        return false;
    }

    let max_dim = cache::target_max_dim(job.task.target_lod);
    let decoded = match larger_cached_preview(cache_dir, project_root, &job.task, stamp)
    .map_or_else(|| {
        if let Some(p)=external.as_ref(){
            let raw=p.generate(Path::new(job.task.source_path.as_deref().ok_or("缺少路径")?),max_dim)?;
            return image::RgbaImage::from_raw(raw.width,raw.height,raw.rgba).map(image::DynamicImage::ImageRgba8).ok_or("扩展缩略图无效".into());
        }
        decode_source(ctx, &job, max_dim)
    }, Ok)
    {
        Ok(img) => img,
        Err(err) => {
            tracing::debug!(id = %job.task.id, error = %err, "thumbnail unavailable");
            let err_lower = err.to_ascii_lowercase();
            let transient_lock = err_lower.contains("os error 32")
                || err_lower.contains("os error 33")
                || err_lower.contains("sharing violation")
                || err_lower.contains("lock violation")
                || err_lower.contains("being used by another process");
            if !fail_key.starts_with(':') && !transient_lock {
                record_failed(failed_cache, fail_key);
            }
            return true;
        }
    };
    // Finish caching work already decoded, but suppress stale events below.
    if queue.is_shutdown() {
        return true;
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
        return true;
    }

    // Do not publish stale pixels if a writer replaced the source during decoding.
    if source_stamp(&job.task) != stamp { return true; }
    if let Some(sig)=external_sig.as_deref(){
        let still_active=job.task.source_path.as_deref().and_then(|p|Path::new(p).extension()?.to_str()).and_then(|ext|media.as_ref()?.resolve_thumb_provider(ext))
             .is_some_and(|p|format!("{}@{}",p.id(),p.version())==sig);
        if !still_active{return true}
    }
    if let Some(revision) = stamp.real && !revision.mark(&mut encoded) { return true; }
    if let Err(err) = cache::write_atomic(&out_path, &encoded) {
        tracing::warn!(id = %job.task.id, path = %out_path.display(), error = %err, "failed to write thumbnail cache");
        return true;
    }

    record_hit(hit_cache, out_path.clone(), stamp);

    if job.silent || (!job.background && queue.is_stale(job.generation)) || queue.is_shutdown() {
        return true;
    }

    let _ = tx.send(ThumbJobResult {
        generation: job.generation,
        background: job.background,
        item: ThumbReadyItem {
            id: job.task.id,
            lod_level: job.task.target_lod,
            cache_path: out_path.to_string_lossy().to_string(),
            asset_url: None,
            mtime_ms: Some(stamp.mtime),
            cache_version: stamp.version(),
        },
    });
    true
}

fn decode_source(ctx: &Context, job: &ThumbJob, size: u32) -> Result<image::DynamicImage, String> {
    if let Some(archive_src) = &job.task.archive_source {
        // Resolve archive streaming dynamically via core service slot (no cross-plugin import).
        let service = ctx
            .try_service::<ArchiveStreamService>()
            .map_err(|_| "ArchiveStreamService is not active".to_string())?;
        let bytes = service.0.read_entry_bytes(
            Path::new(&archive_src.archive_path),
            &archive_src.entry_path,
        )?;
        return preview::decode_bytes(&bytes);
    }
    if let Some(path) = &job.task.source_path {
        return preview::decode_path_preview(Path::new(path), size);
    }
    Err("Thumbnail job has neither source_path nor archive_source".to_string())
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
        // An empty batch has no deadline: block until a result/disconnect.
        // Polling an already expired deadline here used to spin an entire CPU core.
        let next = if buffer.is_empty() {
            let item = rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected);
            last_flush = Instant::now();
            item
        } else {
            rx.recv_timeout(BATCH_FLUSH_INTERVAL.saturating_sub(last_flush.elapsed()))
        };
        match next {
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

#[cfg(test)]
mod reuse_tests {
    use super::*;

    #[test]
    fn same_source_shares_lock_and_reuses_larger_fresh_variant() {
        let dir = tempfile::tempdir().unwrap();
        let mut task = ThumbTaskDescriptor {
            id: "first".into(),
            source_path: Some("example.png".into()),
            archive_source: None,
            mtime_ms: 1,
            target_lod: LodLevel::Lod2,
        };
        let lock = source_lock(&task);
        let path = cache::resolve_cache_path(dir.path(), None, &task);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        image::DynamicImage::new_rgb8(600, 300).save(path).unwrap();
        task.id = "second".into();
        task.target_lod = LodLevel::Lod1;
        assert!(std::ptr::eq(lock, source_lock(&task)));
        assert_eq!(
            larger_cached_preview(dir.path(), None, &task, source_stamp(&task))
                .unwrap()
                .width(),
            600
        );
        task.mtime_ms = 2;
        assert!(larger_cached_preview(dir.path(), None, &task, source_stamp(&task)).is_none());
    }
}
