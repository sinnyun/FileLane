//! 3-stage asynchronous ingestion pipeline for the Unified Asset Vault:
//! - Stage 1: Fast parallel scan + header-only image dimensions + SQLite batch insert (1000/tx)
//! - Stage 2: Viewport-priority WebP thumbnailing (handled by `thumbs.rs`)
//! - Stage 3: Low-priority background `fast_hash` + plugin `AssetMetaExtractor` enrichment

use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::UNIX_EPOCH;

use crate::core::EventBus;
use crate::core::services::AssetMediaRegistry;
use crate::shared::domain::{
    AssetDiskIdentity, AssetOnlineStatus, AssetSourceRoot, AssetStorageMode, AssetThumbState,
    PublicArchiveEntry, PublicArchiveFileMeta, PublicArchiveKind,
};
use crate::shared::protocol::{
    AssetVaultEntriesChangedPayload, AssetVaultScanProgressPayload, events,
};

use super::db::{NewEntryRecord, VaultDb, now_rfc3339, tokenize_path};
use super::healing::{compute_fast_hash, get_file_id, get_volume_serial};

const BATCH_SIZE: usize = 1000;

/// A pinned source has no root watcher. In particular, linking a single file
/// must never turn into a scan of its siblings on startup or manual refresh.
pub(super) fn link_paths(
    db: &VaultDb,
    media: &AssetMediaRegistry,
    req: crate::shared::protocol::AssetVaultImportManagedRequest,
) -> Result<Vec<PublicArchiveEntry>, String> {
    use crate::shared::{domain::AssetSourceKind, protocol::AssetBatchMutation};
    use crate::core::{fs_walk::check_library_ancestors, public_archive::storage::collect_files};
    const PINNED: &str = "pinned-files";
    let paths = crate::core::file_drag::paths_for_drag(req.paths.unwrap_or_default())?;
    let root = db.vault_dir.canonicalize().map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for path in paths {
        check_library_ancestors(&path).map_err(|e| e.to_string())?;
        let real = path.canonicalize().map_err(|e| format!("{}：{e}", path.display()))?;
        if real.starts_with(&root) || root.starts_with(&real) {
            return Err("不能链接资产库自身、库内文件或上级目录".into());
        }
        collect_files(&path, &mut files)?;
    }
    let now = now_rfc3339();
    let mut records = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for file in files {
        if file.is_dir() { continue; }
        let path = file.to_string_lossy();
        if !seen.insert(stable_indexed_id(PINNED, &path)) { continue; }
        let mut record = build_indexed_record(
            &file, PINNED, get_volume_serial(&file).as_deref(), media, &req.tags,
            req.group.as_deref().unwrap_or_default(), &req.folder_ids, &now,
        ).ok_or_else(|| format!("无法读取：{path}"))?;
        if let Some(id) = db.find_entry_by_path(&path)? {
            record.entry.id = id;
        }
        records.push(record);
    }
    if records.is_empty() { return Err("没有可链接的文件".into()); }
    db.upsert_source(&AssetSourceRoot {
        id: PINNED.into(), name: "链接文件".into(), kind: AssetSourceKind::Pinned,
        mode: AssetStorageMode::Indexed, root_path: None, volume_serial: None,
        watch_enabled: Some(false),
    })?;
    db.merge_indexed(&records)?;
    let ids: Vec<_> = records.into_iter().map(|r| r.entry.id).collect();
    if !req.tags.is_empty() || !req.folder_ids.is_empty() {
        db.batch_mutate(&AssetBatchMutation {
            ids: ids.clone(), add_tags: Some(req.tags), add_folder_ids: Some(req.folder_ids),
            ..Default::default()
        })?;
    }
    let mut entries = Vec::with_capacity(ids.len());
    for chunk in ids.chunks(BATCH_SIZE) {
        entries.extend(db.fetch_window(chunk)?);
    }
    Ok(entries)
}

