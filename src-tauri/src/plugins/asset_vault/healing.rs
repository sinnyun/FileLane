//! 4-level anti-broken-link self-healing for indexed asset sources:
//! 1. Online `notify` watcher (300ms debouncer)
//! 2. Windows NTFS USN / `file_id` + `volume_serial` self-healing
//! 3. Cross-drive / NAS `fast_hash` (size + head/mid/tail 4KB SHA-256) relink
//! 4. Offline volume detection & automatic online recovery

use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebouncedEventKind, Debouncer, new_debouncer};
use sha2::{Digest, Sha256};

use crate::core::EventBus;
use crate::shared::domain::{AssetOnlineStatus, AssetSourceRoot};
use crate::shared::protocol::{AssetVaultEntriesChangedPayload, events};

use super::db::VaultDb;

const SAMPLE_LEN: usize = 4096;

/// Compute `fast_hash`: SHA-256 of file size + head 4KB + middle 4KB + tail 4KB.
pub fn compute_fast_hash(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());

    let mut buf = [0u8; SAMPLE_LEN];
    let read_head = file.read(&mut buf).ok()?;
    hasher.update(&buf[..read_head]);

    if size > (SAMPLE_LEN as u64) * 2 {
        let mid = size / 2 - (SAMPLE_LEN as u64 / 2);
        if file.seek(SeekFrom::Start(mid)).is_ok()
            && let Ok(n) = file.read(&mut buf)
        {
            hasher.update(&buf[..n]);
        }
    }
    if size > SAMPLE_LEN as u64 {
        let tail = size.saturating_sub(SAMPLE_LEN as u64);
        if file.seek(SeekFrom::Start(tail)).is_ok()
            && let Ok(n) = file.read(&mut buf)
        {
            hasher.update(&buf[..n]);
        }
    }
    let hex = format!("{:x}", hasher.finalize());
    Some(hex[..32].to_string())
}

