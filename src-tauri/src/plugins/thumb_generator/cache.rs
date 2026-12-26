use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use sha2::{Digest, Sha256};

use crate::shared::domain::{LodLevel, ThumbTaskDescriptor};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Maximum pixel dimension (width or height) for each LOD tier.
pub fn target_max_dim(lod: LodLevel) -> u32 {
    match lod {
        LodLevel::Lod0 => 64,
        LodLevel::Lod1 => 256,
        LodLevel::Lod2 => 1024,
        LodLevel::Original => 2048,
    }
}

/// Cache subdirectory name for each LOD tier.
pub fn lod_dir_name(lod: LodLevel) -> &'static str {
    match lod {
        LodLevel::Lod0 => "lod0",
        LodLevel::Lod1 => "lod1",
        LodLevel::Lod2 => "lod2",
        LodLevel::Original => "original",
    }
}

/// Compute a deterministic SHA-256 hex cache key from source identity, mtime, and LOD.
pub fn cache_key(job: &ThumbTaskDescriptor) -> String {
    let source_id = if let Some(archive) = &job.archive_source {
        format!("archive:{}::{}", archive.archive_path, archive.entry_path)
    } else if let Some(path) = &job.source_path {
        path.clone()
    } else {
        job.id.clone()
    };

    let mut hasher = Sha256::new();
    hasher.update(source_id.as_bytes());
    hasher.update(b":");
    hasher.update(job.mtime_ms.to_string().as_bytes());
    hasher.update(b":");
    hasher.update(lod_dir_name(job.target_lod).as_bytes());
    let digest = hasher.finalize();

    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Resolve the persistent disk cache path for a thumbnail job.
pub fn cache_path(cache_dir: &Path, job: &ThumbTaskDescriptor) -> PathBuf {
    cache_dir
        .join("thumbnails")
        .join(lod_dir_name(job.target_lod))
        .join(format!("{}.png", cache_key(job)))
}

/// Strip `project_root` from `source_path` (case-insensitive on Windows) and
/// normalize separators into relative components. Returns `None` if `source_path`
/// is outside `project_root` or inside `.filelane/`.
fn relative_path_in_project(project_root: &Path, source_path: &Path) -> Option<PathBuf> {
    if let Ok(rel) = source_path.strip_prefix(project_root) {
        if rel.as_os_str().is_empty() {
            return None;
        }
        if rel
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".filelane"))
        {
            return None;
        }
        return Some(rel.to_path_buf());
    }

    #[cfg(windows)]
    {
        let root_norm = project_root
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        let src_str = source_path.to_string_lossy().replace('/', "\\");
        let src_lower = src_str.to_lowercase();
        if let Some(rest) = src_lower.strip_prefix(&root_norm)
            && let Some(stripped) = rest.strip_prefix('\\')
            && !stripped.is_empty()
        {
            let original_rel = &src_str[root_norm.len() + 1..];
            let rel = PathBuf::from(original_rel);
            if rel
                .components()
                .any(|c| c.as_os_str().eq_ignore_ascii_case(".filelane"))
            {
                return None;
            }
            return Some(rel);
        }
    }

    None
}

/// Compute the mirrored thumbnail root directory inside a project folder.
pub fn project_thumb_root(project_root: &Path) -> PathBuf {
    project_root.join(".filelane").join("thumbnails")
}

