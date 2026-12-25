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

/// Check whether a non-empty cached thumbnail already exists on disk.
pub fn exists(path: &Path) -> bool {
    fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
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
}
