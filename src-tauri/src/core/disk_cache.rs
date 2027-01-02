use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Default persistent cache limit in bytes (from `rf_core::thumbcache::disk_limit_mb` on Windows).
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

/// Check whether a non-empty cached file already exists on disk.
pub fn file_exists_non_empty(path: &Path) -> bool {
    fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

/// Check whether a cached file exists and is not older than `source_mtime_ms`.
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
    // When the source has a known revision, an unavailable or pre-epoch cache
    // timestamp is not proof of freshness. Regenerate this entry only.
    let Ok(modified) = meta.modified() else {
        return false;
    };
    let Ok(duration) = modified.duration_since(UNIX_EPOCH) else {
        return false;
    };
    duration.as_millis() as u64 >= source_mtime_ms
}

/// Select oldest cached files to evict so total size fits within `limit_bytes`.
/// Reuses `rf_win::thumb_disk::eviction_victims` on Windows when `limit_bytes > 0`.
pub fn select_eviction_victims(
    entries: &[(PathBuf, u64, SystemTime)],
    limit_bytes: u64,
) -> Vec<PathBuf> {
    if limit_bytes == 0 {
        return entries.iter().map(|(p, _, _)| p.clone()).collect();
    }
    #[cfg(windows)]
    {
        rf_win::thumb_disk::eviction_victims(entries, limit_bytes)
    }
    #[cfg(not(windows))]
    {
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pre_epoch_cache_does_not_satisfy_a_known_newer_source() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("thumb.png");
        let file = fs::File::create(&cache).unwrap();
        file.set_len(3).unwrap();
        file.set_modified(UNIX_EPOCH - std::time::Duration::from_secs(60)).unwrap();
        drop(file);
        assert!(!is_fresh(&cache, 1000));
        assert!(is_fresh(&cache, 0)); // Existing presence-only policy.
        assert_eq!(fs::metadata(&cache).unwrap().len(), 3);
    }

    #[test]
    fn is_fresh_invalidates_immediately_when_source_is_newer() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("thumb.png");
        fs::write(&cache, b"png").unwrap();
        let cache_ms = fs::metadata(&cache)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        assert!(is_fresh(&cache, cache_ms));
        assert!(is_fresh(&cache, cache_ms.saturating_sub(500)));
        // Even a 100ms newer source edit must invalidate the cached thumbnail.
        assert!(!is_fresh(&cache, cache_ms + 100));
    }
}