/// Compute a short deterministic 8-char hex ID from the source identity (path or
/// archive entry) so thumbnail filenames remain stable without a random UUID.
pub fn short_source_id(job: &ThumbTaskDescriptor) -> String {
    let source_id = if let Some(archive) = &job.archive_source {
        format!("archive:{}::{}", archive.archive_path, archive.entry_path)
    } else if let Some(path) = &job.source_path {
        path.replace('\\', "/").to_lowercase()
    } else {
        job.id.clone()
    };

    let mut hasher = Sha256::new();
    hasher.update(source_id.as_bytes());
    let digest = hasher.finalize();

    let mut hex = String::with_capacity(8);
    for byte in &digest[..4] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Resolve the thumbnail cache path, mirroring the exact project folder
/// structure directly under `<project_root>/.filelane/thumbnails/<relative_dir>/`
/// with `<filename>.<id>.<lod>.png` (no leading LOD directory).
pub fn resolve_cache_path(
    global_cache_dir: &Path,
    project_root: Option<&Path>,
    job: &ThumbTaskDescriptor,
) -> PathBuf {
    if job.archive_source.is_none()
        && let Some(root) = project_root
        && let Some(src) = job.source_path.as_deref()
        && let Some(rel) = relative_path_in_project(root, Path::new(src))
    {
        let mut mirrored = project_thumb_root(root).join(rel);
        let id = short_source_id(job);
        let lod = lod_dir_name(job.target_lod);
        let file_name = mirrored
            .file_name()
            .map(|n| format!("{}.{id}.{lod}.png", n.to_string_lossy()))
            .unwrap_or_else(|| format!("{id}.{lod}.png"));
        mirrored.set_file_name(file_name);
        return mirrored;
    }
    cache_path(global_cache_dir, job)
}

/// Check whether a non-empty cached thumbnail already exists on disk.
pub fn exists(path: &Path) -> bool {
    fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

/// Check whether a cached thumbnail exists and is not older than `source_mtime_ms`.
/// When `source_mtime_ms` is 0, presence and non-zero size are sufficient.
pub fn is_fresh(path: &Path, source_mtime_ms: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() == 0 {
        return false;
    }
    if source_mtime_ms == 0 {
        return true;
    }
    let Ok(modified) = meta.modified() else {
        return true;
    };
    let Ok(duration) = modified.duration_since(std::time::UNIX_EPOCH) else {
        return true;
    };
    // Allow 2s filesystem timestamp granularity tolerance.
    duration.as_millis() as u64 + 2000 >= source_mtime_ms
}

/// Atomically persist encoded thumbnail bytes to `path` using a sibling temp file + rename.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Thumbnail cache path '{}' has no parent dir", path.display()))?;
    fs::create_dir_all(parent).map_err(|err| {
        format!(
            "Failed to create thumbnail cache directory '{}': {err}",
            parent.display()
        )
    })?;

    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("thumb");
    let tmp_path = parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));

    fs::write(&tmp_path, bytes).map_err(|err| {
        format!(
            "Failed to write temp thumbnail '{}': {err}",
            tmp_path.display()
        )
    })?;

    match fs::rename(&tmp_path, path) {
        Ok(()) => Ok(()),
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            if exists(path) {
                Ok(())
            } else {
                Err(format!(
                    "Failed to finalize thumbnail cache file '{}': {err}",
                    path.display()
                ))
            }
        }
    }
}

/// Default persistent thumbnail disk cache limit in bytes (from `rf_core::thumbcache::DISK_DEFAULT_MB` on Windows).
pub fn default_disk_limit_bytes() -> u64 {
    #[cfg(windows)]
    {
        u64::from(rf_core::thumbcache::disk_limit_mb(None)) * 1024 * 1024
    }
    #[cfg(not(windows))]
    {
        512 * 1024 * 1024
    }
}

