use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::core::{IndexSnapshotProvider, IndexUpdateProvider};
use crate::shared::domain::{CanvasItemKind, FsChangeEvent, FsChangeKind, IndexedEntrySummary};

/// Raw filesystem entry produced by the parallel scanner before interning.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RawScannedEntry {
    pub path: PathBuf,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: u64,
}

/// Compact deduplicated pool of parent directories.
///
/// Storing a `u32` parent index per entry instead of repeating full directory
/// prefixes keeps memory overhead low even for hundreds of thousands of files,
/// while normalized string lookup enables O(1) parent resolution.
#[derive(Debug, Default)]
pub struct DirPool {
    parents: Vec<PathBuf>,
    normalized_parents: Vec<String>,
    key_to_id: HashMap<String, u32>,
}

impl DirPool {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn intern(&mut self, parent: &Path) -> u32 {
        let key = normalize_dir_key(&parent.to_string_lossy());
        if let Some(&id) = self.key_to_id.get(&key) {
            return id;
        }
        let id = u32::try_from(self.parents.len()).unwrap_or(u32::MAX);
        self.parents.push(parent.to_path_buf());
        self.normalized_parents.push(key.clone());
        self.key_to_id.insert(key, id);
        id
    }

    pub fn lookup_key(&self, normalized_key: &str) -> Option<u32> {
        self.key_to_id.get(normalized_key).copied()
    }

    pub fn get(&self, id: u32) -> Option<&Path> {
        self.parents.get(id as usize).map(PathBuf::as_path)
    }

    pub fn get_normalized(&self, id: u32) -> &str {
        self.normalized_parents
            .get(id as usize)
            .map(String::as_str)
            .unwrap_or("")
    }

    pub fn normalized_entries(&self) -> &[String] {
        &self.normalized_parents
    }

    /// Returns the set of all parent dir IDs located at or underneath `root_key`.
    pub fn matching_subtree_ids(&self, root_key: &str) -> HashSet<u32> {
        let prefix = if root_key.is_empty() {
            String::new()
        } else {
            format!("{root_key}/")
        };
        let mut set = HashSet::new();
        for (idx, norm) in self.normalized_parents.iter().enumerate() {
            if norm == root_key || (!prefix.is_empty() && norm.starts_with(&prefix)) {
                if let Ok(id) = u32::try_from(idx) {
                    set.insert(id);
                }
            }
        }
        set
    }

