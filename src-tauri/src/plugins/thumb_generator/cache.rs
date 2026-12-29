use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use sha2::{Digest, Sha256};

use crate::core::{disk_cache, preview};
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

/// Compute the mirrored thumbnail root directory inside a project folder.
pub fn project_thumb_root(project_root: &Path) -> PathBuf {
    preview::project_thumb_root(project_root)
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
    preview::short_id_for_source(&source_id)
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
        && let Some(rel) = preview::relative_path_in_project(root, Path::new(src))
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
    disk_cache::file_exists_non_empty(path)
}

/// Check whether a cached thumbnail exists and is not older than `source_mtime_ms`.
/// When `source_mtime_ms` is 0, presence and non-zero size are sufficient.
pub fn is_fresh(path: &Path, source_mtime_ms: u64) -> bool {
    disk_cache::is_fresh(path, source_mtime_ms)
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
    disk_cache::default_disk_limit_bytes()
}

/// Prune oldest cached PNG thumbnails in `cache_dir/thumbnails` to stay within `limit_bytes`.
/// Reuses `core::disk_cache::select_eviction_victims`.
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
    let victims = disk_cache::select_eviction_victims(&entries, limit_bytes);
    let mut removed = 0usize;
    for path in victims {
        if fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum CacheRequest {
    Stats,
    Clear,
}

#[derive(Default, serde::Serialize)]
pub struct CacheStats {
    files: usize,
    bytes: u64,
    removed: usize,
    failed: usize,
}

fn real_dir(path: &Path) -> std::io::Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Ok(false);
        }
    }
    Ok(meta.is_dir())
}

// Only the global hash-based layout is managed here. Never follow project paths.
pub fn manage_global(dir: &Path, clear: bool) -> std::io::Result<CacheStats> {
    let mut stats = CacheStats::default();
    if !real_dir(dir)? {
        return Ok(stats);
    }
    for tier in ["lod0", "lod1", "lod2", "original"] {
        let folder = dir.join(tier);
        if !real_dir(&folder)? {
            continue;
        }
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("png")
                || !path.file_stem().and_then(|s| s.to_str())
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                || !entry.file_type()?.is_file()
            {
                continue;
            }
            let size = entry.metadata()?.len();
            if clear {
                match fs::remove_file(path) {
                    Ok(()) => {
                        stats.removed += 1;
                        continue;
                    }
                    Err(_) => stats.failed += 1,
                }
            }
            stats.files += 1;
            stats.bytes += size;
        }
    }
    Ok(stats)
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
    fn clear_only_global_hash_thumbnails() {
        let dir = tempfile::tempdir().unwrap();
        let lod = dir.path().join("lod1");
        fs::create_dir(&lod).unwrap();
        let cached = lod.join(format!("{}.png", "b".repeat(64)));
        fs::write(&cached, b"png").unwrap();
        fs::write(lod.join("private.png"), b"original").unwrap();
        assert_eq!(manage_global(dir.path(), false).unwrap().bytes, 3);
        assert_eq!(manage_global(dir.path(), true).unwrap().removed, 1);
        assert!(lod.join("private.png").exists());
        assert!(!cached.exists());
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
