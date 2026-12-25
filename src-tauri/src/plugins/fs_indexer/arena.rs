use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::core::IndexUpdateProvider;
use crate::shared::domain::{CanvasItemKind, FsChangeEvent, FsChangeKind, IndexedEntrySummary};

/// Raw filesystem entry produced by the parallel scanner before interning.
#[derive(Debug, Clone)]
pub struct RawScannedEntry {
    pub path: PathBuf,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: u64,
}

/// Compact deduplicated pool of parent directories.
///
/// Storing a `u32` parent index per entry instead of repeating full directory
/// prefixes keeps memory overhead low even for hundreds of thousands of files.
#[derive(Debug, Default)]
pub struct DirPool {
    parents: Vec<PathBuf>,
    parent_map: HashMap<PathBuf, u32>,
}

impl DirPool {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn intern(&mut self, parent: &Path) -> u32 {
        if let Some(&id) = self.parent_map.get(parent) {
            return id;
        }
        let id = u32::try_from(self.parents.len()).unwrap_or(u32::MAX);
        let owned = parent.to_path_buf();
        self.parents.push(owned.clone());
        self.parent_map.insert(owned, id);
        id
    }

    pub fn get(&self, id: u32) -> Option<&Path> {
        self.parents.get(id as usize).map(PathBuf::as_path)
    }

    pub fn clear(&mut self) {
        self.parents.clear();
        self.parent_map.clear();
    }

    pub fn len(&self) -> usize {
        self.parents.len()
    }

    pub fn is_empty(&self) -> bool {
        self.parents.is_empty()
    }
}

/// Compact in-memory representation of a single indexed filesystem entry.
#[derive(Debug, Clone)]
pub struct ArenaEntry {
    pub id: String,
    pub parent_id: u32,
    pub name: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub kind: CanvasItemKind,
    pub mime_type: Option<String>,
}

/// Thread-safe handle to the shared [`IndexArena`].
pub type SharedIndexArena = Arc<RwLock<IndexArena>>;

/// In-memory arena holding all indexed entries with deduplicated parent paths.
#[derive(Debug, Default)]
pub struct IndexArena {
    dir_pool: DirPool,
    entries: Vec<ArenaEntry>,
    id_to_index: HashMap<String, usize>,
}

impl IndexArena {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn total_count(&self) -> usize {
        self.entries.len()
    }

    pub fn entries(&self) -> &[ArenaEntry] {
        &self.entries
    }

    pub fn reconstruct_path(&self, entry: &ArenaEntry) -> PathBuf {
        match self.dir_pool.get(entry.parent_id) {
            Some(parent) => parent.join(&entry.name),
            None => PathBuf::from(&entry.name),
        }
    }

    pub fn entry_to_summary(&self, entry: &ArenaEntry) -> IndexedEntrySummary {
        let full_path = self.reconstruct_path(entry);
        IndexedEntrySummary {
            id: entry.id.clone(),
            name: entry.name.clone(),
            path: normalize_path_string(&full_path),
            kind: entry.kind,
            size: entry.size,
            mtime_ms: entry.mtime_ms,
            mime_type: entry.mime_type.clone(),
        }
    }

    /// Remove all indexed entries belonging to `root_path`.
    pub fn clear_root(&mut self, root_path: &Path) {
        if self.entries.is_empty() {
            return;
        }
        let normalized_root = normalize_path_string(root_path);
        let root_prefix = format!("{}/", normalized_root.trim_end_matches('/'));

        let mut kept = Vec::with_capacity(self.entries.len());
        let mut new_map = HashMap::with_capacity(self.entries.len());
        let mut new_pool = DirPool::new();

        let old_entries = std::mem::take(&mut self.entries);
        for entry in old_entries {
            let full = normalize_path_string(&self.reconstruct_path(&entry));
            let belongs_to_root = full == normalized_root || full.starts_with(&root_prefix);
            if !belongs_to_root {
                let parent = self
                    .dir_pool
                    .get(entry.parent_id)
                    .map(PathBuf::from)
                    .unwrap_or_default();
                let new_parent_id = new_pool.intern(&parent);
                let idx = kept.len();
                new_map.insert(entry.id.clone(), idx);
                kept.push(ArenaEntry {
                    id: entry.id,
                    parent_id: new_parent_id,
                    name: entry.name,
                    size: entry.size,
                    mtime_ms: entry.mtime_ms,
                    kind: entry.kind,
                    mime_type: entry.mime_type,
                });
            }
        }

        self.dir_pool = new_pool;
        self.entries = kept;
        self.id_to_index = new_map;
    }