/// Run Stage 1 ingestion for an indexed source (`watch_folder` or `pinned`).
pub fn scan_indexed_source(
    db: Arc<VaultDb>,
    media: Arc<AssetMediaRegistry>,
    events: Arc<EventBus>,
    source: AssetSourceRoot,
    task_id: String,
    default_tags: Vec<String>,
    default_category: String,
    default_folder_ids: Vec<String>,
    cancel: Arc<AtomicBool>,
) -> Result<u64, String> {
    let root_str = source
        .root_path
        .as_deref()
        .ok_or("索引源缺少路径")?;
    if !db.indexed_source_exists(&source.id)? || cancel.load(Ordering::Relaxed) { return Ok(0); }
    if source.kind == crate::shared::domain::AssetSourceKind::EagleLibrary {
        let report = super::eagle::apply(&db, &media, super::eagle::Mode::Rescan, super::eagle::EagleRequest {
            path: root_str.into(), vault_id: db.vault_id.clone(), folder_id: None, source_id: Some(source.id.clone()),
        });
        events.emit(events::ASSET_VAULT_SCAN_PROGRESS, &AssetVaultScanProgressPayload {
            vault_id: db.vault_id.clone(), task_id, source_id: source.id, phase: if report.is_ok() {"done"} else {"error"}.into(),
            processed: report.as_ref().map(|r|(r.imported+r.existing) as u64).unwrap_or(0), total:None, message:report.as_ref().err().cloned(),
        });
        let report=report?;
        events.emit(events::ASSET_VAULT_ENTRIES_CHANGED,&AssetVaultEntriesChangedPayload {vault_id:db.vault_id.clone(),reason:"scan".into(),ids:None});
        return Ok((report.existing+report.imported) as u64);
    }
    let root = PathBuf::from(root_str);
    if !root.exists() {
        return Err(format!("路径不存在：{}", root.display()));
    }

    let vol_serial = source
        .volume_serial
        .clone()
        .or_else(|| get_volume_serial(&root));
    let now = now_rfc3339();
    let mut processed = 0u64;
    let mut batch: Vec<NewEntryRecord> = Vec::with_capacity(BATCH_SIZE);

    let emit_progress = |phase: &str, count: u64, msg: Option<String>| {
        events.emit(
            events::ASSET_VAULT_SCAN_PROGRESS,
            &AssetVaultScanProgressPayload {
                vault_id: db.vault_id.clone(),
                task_id: task_id.clone(),
                source_id: source.id.clone(),
                phase: phase.to_string(),
                processed: count,
                total: None,
                message: msg,
            },
        );
    };

    emit_progress("scanning", 0, Some(format!("正在扫描 {}", source.name)));

    let walker = ignore::WalkBuilder::new(&root)
        .hidden(false)
        .git_ignore(false)
        .follow_links(false)
        .build();

    let thumbs = db.vault_dir.join(".thumbs");
    for (position,dent) in walker.flatten().enumerate() {
        if cancel.load(Ordering::Relaxed) || (position%64==0 && !db.indexed_source_exists(&source.id)?) {
            emit_progress("done",processed,Some("索引已停止".into()));
            return Ok(0);
        }
        let path = dent.path();
        if !path.is_file() || path.starts_with(&thumbs) {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str())
            && matches!(name, "vault.db" | "vault.db-wal" | "vault.db-shm" | "vault.json")
        {
            continue;
        }

        let Some(rec) = build_indexed_record(
            path,
            &source.id,
            vol_serial.as_deref(),
            &media,
            &default_tags,
            &default_category,
            &default_folder_ids,
            &now,
        ) else {
            continue;
        };

        batch.push(rec);
        processed += 1;

        if batch.len() >= BATCH_SIZE {
            db.merge_indexed(&batch)?;
            batch.clear();
            if !db.indexed_source_exists(&source.id)? {emit_progress("done",processed,Some("索引来源已移除".into()));return Ok(0)}
            emit_progress("scanning", processed, None);
            events.emit(
                events::ASSET_VAULT_ENTRIES_CHANGED,
                &AssetVaultEntriesChangedPayload {
                    vault_id: db.vault_id.clone(),
                    reason: "scan".to_string(),
                    ids: None,
                },
            );
        }
    }

    if !batch.is_empty() {
        db.merge_indexed(&batch)?;
        batch.clear();
    }

    if !db.indexed_source_exists(&source.id)? || cancel.load(Ordering::Relaxed) {
        emit_progress("done",processed,Some("索引已停止".into()));
        return Ok(0);
    }
    emit_progress("done", processed, Some(format!("已完成扫描，共 {processed} 项")));
    events.emit(
        events::ASSET_VAULT_ENTRIES_CHANGED,
        &AssetVaultEntriesChangedPayload {
            vault_id: db.vault_id.clone(),
            reason: "scan".to_string(),
            ids: None,
        },
    );

    // Spawn Stage 3 low-priority enrichment in background
    if !cancel.load(Ordering::Relaxed) {
        let db3 = Arc::clone(&db);
        let media3 = Arc::clone(&media);
        let cancel3 = Arc::clone(&cancel);
        std::thread::Builder::new()
            .name("asset-vault-stage3".into())
            .spawn(move || run_stage3_background(db3, media3, cancel3))
            .ok();
    }

    Ok(processed)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_indexed_record(
    path: &Path,
    source_id: &str,
    vol_serial: Option<&str>,
    media: &AssetMediaRegistry,
    default_tags: &[String],
    default_category: &str,
    default_folder_ids: &[String],
    now: &str,
) -> Option<NewEntryRecord> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }

    let path_str = path.to_string_lossy().into_owned();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let title = path
        .file_stem()
        .or_else(|| path.file_name())
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok());

    let (width_px, height_px, aspect_ratio) = match imagesize::size(path) {
        Ok(dim) if dim.width > 0 && dim.height > 0 => (
            Some(dim.width as u32),
            Some(dim.height as u32),
            Some(dim.width as f64 / dim.height as f64),
        ),
        _ => (None, None, None),
    };

    let provider_sig = media.provider_signature_for_ext(&ext);
    let thumb_state = if provider_sig.is_some() {
        AssetThumbState::Pending
    } else {
        AssetThumbState::None
    };

    let file_id = get_file_id(path);
    let stable_id = stable_indexed_id(source_id, &path_str);

    let entry = PublicArchiveEntry {
        id: stable_id,
        collection: None,
        collection_path: None,
        kind: PublicArchiveKind::Asset,
        title: title.clone(),
        category: default_category.to_string(),
        tags: default_tags.to_vec(),
        source_path: Some(path_str.clone()),
        note: None,
        file_meta: Some(PublicArchiveFileMeta {
            ext,
            is_directory: None,
            size_bytes: Some(meta.len()),
            mtime_ms,
            width_mm: None,
            height_mm: None,
            page_count: None,
            width_px,
            height_px,
            aspect_ratio,
            duration_ms: None,
            thumb_state: Some(thumb_state),
            thumb_key: None,
            thumb_provider_ver: provider_sig,
        }),
        template_slots: None,
        template_scanned_at: None,
        palette_colors: None,
        origin_project: None,
        storage_mode: Some(AssetStorageMode::Indexed),
        source_id: Some(source_id.to_string()),
        folder_ids: if default_folder_ids.is_empty() {
            None
        } else {
            Some(default_folder_ids.to_vec())
        },
        rating: None,
        source_url: None,
        dominant_colors: None,
        disk_identity: Some(AssetDiskIdentity {
            volume_serial: vol_serial.map(str::to_string),
            file_id,
            fast_hash: None,
            status: Some(AssetOnlineStatus::Online),
        }),
        trashed_at: None,
        phash: None,
        annotations: None,
        usage_projects: None,
        extensions: None,
        created_at: now.to_string(),
        updated_at: now.to_string(),
    };

    Some(NewEntryRecord {
        path_tokens: tokenize_path(Some(&path_str), &title),
        entry,
    })
}