/// Prune oldest cached PNG thumbnails in `cache_dir/thumbnails` to stay within `limit_bytes`.
/// Reuses `rf_win::thumb_disk::eviction_victims` on Windows.
pub fn prune_cache_dir(cache_dir: &Path, limit_bytes: u64) -> usize {
    let root = cache_dir.join("thumbnails");
    let Ok(lod_dirs) = fs::read_dir(&root) else {
        return 0;
    };
    let mut entries: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    for lod_entry in lod_dirs.flatten() {
        let Ok(files) = fs::read_dir(lod_entry.path()) else {
            continue;
        };
        for file_entry in files.flatten() {
            let path = file_entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("png") {
                continue;
            }
            let Ok(meta) = file_entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            entries.push((path, meta.len(), mtime));
        }
    }
    let victims = select_eviction_victims(&entries, limit_bytes);
    let mut removed = 0usize;
    for path in victims {
        if fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(windows)]
fn select_eviction_victims(
    entries: &[(PathBuf, u64, std::time::SystemTime)],
    limit_bytes: u64,
) -> Vec<PathBuf> {
    rf_win::thumb_disk::eviction_victims(entries, limit_bytes)
}

#[cfg(not(windows))]
fn select_eviction_victims(
    entries: &[(PathBuf, u64, std::time::SystemTime)],
    limit_bytes: u64,
) -> Vec<PathBuf> {
    let mut total: u64 = entries.iter().map(|(_, len, _)| *len).sum();
    if total <= limit_bytes {
        return Vec::new();
    }
    let mut sorted = entries.to_vec();
    sorted.sort_by_key(|(_, _, mtime)| *mtime);
    let mut victims = Vec::new();
    for (path, len, _) in sorted {
        if total <= limit_bytes {
            break;
        }
        total = total.saturating_sub(len);
        victims.push(path);
    }
    victims
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_lod_dimensions() {
        assert_eq!(target_max_dim(LodLevel::Lod0), 64);
        assert_eq!(target_max_dim(LodLevel::Lod1), 256);
        assert_eq!(target_max_dim(LodLevel::Lod2), 1024);
        assert_eq!(target_max_dim(LodLevel::Original), 2048);
    }

    #[test]
    fn cache_key_changes_with_lod_and_mtime() {
        let base = ThumbTaskDescriptor {
            id: "item-1".to_string(),
            source_path: Some("/tmp/a.png".to_string()),
            archive_source: None,
            mtime_ms: 1000,
            target_lod: LodLevel::Lod0,
        };
        let mut newer = base.clone();
        newer.mtime_ms = 2000;
        let mut higher = base.clone();
        higher.target_lod = LodLevel::Lod1;

        assert_eq!(cache_key(&base), cache_key(&base));
        assert_ne!(cache_key(&base), cache_key(&newer));
        assert_ne!(cache_key(&base), cache_key(&higher));
        assert_eq!(cache_key(&base).len(), 64);
    }

    #[test]
    fn mirrors_project_folder_structure_for_thumbnails() {
        let global = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        let src_inside = proj.path().join("平面设计").join("制作").join("poster.psd");
        let job_inside = ThumbTaskDescriptor {
            id: "item-psd".to_string(),
            source_path: Some(src_inside.to_string_lossy().to_string()),
            archive_source: None,
            mtime_ms: 1000,
            target_lod: LodLevel::Lod1,
        };

        let resolved = resolve_cache_path(global.path(), Some(proj.path()), &job_inside);
        let id = short_source_id(&job_inside);
        let expected = proj
            .path()
            .join(".filelane")
            .join("thumbnails")
            .join("平面设计")
            .join("制作")
            .join(format!("poster.psd.{id}.lod1.png"));
        assert_eq!(resolved, expected);

        // Files outside the project root fall back to the global app cache.
        let external = ThumbTaskDescriptor {
            id: "item-ext".to_string(),
            source_path: Some("/outside/dir/photo.jpg".to_string()),
            archive_source: None,
            mtime_ms: 1000,
            target_lod: LodLevel::Lod1,
        };
        assert_eq!(
            resolve_cache_path(global.path(), Some(proj.path()), &external),
            cache_path(global.path(), &external)
        );
    }

    #[test]
    fn prunes_oldest_png_files_to_limit() {
        let dir = tempfile::tempdir().unwrap();
        let lod_dir = dir.path().join("thumbnails").join("lod0");
        fs::create_dir_all(&lod_dir).unwrap();
        let old = lod_dir.join("old.png");
        let new = lod_dir.join("new.png");
        fs::write(&old, vec![0u8; 64]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::write(&new, vec![0u8; 64]).unwrap();

        // rf_win::thumb_disk::eviction_victims evicts until remaining bytes <= 90% of limit.
        let removed = prune_cache_dir(dir.path(), 80);
        assert_eq!(removed, 1);
        assert!(!old.exists());
        assert!(new.exists());
    }
}