/// Return the NTFS/FAT volume serial number for `path` as uppercase hex (e.g. `"A1B2C3D4"`).
pub fn get_volume_serial(path: &Path) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;

        let root = extract_volume_root(path)?;
        let wide: Vec<u16> = root
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut serial: u32 = 0;
        let mut max_comp: u32 = 0;
        let mut flags: u32 = 0;
        // SAFETY: `wide` is NUL-terminated UTF-16 valid for the call; output pointers are valid stack refs.
        let ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                std::ptr::null_mut(),
                0,
                &mut serial,
                &mut max_comp,
                &mut flags,
                std::ptr::null_mut(),
                0,
            )
        };
        if ok != 0 {
            return Some(format!("{serial:08X}"));
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// Return the stable NTFS File ID for `path` when available.
pub fn get_file_id(path: &Path) -> Option<String> {
    #[cfg(windows)]
    {
        let os_path = crate::core::win_path::to_os_path(path);
        rf_win::usn::file_id(&os_path).map(|id| format!("{id:016X}"))
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// Enumerate currently mounted volume serial numbers (Windows).
pub fn mounted_volume_serials() -> HashSet<String> {
    let mut set = HashSet::new();
    #[cfg(windows)]
    {
        for letter in b'A'..=b'Z' {
            let root = format!("{}:\\", letter as char);
            if let Some(serial) = get_volume_serial(Path::new(&root)) {
                set.insert(serial);
            }
        }
    }
    set
}

#[cfg(windows)]
fn extract_volume_root(path: &Path) -> Option<PathBuf> {
    let s = path.to_string_lossy();
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return Some(PathBuf::from(format!("{}:\\", bytes[0] as char)));
    }
    None
}

/// Check indexed entries for offline volumes and missing files, and attempt
/// to relink missing entries via `(volume_serial, file_id)` or `(size_bytes, fast_hash)`
/// against `search_dirs`.
pub fn health_check_and_relink(
    db: &VaultDb,
    search_dirs: &[PathBuf],
) -> Result<(u64, u64, u64), String> {
    let rows = db.list_indexed_for_health_check()?;
    if rows.is_empty() {
        return Ok((0, 0, 0));
    }

    let mounted = mounted_volume_serials();
    let mut checked = 0u64;
    let mut relinked = 0u64;
    let mut offline_updated = 0u64;

    let mut missing_by_file_id: HashMap<(String, String), String> = HashMap::new();
    let mut missing_by_hash: HashMap<(u64, String), String> = HashMap::new();

    for (id, source_path, vol_serial, file_id, fast_hash, size_bytes, prev_status) in rows {
        checked += 1;
        let path = Path::new(&source_path);
        if path.exists() {
            if prev_status != AssetOnlineStatus::Online {
                db.set_entry_status(&id, AssetOnlineStatus::Online)?;
                offline_updated += 1;
            }
            continue;
        }

        // Volume unmounted -> keep cached thumb/tags/colors searchable in offline mode
        let is_offline = if !mounted.is_empty() {
            if let Some(vs) = &vol_serial {
                !mounted.contains(vs)
            } else if let Some(vs_now) = get_volume_serial(path) {
                !mounted.contains(&vs_now)
            } else {
                false
            }
        } else {
            false
        };

        if is_offline {
            if prev_status != AssetOnlineStatus::Offline {
                db.set_entry_status(&id, AssetOnlineStatus::Offline)?;
                offline_updated += 1;
            }
            continue;
        }

        if prev_status != AssetOnlineStatus::Missing {
            db.set_entry_status(&id, AssetOnlineStatus::Missing)?;
        }
        if let (Some(vs), Some(fid)) = (vol_serial, file_id) {
            missing_by_file_id.insert((vs, fid), id.clone());
        }
        if let Some(fh) = fast_hash
            && !fh.is_empty()
            && size_bytes > 0
        {
            missing_by_hash.insert((size_bytes, fh), id);
        }
    }

    if !search_dirs.is_empty() && (!missing_by_file_id.is_empty() || !missing_by_hash.is_empty()) {
        for dir in search_dirs {
            if !dir.is_dir() {
                continue;
            }
            let walker = ignore::WalkBuilder::new(dir)
                .hidden(false)
                .git_ignore(false)
                .build();
            for dent in walker.flatten() {
                let p = dent.path();
                if !p.is_file() {
                    continue;
                }
                let Ok(meta) = p.metadata() else {
                    continue;
                };
                let size = meta.len();

                let mut matched_id: Option<String> = None;
                if !missing_by_file_id.is_empty()
                    && let (Some(vs), Some(fid)) = (get_volume_serial(p), get_file_id(p))
                    && let Some(eid) = missing_by_file_id.remove(&(vs, fid))
                {
                    matched_id = Some(eid);
                }

                if matched_id.is_none()
                    && !missing_by_hash.is_empty()
                    && missing_by_hash.keys().any(|(s, _)| *s == size)
                    && let Some(fh) = compute_fast_hash(p)
                    && let Some(eid) = missing_by_hash.remove(&(size, fh))
                {
                    matched_id = Some(eid);
                }

                if let Some(eid) = matched_id {
                    let path_str = p.to_string_lossy().into_owned();
                    let title = p.file_stem().map(|s| s.to_string_lossy().into_owned());
                    db.update_entry_path(
                        &eid,
                        &path_str,
                        title.as_deref(),
                        AssetOnlineStatus::Online,
                    )?;
                    relinked += 1;
                }
            }
        }
    }

    Ok((checked, relinked, offline_updated))
}

pub struct SourceWatcherHandle {
    _debouncer: Debouncer<RecommendedWatcher>,
}

/// Mount a 300ms debounced watcher for an indexed `watch_folder` source.
pub fn watch_source(
    source: &AssetSourceRoot,
    db: Arc<VaultDb>,
    events: Arc<EventBus>,
    media: Arc<crate::core::services::AssetMediaRegistry>,
) -> Option<SourceWatcherHandle> {
    let root_str = source.root_path.as_deref()?;
    let root = PathBuf::from(root_str);
    if !root.is_dir() {
        return None;
    }

    let source = source.clone();
    let vault_id = db.vault_id.clone();
    let mut debouncer = new_debouncer(
        Duration::from_millis(300),
        move |res: notify_debouncer_mini::DebounceEventResult| {
            let evts = match res {
                Ok(notify_debouncer_mini::DebouncedEventBatch::Events(batch)) => batch,
                _ => return,
            };
            if !db.indexed_source_exists(&source.id).unwrap_or(false) {return}
            let mut changed_ids = Vec::new();
            let mut records = Vec::new();
            let now = super::db::now_rfc3339();
            let mut seen = HashSet::new();
            for ev in evts {
                if !matches!(ev.kind, DebouncedEventKind::Any) { continue; }
                let p = ev.path;
                if !p.exists() {
                    let id = super::pipeline::stable_indexed_id(&source.id, &p.to_string_lossy());
                    if let Ok(Some(entry)) = db.get_entry(&id)
                        && entry.source_path.as_deref().is_some_and(|path| !Path::new(path).exists())
                    {
                        let _ = db.set_entry_status(&id, AssetOnlineStatus::Missing);
                        changed_ids.push(id);
                    }
                    continue;
                }
                for item in ignore::WalkBuilder::new(&p).hidden(false).git_ignore(false).follow_links(false).build().flatten() {
                    let path = item.path();
                    if !path.is_file() || path.starts_with(db.vault_dir.join(".thumbs"))
                        || matches!(path.file_name().and_then(|n| n.to_str()), Some("vault.db" | "vault.db-wal" | "vault.db-shm" | "vault.json"))
                        || !seen.insert(path.to_path_buf()) { continue; }
                    if let Some(rec) = super::pipeline::build_indexed_record(path, &source.id,
                        source.volume_serial.as_deref(), &media, &[], "", &[], &now) {
                        records.push(rec);
                    }
                }
            }
            for chunk in records.chunks(1000) {
                if let Ok(ids) = db.merge_indexed(chunk) { changed_ids.extend(ids); }
            }
            if !changed_ids.is_empty() && db.indexed_source_exists(&source.id).unwrap_or(false) {
                events.emit(
                    events::ASSET_VAULT_ENTRIES_CHANGED,
                    &AssetVaultEntriesChangedPayload {
                        vault_id: vault_id.clone(),
                        reason: "watch".to_string(),
                        ids: Some(changed_ids),
                    },
                );
            }
        },
    )
    .ok()?;

    debouncer
        .watcher()
        .watch(&root, RecursiveMode::Recursive)
        .ok()?;
    Some(SourceWatcherHandle {
        _debouncer: debouncer,
    })
}