pub(super) fn stable_indexed_id(source_id: &str, path: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(source_id.as_bytes());
    h.update(b"|");
    h.update(path.replace('\\', "/").to_lowercase().as_bytes());
    let hex = format!("{:x}", h.finalize());
    format!("idx-{}", &hex[..20])
}

/// Stage 3: Low-priority background enrichment (fast_hash + plugin meta extractors).
fn run_stage3_background(db: Arc<VaultDb>, media: Arc<AssetMediaRegistry>, cancel: Arc<AtomicBool>) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
        };
        // SAFETY: Setting the current dedicated worker thread to background mode is always safe.
        unsafe {
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN as i32);
        }
    }

    loop {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(batch) = db.list_entries_missing_hash(128) else {
            break;
        };
        if batch.is_empty() {
            break;
        }
        for (id, path_str) in batch {
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            let path = Path::new(&path_str);
            if let Some(fh) = compute_fast_hash(path) {
                let _ = db.update_fast_hash(&id, &fh);
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let extractors = media.matching_extractors(&ext);
            for extractor in extractors {
                if let Ok(patch) = extractor.extract(path) {
                    let _ = db.update_entry_extensions(
                        &id,
                        extractor.plugin_id(),
                        &patch.extra,
                        patch.duration_ms,
                        patch.width_px,
                        patch.height_px,
                    );
                }
            }
        }
    }
}