    pub fn clear(&mut self) {
        self.parents.clear();
        self.normalized_parents.clear();
        self.key_to_id.clear();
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

/// In-memory arena holding all indexed entries with deduplicated parent paths
/// and an O(1) inverted `children_by_parent` index for instant folder listing.
#[derive(Debug, Default)]
pub struct IndexArena {
    scanned_dirs: HashSet<String>,
    dir_pool: DirPool,
    entries: Vec<ArenaEntry>,
    id_to_index: HashMap<String, usize>,
    children_by_parent: HashMap<u32, Vec<usize>>,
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

    pub fn dir_pool(&self) -> &DirPool {
        &self.dir_pool
    }

    pub fn reconstruct_path(&self, entry: &ArenaEntry) -> PathBuf {
        match self.dir_pool.get(entry.parent_id) {
            Some(parent) => parent.join(&entry.name),
            None => PathBuf::from(&entry.name),
        }
    }

    pub fn normalized_full_path(&self, entry: &ArenaEntry) -> String {
        let parent = self.dir_pool.get_normalized(entry.parent_id);
        if parent.is_empty() {
            entry.name.clone()
        } else if parent == "/" {
            format!("/{}", entry.name)
        } else {
            format!("{parent}/{}", entry.name)
        }
    }

    pub fn entry_to_summary(&self, entry: &ArenaEntry) -> IndexedEntrySummary {
        IndexedEntrySummary {
            id: entry.id.clone(),
            name: entry.name.clone(),
            path: self.normalized_full_path(entry),
            kind: entry.kind,
            size: entry.size,
            mtime_ms: entry.mtime_ms,
            mime_type: entry.mime_type.clone(),
        }
    }

    pub fn finish_scan(&mut self, root: &str) {
        let root = normalize_dir_key(root);
        // Only trust directories observed during traversal, not future children of this root.
        for dir in self.dir_pool.normalized_entries() {
            if Path::new(dir).starts_with(&root) {
                self.scanned_dirs.insert(dir.clone());
            }
        }
        self.scanned_dirs.insert(root);
    }

    pub fn has_scan(&self, parent: &str) -> bool {
        let key = normalize_dir_key(parent);
        self.scanned_dirs.contains(&key)
    }

    /// Remove all indexed entries belonging to `root_path`.
    pub fn clear_root(&mut self, root_path: &Path) {
        let normalized_root = normalize_dir_key(&root_path.to_string_lossy());
        self.scanned_dirs.retain(|root| !Path::new(root).starts_with(&normalized_root));
        if self.entries.is_empty() {
            return;
        }
        let subtree_parents = self.dir_pool.matching_subtree_ids(&normalized_root);

        let mut kept = Vec::with_capacity(self.entries.len());
        let mut new_map = HashMap::with_capacity(self.entries.len());
        let mut new_pool = DirPool::new();
        let mut new_children: HashMap<u32, Vec<usize>> = HashMap::new();

        let old_entries = std::mem::take(&mut self.entries);
        for entry in old_entries {
            let belongs_to_root = subtree_parents.contains(&entry.parent_id)
                || self.normalized_full_path(&entry) == normalized_root;
            if !belongs_to_root {
                let parent = self
                    .dir_pool
                    .get(entry.parent_id)
                    .map(PathBuf::from)
                    .unwrap_or_default();
                let new_parent_id = new_pool.intern(&parent);
                let idx = kept.len();
                new_map.insert(entry.id.clone(), idx);
                new_children.entry(new_parent_id).or_default().push(idx);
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
        self.children_by_parent = new_children;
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
                let old_parent_id = self.entries[idx].parent_id;
                self.entries[idx] = arena_entry;
                if old_parent_id != parent_id {
                    self.detach_child_index(old_parent_id, idx);
                    self.children_by_parent.entry(parent_id).or_default().push(idx);
                }
            } else {
                let idx = self.entries.len();
                self.id_to_index.insert(id.clone(), idx);
                self.entries.push(arena_entry);
                self.children_by_parent.entry(parent_id).or_default().push(idx);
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
                    // A removed directory invalidates every cached listing below it.
                    if self.has_scan(&change.path) || self.id_to_index.get(&id)
                        .is_some_and(|&index| self.entries[index].kind == CanvasItemKind::Folder)
                    {
                        self.clear_root(path);
                    }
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
        let allowed_parents = root_path
            .map(normalize_dir_key)
            .filter(|r| !r.is_empty())
            .map(|root| self.dir_pool.matching_subtree_ids(&root));

        let mut matched_count = 0usize;
        let mut results = Vec::new();

        for entry in &self.entries {
            if let Some(ref allowed) = allowed_parents {
                if !allowed.contains(&entry.parent_id) {
                    continue;
                }
            }

            if matched_count >= offset && results.len() < limit {
                results.push(self.entry_to_summary(entry));
            }
            matched_count += 1;
        }

        (results, matched_count)
    }

    /// O(1) parent lookup + O(K log K) paginated direct children of `parent_path`
    /// from the inverted `children_by_parent` index, with O(D) recursive count.
    pub fn list_direct_children(
        &self,
        parent_path: &str,
        offset: usize,
        limit: usize,
        include_hidden: bool,
    ) -> (Vec<IndexedEntrySummary>, usize, usize, usize, usize) {
        let normalized_parent = normalize_dir_key(parent_path);
        let child_prefix = if normalized_parent.is_empty() {
            String::new()
        } else {
            format!("{normalized_parent}/")
        };

        let mut direct_indices: Vec<usize> = Vec::new();
        let mut direct_folder_count = 0usize;
        let mut direct_file_count = 0usize;

        if let Some(parent_id) = self.dir_pool.lookup_key(&normalized_parent)
            && let Some(indices) = self.children_by_parent.get(&parent_id)
        {
            direct_indices.reserve(indices.len());
            for &idx in indices {
                let entry = &self.entries[idx];
                if !include_hidden && is_ignored_entry_name(&entry.name) {
                    continue;
                }
                if entry.kind == CanvasItemKind::Folder {
                    direct_folder_count += 1;
                } else {
                    direct_file_count += 1;
                }
                direct_indices.push(idx);
            }
        }

        // O(D) over interned directories (tens of dirs instead of N files).
        let mut total_recursive_count = 0usize;
        for (dir_idx, norm) in self.dir_pool.normalized_entries().iter().enumerate() {
            if norm == &normalized_parent
                || (!child_prefix.is_empty() && norm.starts_with(&child_prefix))
            {
                if let Ok(dir_id) = u32::try_from(dir_idx)
                    && let Some(indices) = self.children_by_parent.get(&dir_id)
                {
                    if include_hidden {
                        total_recursive_count += indices.len();
                    } else {
                        for &idx in indices {
                            if !is_ignored_entry_name(&self.entries[idx].name) {
                                total_recursive_count += 1;
                            }
                        }
                    }
                }
            }
        }

        direct_indices.sort_by(|&a, &b| {
            let ea = &self.entries[a];
            let eb = &self.entries[b];
            child_sort_rank(ea.kind)
                .cmp(&child_sort_rank(eb.kind))
                .then_with(|| ea.name.to_lowercase().cmp(&eb.name.to_lowercase()))
        });

        let total_count = direct_indices.len();
        let page = direct_indices
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|idx| self.entry_to_summary(&self.entries[idx]))
            .collect();

        (
            page,
            total_count,
            direct_folder_count,
            direct_file_count,
            total_recursive_count,
        )
    }

    pub fn list_subtree_entries(&self, root_path: &str) -> Vec<IndexedEntrySummary> {
        let root_key = normalize_dir_key(root_path);
        let dir_ids = self.dir_pool.matching_subtree_ids(&root_key);
        if dir_ids.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for dir_id in dir_ids {
            if let Some(indices) = self.children_by_parent.get(&dir_id) {
                for &idx in indices {
                    if let Some(entry) = self.entries.get(idx) {
                        out.push(self.entry_to_summary(entry));
                    }
                }
            }
        }
        out
    }

    fn detach_child_index(&mut self, parent_id: u32, target_idx: usize) {
        if let Some(list) = self.children_by_parent.get_mut(&parent_id)
            && let Some(pos) = list.iter().position(|&i| i == target_idx)
        {
            list.swap_remove(pos);
        }
    }

    fn replace_child_index(&mut self, parent_id: u32, old_idx: usize, new_idx: usize) {
        if let Some(list) = self.children_by_parent.get_mut(&parent_id)
            && let Some(slot) = list.iter_mut().find(|slot| **slot == old_idx)
        {
            *slot = new_idx;
        }
    }

    fn remove_by_id(&mut self, id: &str) {
        let Some(idx) = self.id_to_index.remove(id) else {
            return;
        };
        let last_idx = self.entries.len() - 1;
        let removed = self.entries.swap_remove(idx);
        self.detach_child_index(removed.parent_id, idx);
        if idx < self.entries.len() {
            let moved_id = self.entries[idx].id.clone();
            let moved_parent_id = self.entries[idx].parent_id;
            self.id_to_index.insert(moved_id, idx);
            self.replace_child_index(moved_parent_id, last_idx, idx);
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
            let old_parent_id = self.entries[idx].parent_id;
            self.entries[idx] = entry;
            if old_parent_id != parent_id {
                self.detach_child_index(old_parent_id, idx);
                self.children_by_parent.entry(parent_id).or_default().push(idx);
            }
        } else {
            let idx = self.entries.len();
            self.id_to_index.insert(summary.id.clone(), idx);
            self.entries.push(entry);
            self.children_by_parent.entry(parent_id).or_default().push(idx);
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

/// Implementation of the core [`IndexSnapshotProvider`] trait backed by the
/// shared [`IndexArena`].
pub struct ArenaIndexSnapshotProvider(pub SharedIndexArena);

impl IndexSnapshotProvider for ArenaIndexSnapshotProvider {
    fn list_project_entries(&self, root_path: &str) -> Vec<IndexedEntrySummary> {
        match self.0.read() {
            Ok(arena) => arena.list_subtree_entries(root_path),
            Err(_) => {
                tracing::error!("index arena read lock poisoned during list_project_entries");
                Vec::new()
            }
        }
    }
}

/// Normalize path separators to forward slashes for stable cross-platform IDs
/// and prefix matching.
pub fn normalize_path_string(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn trim_trailing_slash(s: &str) -> &str {
    let trimmed = s.trim_end_matches('/');
    if trimmed.is_empty() && s.starts_with('/') {
        "/"
    } else {
        trimmed
    }
}

pub fn normalize_dir_key(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    trim_trailing_slash(&normalized).to_string()
}

/// Returns `true` for internal/VCS/OS metadata entries that should be skipped
/// during default folder browsing and scanning.
pub fn is_ignored_entry_name(name: &str) -> bool {
    matches!(
        name,
        ".filelane" | ".lane" | ".git" | "node_modules" | ".DS_Store" | "Thumbs.db" | "desktop.ini"
    )
}

fn child_sort_rank(kind: CanvasItemKind) -> u8 {
    match kind {
        CanvasItemKind::Folder | CanvasItemKind::Group => 0,
        CanvasItemKind::Image => 1,
        CanvasItemKind::Note => 2,
        CanvasItemKind::Archive => 3,
        CanvasItemKind::File => 4,
    }
}

pub(super) fn disk_summary(path: &Path, is_dir: bool, size: u64, mtime_ms: u64) -> IndexedEntrySummary {
    let (kind, mime_type) = classify_entry(path, is_dir);
    IndexedEntrySummary {
        id: stable_entry_id(path),
        name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        path: normalize_path_string(path),
        kind,
        size: if is_dir { 0 } else { size },
        mtime_ms,
        mime_type,
    }
}

/// Single-level listing for folders without a complete scan. Windows supplies
/// metadata in the enumeration records, avoiding an extra stat per child.
pub fn list_direct_children_from_disk(
    parent_path: &str,
    offset: usize,
    limit: usize,
    include_hidden: bool,
) -> Result<(Vec<IndexedEntrySummary>, usize, usize, usize, usize), String> {
    let dir = Path::new(parent_path);
    let mut direct = Vec::new();
    #[cfg(windows)]
    rf_win::listing::list_dir(dir, 512, &|| false, &mut |batch| {
        for entry in batch {
            if include_hidden || !is_ignored_entry_name(&entry.name) {
                direct.push(RawScannedEntry {
                    path: dir.join(entry.name.as_ref()),
                    is_dir: entry.is_dir(),
                    size: entry.size,
                    mtime_ms: entry.modified_ms.max(0) as u64,
                });
            }
        }
    }).map_err(|err| format!("无法读取目录 {parent_path} ({err:?})"))?;

    #[cfg(not(windows))]
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        if !include_hidden && is_ignored_entry_name(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        direct.push(RawScannedEntry {
            path: entry.path(),
            is_dir: meta.is_dir(),
            size: meta.len(),
            mtime_ms: meta.modified().map(system_time_to_ms).unwrap_or(0),
        });
    }

    let direct_folder_count = direct.iter().filter(|e| e.is_dir).count();
    let direct_file_count = direct.len() - direct_folder_count;
    // Compute the sort key once per name and hash only the requested page.
    direct.sort_by_cached_key(|entry| {
        let (kind, _) = classify_entry(&entry.path, entry.is_dir);
        let name = entry.path.file_name().unwrap_or_default().to_string_lossy();
        (child_sort_rank(kind), name.to_lowercase())
    });
    let total_count = direct.len();
    let page = direct.into_iter().skip(offset).take(limit)
        .map(|entry| disk_summary(&entry.path, entry.is_dir, entry.size, entry.mtime_ms))
        .collect();
    Ok((
        page,
        total_count,
        direct_folder_count,
        direct_file_count,
        total_count,
    ))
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
        #[cfg(windows)]
        Some(ext) if rf_win::design::is_design_ext(ext) =>
            (CanvasItemKind::Image, Some("application/x-filelane-design".into())),
        #[cfg(windows)]
        Some("psd" | "psb" | "pdd") => (CanvasItemKind::Image, Some("image/vnd.adobe.photoshop".into())),
        #[cfg(windows)]
        Some("arw" | "cr2" | "cr3" | "nef" | "dng") => (CanvasItemKind::Image, None),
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
    use std::time::Instant;

    #[test]
    fn inverted_parent_index_stays_consistent_after_remove_and_scales_to_20k_entries() {
        let mut arena = IndexArena::new();
        let mut batch = Vec::with_capacity(20_000);
        for dir_idx in 0..100 {
            let dir = format!("/root/dir_{dir_idx:03}");
            batch.push(RawScannedEntry {
                path: PathBuf::from(&dir),
                is_dir: true,
                size: 0,
                mtime_ms: 1000,
            });
            for file_idx in 0..199 {
                batch.push(RawScannedEntry {
                    path: PathBuf::from(format!("{dir}/file_{file_idx:03}.png")),
                    is_dir: false,
                    size: 1024,
                    mtime_ms: 1000,
                });
            }
        }
        arena.insert_batch(batch);
        assert_eq!(arena.total_count(), 20_000);

        let started = Instant::now();
        let (page, total, dirs, files, recursive) =
            arena.list_direct_children("/root/dir_042", 0, 24, false);
        let elapsed = started.elapsed();

        assert_eq!(total, 199);
        assert_eq!(page.len(), 24);
        assert_eq!(dirs, 0);
        assert_eq!(files, 199);
        assert_eq!(recursive, 199);
        assert!(
            elapsed.as_millis() < 50,
            "expected O(1) parent lookup over 20k entries to be fast, took {elapsed:?}"
        );

        // Remove an entry and ensure swap_remove updates children_by_parent cleanly.
        let remove_path = Path::new("/root/dir_042/file_000.png");
        let removed_id = stable_entry_id(remove_path);
        arena.remove_by_id(&removed_id);
        let (_, total_after, _, _, _) = arena.list_direct_children("/root/dir_042", 0, 24, false);
        assert_eq!(total_after, 198);
    }
}