    /// Insert or update a batch of scanned entries, returning their serialized
    /// summaries for streaming push notifications.
    pub fn insert_batch(
        &mut self,
        items: impl IntoIterator<Item = RawScannedEntry>,
    ) -> Vec<IndexedEntrySummary> {
        let mut summaries = Vec::new();
        for item in items {
            let parent = item.path.parent().unwrap_or_else(|| Path::new(""));
            let name = item
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| item.path.to_string_lossy().into_owned());
            let id = stable_entry_id(&item.path);
            let parent_id = self.dir_pool.intern(parent);
            let (kind, mime_type) = classify_entry(&item.path, item.is_dir);

            let arena_entry = ArenaEntry {
                id: id.clone(),
                parent_id,
                name: name.clone(),
                size: item.size,
                mtime_ms: item.mtime_ms,
                kind,
                mime_type: mime_type.clone(),
            };

            if let Some(&idx) = self.id_to_index.get(&id) {
                self.entries[idx] = arena_entry;
            } else {
                let idx = self.entries.len();
                self.id_to_index.insert(id.clone(), idx);
                self.entries.push(arena_entry);
            }

            summaries.push(IndexedEntrySummary {
                id,
                name,
                path: normalize_path_string(&item.path),
                kind,
                size: item.size,
                mtime_ms: item.mtime_ms,
                mime_type,
            });
        }
        summaries
    }

    /// Apply incremental filesystem changes reported by `fs_watcher` through
    /// the core `IndexUpdateService` contract.
    pub fn apply_fs_changes(&mut self, _root_path: &str, changes: &[FsChangeEvent]) {
        for change in changes {
            let path = Path::new(&change.path);
            match change.kind {
                FsChangeKind::Removed => {
                    let id = change
                        .entry
                        .as_ref()
                        .map(|e| e.id.clone())
                        .unwrap_or_else(|| stable_entry_id(path));
                    self.remove_by_id(&id);
                }
                FsChangeKind::Created | FsChangeKind::Modified | FsChangeKind::Renamed => {
                    if let Some(summary) = &change.entry {
                        self.upsert_summary(summary);
                    } else if let Ok(meta) = std::fs::metadata(path) {
                        let mtime_ms = meta.modified().map(system_time_to_ms).unwrap_or(0);
                        let raw = RawScannedEntry {
                            path: path.to_path_buf(),
                            is_dir: meta.is_dir(),
                            size: if meta.is_dir() { 0 } else { meta.len() },
                            mtime_ms,
                        };
                        let _ = self.insert_batch(std::iter::once(raw));
                    }
                }
            }
        }
    }

    /// Return a paginated slice of entries, optionally scoped to `root_path`.
    /// Returns `(page_entries, total_matching_scope)`.
    pub fn query_slice(
        &self,
        root_path: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> (Vec<IndexedEntrySummary>, usize) {
        let normalized_filter = root_path
            .map(|r| normalize_path_string(Path::new(r)))
            .filter(|r| !r.is_empty());

        let mut matched_count = 0usize;
        let mut results = Vec::new();

        for entry in &self.entries {
            let full_path = self.reconstruct_path(entry);
            let normalized_full = normalize_path_string(&full_path);

            if let Some(ref root) = normalized_filter {
                let prefix = format!("{}/", root.trim_end_matches('/'));
                if normalized_full != *root && !normalized_full.starts_with(&prefix) {
                    continue;
                }
            }

            if matched_count >= offset && results.len() < limit {
                results.push(IndexedEntrySummary {
                    id: entry.id.clone(),
                    name: entry.name.clone(),
                    path: normalized_full,
                    kind: entry.kind,
                    size: entry.size,
                    mtime_ms: entry.mtime_ms,
                    mime_type: entry.mime_type.clone(),
                });
            }
            matched_count += 1;
        }

        (results, matched_count)
    }

    fn remove_by_id(&mut self, id: &str) {
        let Some(idx) = self.id_to_index.remove(id) else {
            return;
        };
        let _removed = self.entries.swap_remove(idx);
        if idx < self.entries.len() {
            let moved_id = self.entries[idx].id.clone();
            self.id_to_index.insert(moved_id, idx);
        }
    }

    fn upsert_summary(&mut self, summary: &IndexedEntrySummary) {
        let path = Path::new(&summary.path);
        let parent = path.parent().unwrap_or_else(|| Path::new(""));
        let parent_id = self.dir_pool.intern(parent);

        let entry = ArenaEntry {
            id: summary.id.clone(),
            parent_id,
            name: summary.name.clone(),
            size: summary.size,
            mtime_ms: summary.mtime_ms,
            kind: summary.kind,
            mime_type: summary.mime_type.clone(),
        };

        if let Some(&idx) = self.id_to_index.get(&summary.id) {
            self.entries[idx] = entry;
        } else {
            let idx = self.entries.len();
            self.id_to_index.insert(summary.id.clone(), idx);
            self.entries.push(entry);
        }
    }
}

/// Implementation of the core [`IndexUpdateProvider`] trait backed by the
/// shared [`IndexArena`].
pub struct ArenaIndexUpdateProvider(pub SharedIndexArena);

impl IndexUpdateProvider for ArenaIndexUpdateProvider {
    fn apply_fs_changes(&self, root_path: &str, changes: &[FsChangeEvent]) {
        if let Ok(mut arena) = self.0.write() {
            arena.apply_fs_changes(root_path, changes);
        } else {
            tracing::error!("index arena write lock poisoned during apply_fs_changes");
        }
    }
}

/// Normalize path separators to forward slashes for stable cross-platform IDs
/// and prefix matching.
pub fn normalize_path_string(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// Generate a deterministic identifier for a filesystem path using a SHA-256
/// hex prefix.
pub fn stable_entry_id(path: &Path) -> String {
    let normalized = normalize_path_string(path);
    let digest = Sha256::digest(normalized.as_bytes());
    let mut hex = String::with_capacity(24);
    for byte in &digest[..12] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Convert a [`SystemTime`] to milliseconds since the Unix epoch.
pub fn system_time_to_ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Classify a filesystem path into a [`CanvasItemKind`] and optional MIME type.
pub fn classify_entry(path: &Path, is_dir: bool) -> (CanvasItemKind, Option<String>) {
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
