use std::fs;
use std::path::Path;
use std::sync::Arc;

use crate::core::services::{AssetMediaRegistry, AssetThumbProvider, RawThumbOutput, ThumbCostTier};
use crate::shared::domain::{
    AssetOnlineStatus, AssetSourceKind, AssetSourceRoot, AssetStorageMode, AssetThumbState,
    PublicArchiveEntry, PublicArchiveFileMeta, PublicArchiveKind, PublicArchiveStoreFile,
};
use crate::shared::protocol::{
    AssetBatchMutation, AssetVaultQuery, ManageFoldersRequest, ManageSmartFoldersRequest,
};

use super::color::{oklab_bucket, srgb_to_oklab};
use super::db::{NewEntryRecord, VaultDb, tokenize_path};
use super::healing::{compute_fast_hash, health_check_and_relink};
use super::session::VaultManager;

struct DummyVideoThumbProvider;
impl AssetThumbProvider for DummyVideoThumbProvider {
    fn id(&self) -> &str {
        "dummy-video-plugin"
    }
    fn version(&self) -> &str {
        "1"
    }
    fn priority(&self) -> i32 {
        50
    }
    fn cost_tier(&self) -> ThumbCostTier {
        ThumbCostTier::Heavy
    }
    fn supports_ext(&self, ext_lower: &str) -> bool {
        ext_lower == "mp4"
    }
    fn generate(&self, _path: &Path, _max_dim: u32) -> Result<RawThumbOutput, String> {
        Ok(RawThumbOutput {
            rgba: vec![255, 0, 0, 255],
            width: 1,
            height: 1,
            source_width: Some(1920),
            source_height: Some(1080),
        })
    }
}

#[test]
fn imports_legacy_public_archive_v2_without_modifying_backup() {
    let dir = tempfile::tempdir().unwrap();
    let files_dir = dir.path().join("files/item-1");
    fs::create_dir_all(&files_dir).unwrap();
    let asset = files_dir.join("poster.png");
    fs::write(&asset, b"PNG").unwrap();

    let legacy = PublicArchiveStoreFile {
        version: 2,
        storage_dir: None,
        vault_id: None,
        vault_name: None,
        groups: vec!["海报".into()],
        tags: vec!["精选".into()],
        sources: None,
        virtual_folders: None,
        smart_folders: None,
        extensions: None,
        entries: vec![PublicArchiveEntry {
            id: "leg-1".into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: "夏日海报".into(),
            category: "海报".into(),
            tags: vec!["精选".into()],
            source_path: Some("files/item-1/poster.png".into()),
            note: Some("测试备注".into()),
            file_meta: Some(PublicArchiveFileMeta {
                ext: "png".into(),
                size_bytes: Some(3),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: None,
            source_id: None,
            folder_ids: None,
            rating: None,
            source_url: None,
            dominant_colors: None,
            disk_identity: None,
            trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        }],
        updated_at: "2026-01-01T00:00:00Z".into(),
    };
    let legacy_path = dir.path().join("public-archive.json");
    let raw_before = serde_json::to_vec_pretty(&legacy).unwrap();
    fs::write(&legacy_path, &raw_before).unwrap();

    let (db, migrated) = VaultDb::open_or_create(dir.path(), Some("测试库")).unwrap();
    assert!(migrated);
    assert_eq!(db.entry_count(), 1);

    let entry = db.get_entry("leg-1").unwrap().unwrap();
    assert_eq!(entry.storage_mode, Some(AssetStorageMode::Managed));
    assert_eq!(entry.tags, vec!["精选".to_string()]);
    assert!(entry.source_path.unwrap().ends_with("poster.png"));

    // Original JSON backup remains byte-for-byte untouched
    assert_eq!(fs::read(&legacy_path).unwrap(), raw_before);
}

#[test]
fn removing_indexed_entry_never_deletes_disk_file() {
    let vault_dir = tempfile::tempdir().unwrap();
    let src_dir = tempfile::tempdir().unwrap();
    let original = src_dir.path().join("keep-me.txt");
    fs::write(&original, "precious data").unwrap();

    let (db, _) = VaultDb::open_or_create(vault_dir.path(), None).unwrap();
    let src = AssetSourceRoot {
        id: "src-1".into(),
        mode: AssetStorageMode::Indexed,
        kind: AssetSourceKind::WatchFolder,
        name: "外部目录".into(),
        root_path: Some(src_dir.path().to_string_lossy().into_owned()),
        volume_serial: None,
        watch_enabled: Some(false),
    };
    db.upsert_source(&src).unwrap();

    let rec = NewEntryRecord {
        path_tokens: tokenize_path(Some(&original.to_string_lossy()), "keep-me"),
        entry: PublicArchiveEntry {
            id: "idx-1".into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: "keep-me".into(),
            category: String::new(),
            tags: vec!["重要".into()],
            source_path: Some(original.to_string_lossy().into_owned()),
            note: None,
            file_meta: Some(PublicArchiveFileMeta {
                ext: "txt".into(),
                size_bytes: Some(13),
                thumb_state: Some(AssetThumbState::None),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Indexed),
            source_id: Some("src-1".into()),
            folder_ids: None,
            rating: Some(5),
            source_url: None,
            dominant_colors: None,
            disk_identity: None,
            trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        },
    };
    db.batch_upsert_entries(&[rec]).unwrap();
    assert_eq!(db.entry_count(), 1);

    // Normal vault removal MUST only delete DB record
    let (_, removed) = db
        .batch_mutate(&AssetBatchMutation {
            ids: vec!["idx-1".into()],
            remove_from_vault: Some(true),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(removed, 1);
    assert_eq!(db.entry_count(), 0);
    assert!(original.exists());
    assert_eq!(fs::read_to_string(&original).unwrap(), "precious data");
}

#[test]
fn virtual_folders_smart_folders_and_provider_upgrade_requeue() {
    let dir = tempfile::tempdir().unwrap();
    let (db, _) = VaultDb::open_or_create(dir.path(), None).unwrap();

    let folders = db
        .manage_folders(&ManageFoldersRequest {
            action: "create".into(),
            name: Some("UI 参考".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(folders.len(), 1);
    let fid = folders[0].id.clone();

    let rec = NewEntryRecord {
        path_tokens: "clip mp4".into(),
        entry: PublicArchiveEntry {
            id: "vid-1".into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: "clip".into(),
            category: String::new(),
            tags: vec!["动画".into()],
            source_path: Some("D:/media/clip.mp4".into()),
            note: None,
            file_meta: Some(PublicArchiveFileMeta {
                ext: "mp4".into(),
                thumb_state: Some(AssetThumbState::None),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Indexed),
            source_id: Some("managed-default".into()),
            folder_ids: Some(vec![fid.clone()]),
            rating: Some(4),
            source_url: None,
            dominant_colors: None,
            disk_identity: None,
            trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        },
    };
    db.batch_upsert_entries(&[rec]).unwrap();

    let sfs = db
        .manage_smart_folders(&ManageSmartFoldersRequest {
            action: "upsert".into(),
            name: Some("高分视频".into()),
            filter: Some(serde_json::json!({ "ext": "mp4", "minRating": 4 })),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(sfs.len(), 1);

    let res = db
        .query_layout(&AssetVaultQuery {
            smart_folder_id: Some(sfs[0].id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(res.total_count, 1);

    // Hot-register a new video thumb provider and confirm incremental re-queue works
    let media = AssetMediaRegistry::new();
    assert!(!media.supports_thumb("mp4"));
    let _ = media.register_thumb_provider(Arc::new(DummyVideoThumbProvider));
    assert!(media.supports_thumb("mp4"));

    let requeued = db
        .reset_stale_thumbs_for_providers(|ext| media.provider_signature_for_ext(ext))
        .unwrap();
    assert_eq!(requeued, 1);
    let updated = db.get_entry("vid-1").unwrap().unwrap();
    assert_eq!(
        updated.file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Pending)
    );
}

#[test]
fn relinks_moved_file_via_fast_hash_without_losing_tags() {
    let vault_dir = tempfile::tempdir().unwrap();
    let src_dir = tempfile::tempdir().unwrap();
    let old_path = src_dir.path().join("before.bin");
    let content = vec![42u8; 16384];
    fs::write(&old_path, &content).unwrap();
    let fh = compute_fast_hash(&old_path).unwrap();

    let (db, _) = VaultDb::open_or_create(vault_dir.path(), None).unwrap();
    db.batch_upsert_entries(&[NewEntryRecord {
        path_tokens: "before".into(),
        entry: PublicArchiveEntry {
            id: "move-1".into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: "before".into(),
            category: "模型".into(),
            tags: vec!["重要标签".into()],
            source_path: Some(old_path.to_string_lossy().into_owned()),
            note: None,
            file_meta: Some(PublicArchiveFileMeta {
                ext: "bin".into(),
                size_bytes: Some(content.len() as u64),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Indexed),
            source_id: Some("managed-default".into()),
            folder_ids: None,
            rating: Some(5),
            source_url: None,
            dominant_colors: None,
            disk_identity: Some(crate::shared::domain::AssetDiskIdentity {
                volume_serial: None,
                file_id: None,
                fast_hash: Some(fh),
                status: Some(AssetOnlineStatus::Online),
            }),
            trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        },
    }])
    .unwrap();

    // Move & rename while app is "closed"
    let moved_dir = src_dir.path().join("renamed-folder");
    fs::create_dir_all(&moved_dir).unwrap();
    let new_path = moved_dir.join("after.bin");
    fs::rename(&old_path, &new_path).unwrap();

    let (checked, relinked, _) =
        health_check_and_relink(&db, &[src_dir.path().to_path_buf()]).unwrap();
    assert_eq!(checked, 1);
    assert_eq!(relinked, 1);

    let healed = db.get_entry("move-1").unwrap().unwrap();
    assert_eq!(healed.source_path.unwrap(), new_path.to_string_lossy());
    assert_eq!(healed.tags, vec!["重要标签".to_string()]);
    assert_eq!(healed.rating, Some(5));
}

#[test]
fn multi_vault_switch_and_oklab_color_filter() {
    let cfg = tempfile::tempdir().unwrap();
    let v1 = tempfile::tempdir().unwrap();
    let v2 = tempfile::tempdir().unwrap();
    let media = Arc::new(AssetMediaRegistry::new());
    let events = Arc::new(crate::core::EventBus::new());
    let mgr = VaultManager::new(cfg.path().to_path_buf(), media, events);

    let (info1, _, _) = mgr.create_or_open(v1.path().to_str().unwrap(), Some("库A")).unwrap();
    let (info2, list, _) = mgr.create_or_open(v2.path().to_str().unwrap(), Some("库B")).unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(mgr.active_db().unwrap().vault_id, info2.id);

    let db2 = mgr.active_db().unwrap();
    let red_lab = srgb_to_oklab(230, 30, 30);
    let blue_lab = srgb_to_oklab(20, 60, 230);
    let records = vec![
        NewEntryRecord {
            path_tokens: "red".into(),
            entry: PublicArchiveEntry {
                id: "c-red".into(),
                collection: None,
                collection_path: None,
                kind: PublicArchiveKind::Asset,
                title: "红色海报".into(),
                category: String::new(),
                tags: vec![],
                source_path: None,
                note: None,
                file_meta: Some(PublicArchiveFileMeta { ext: "png".into(), ..Default::default() }),
                template_slots: None,
                template_scanned_at: None,
                palette_colors: None,
                origin_project: None,
                storage_mode: Some(AssetStorageMode::Managed),
                source_id: Some("managed-default".into()),
                folder_ids: None,
                rating: None,
                source_url: None,
                dominant_colors: Some(vec![crate::shared::domain::AssetDominantColor {
                    hex: "#e61e1e".into(),
                    lab: red_lab,
                    bucket: oklab_bucket(red_lab[0], red_lab[1], red_lab[2]),
                    weight: 1.0,
                }]),
                disk_identity: None,
                trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
                created_at: "1".into(),
                updated_at: "1".into(),
            },
        },
        NewEntryRecord {
            path_tokens: "blue".into(),
            entry: PublicArchiveEntry {
                id: "c-blue".into(),
                collection: None,
                collection_path: None,
                kind: PublicArchiveKind::Asset,
                title: "蓝色海报".into(),
                category: String::new(),
                tags: vec![],
                source_path: None,
                note: None,
                file_meta: Some(PublicArchiveFileMeta { ext: "png".into(), ..Default::default() }),
                template_slots: None,
                template_scanned_at: None,
                palette_colors: None,
                origin_project: None,
                storage_mode: Some(AssetStorageMode::Managed),
                source_id: Some("managed-default".into()),
                folder_ids: None,
                rating: None,
                source_url: None,
                dominant_colors: Some(vec![crate::shared::domain::AssetDominantColor {
                    hex: "#143ce6".into(),
                    lab: blue_lab,
                    bucket: oklab_bucket(blue_lab[0], blue_lab[1], blue_lab[2]),
                    weight: 1.0,
                }]),
                disk_identity: None,
                trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
                created_at: "1".into(),
                updated_at: "1".into(),
            },
        },
    ];
    db2.batch_upsert_entries(&records).unwrap();

    let color_hits = db2
        .query_layout(&AssetVaultQuery {
            color_hex: Some("#dd2222".into()),
            color_tolerance: Some(0.22),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(color_hits.total_count, 1);
    assert_eq!(color_hits.items[0].id, "c-red");

    let (switched, _) = mgr.switch_vault(&info1.id).unwrap();
    assert_eq!(switched.id, info1.id);
    assert_eq!(mgr.active_db().unwrap().entry_count(), 0);
}

#[test]
fn watch_nested_add_and_replace_preserves_sibling_thumbnail_and_labels() {
    use std::time::{Duration, Instant};
    let vault = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let db = Arc::new(VaultDb::open_or_create(vault.path(), None).unwrap().0);
    let media = Arc::new(AssetMediaRegistry::new());
    let _ = media.register_thumb_provider(Arc::new(DummyVideoThumbProvider));
    let source = AssetSourceRoot {
        id: "watch-test".into(),
        mode: AssetStorageMode::Indexed,
        kind: AssetSourceKind::WatchFolder,
        name: "nested".into(),
        root_path: Some(root.path().to_string_lossy().into_owned()),
        volume_serial: None,
        watch_enabled: Some(true),
    };
    db.upsert_source(&source).unwrap();
    let _watcher = super::healing::watch_source(&source, db.clone(),
        Arc::new(crate::core::EventBus::new()), media.clone()).unwrap();
    let nested = root.path().join("nested");
    fs::create_dir(&nested).unwrap();
    let first = nested.join("first.mp4");
    let second = nested.join("second.mp4");
    fs::write(&first, b"abc").unwrap();
    fs::write(&second, b"abc").unwrap();
    let wait_for = |path: &Path, len| {
        let id = super::pipeline::stable_indexed_id(&source.id, &path.to_string_lossy());
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            if let Some(entry) = db.get_entry(&id).unwrap()
                && entry.file_meta.as_ref().unwrap().size_bytes == Some(len)
            { break entry; }
            assert!(Instant::now() < deadline, "no update for {:?}", path);
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    let a = wait_for(&first, 3);
    let b = wait_for(&second, 3);
    for entry in [&a, &b] {
        db.update_thumb_and_colors(entry, AssetThumbState::Ready, Some("cached"),
            None, None, None, None, None).unwrap();
    }
    // A transient offline status must not clear a healthy sibling's cached preview.
    db.set_entry_status(&b.id, AssetOnlineStatus::Offline).unwrap();
    let rescanned = super::pipeline::build_indexed_record(
        &second, &source.id, None, &media, &[], "", &[], "rescanned",
    ).unwrap();
    db.merge_indexed(&[rescanned]).unwrap();
    let restored = db.get_entry(&b.id).unwrap().unwrap();
    assert_eq!(restored.disk_identity.unwrap().status, Some(AssetOnlineStatus::Online));
    assert_eq!(restored.updated_at, b.updated_at);
    db.batch_mutate(&AssetBatchMutation { ids: vec![a.id.clone()], add_tags: Some(vec!["keep".into()]), ..Default::default() }).unwrap();
    fs::write(&first, b"changed").unwrap();
    let changed = wait_for(&first, 7);
    assert_eq!(changed.tags, vec!["keep"]);
    assert_eq!(changed.file_meta.unwrap().thumb_state, Some(AssetThumbState::Pending));
    let sibling = db.get_entry(&b.id).unwrap().unwrap().file_meta.unwrap();
    assert_eq!(sibling.thumb_state, Some(AssetThumbState::Ready));
    assert_eq!(sibling.thumb_key.as_deref(), Some("cached"));
}

#[tokio::test]
async fn managed_sync_preserves_cached_images_and_recovers_legacy_webp_without_original() {
    use super::thumbs::ThumbEngine;
    use sha2::{Digest, Sha256};

    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(VaultDb::open_or_create(dir.path(), None).unwrap().0);
    let media = Arc::new(AssetMediaRegistry::new());
    let engine = ThumbEngine::new(media.clone());
    let path = dir.path().join("old.png");
    image::RgbaImage::from_pixel(8, 6, image::Rgba([240u8, 50, 15, 255]))
        .save(&path)
        .unwrap();
    let mut store = db.export_managed_store().unwrap();
    let mut original = super::pipeline::build_indexed_record(
        &path,
        "test",
        None,
        &media,
        &[],
        "",
        &[],
        "original",
    )
    .unwrap()
    .entry;
    original.source_id = None;
    let id = original.id.clone();
    let meta = original.file_meta.as_mut().unwrap();
    let mtime = meta.mtime_ms.unwrap();
    let sig = meta.thumb_provider_ver.take().unwrap();
    meta.thumb_state = None;
    store.entries.push(original.clone());
    db.sync_managed_store(&store, &media).unwrap();
    let read = || db.get_entry(&id).unwrap().unwrap();
    assert_eq!(
        read().file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Pending)
    );
    let webp = engine.get_or_generate(db.clone(), &id, 320).await.unwrap();
    assert_eq!(image::load_from_memory(&webp).unwrap().width(), 8);
    let ready = read();
    let key = ready
        .file_meta
        .as_ref()
        .unwrap()
        .thumb_key
        .as_ref()
        .unwrap();

    // The next import sends a full manifest lacking the previous decode's metadata.
    let mut new_entry = original.clone();
    new_entry.id = "second".into();
    store.entries.push(new_entry);
    db.sync_managed_store(&store, &media).unwrap();
    assert_eq!(read().file_meta.unwrap().thumb_key.as_ref(), Some(key));
    assert_eq!(
        read().file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Ready)
    );
    assert_eq!(read().updated_at, "original");

    // Recreate the original on-disk cache format, then take the original offline.
    let mut hash = Sha256::new();
    hash.update(id.as_bytes());
    hash.update(b"|");
    hash.update(mtime.to_le_bytes());
    hash.update(b"|");
    hash.update(320u32.to_le_bytes());
    hash.update(b"|");
    hash.update(sig.as_bytes());
    let old_key = format!("{:x}", hash.finalize())[..32].to_string();
    let old_path = ThumbEngine::cache_path(dir.path(), &old_key);
    fs::create_dir_all(old_path.parent().unwrap()).unwrap();
    fs::rename(ThumbEngine::cache_path(dir.path(), key), &old_path).unwrap();
    fs::remove_file(&path).unwrap();
    db.update_thumb_and_colors(
        &ready,
        AssetThumbState::Ready,
        Some(&old_key),
        Some(&sig),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        engine.get_or_generate(db.clone(), &id, 320).await.unwrap(),
        webp
    );
    assert_eq!(
        engine.get_or_generate(db.clone(), &id, 512).await.unwrap(),
        webp
    );
    assert_eq!(
        read().file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Ready)
    );

    // An obsolete decode may not commit over a newer revision.
    store.entries[0].file_meta.as_mut().unwrap().size_bytes = Some(9);
    db.sync_managed_store(&store, &media).unwrap();
    db.update_thumb_and_colors(
        &ready,
        AssetThumbState::Ready,
        Some(key),
        Some(&sig),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let replaced = read().file_meta.unwrap();
    assert_eq!(replaced.thumb_state, Some(AssetThumbState::Pending));
    assert!(replaced.thumb_key.is_none());
    assert!(engine.get_or_generate(db.clone(), &id, 320).await.is_err());
    assert_eq!(
        read().file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Failed)
    );
    db.reset_stale_thumbs_for_providers(|ext| media.provider_signature_for_ext(ext))
        .unwrap();
    assert_eq!(
        read().file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Pending)
    );
    image::RgbaImage::from_pixel(12, 4, image::Rgba([10u8, 90, 16, 255]))
        .save(&path)
        .unwrap();
    let recovered = engine.get_or_generate(db.clone(), &id, 320).await.unwrap();
    assert_eq!(image::load_from_memory(&recovered).unwrap().width(), 12);
    assert_eq!(
        read().file_meta.unwrap().thumb_state,
        Some(AssetThumbState::Ready)
    );
}

#[test]
fn drops_into_a_new_sqlite_vault_preserve_originals_and_scope_links() {
    use crate::shared::protocol::AssetVaultImportManagedRequest;
    let vault = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let media = AssetMediaRegistry::new();
    let (db, _) = VaultDb::open_or_create(vault.path(), None).unwrap();
    let file = source.path().join("样稿.txt");
    fs::write(&file, "original").unwrap();
    fs::write(source.path().join("private.txt"), "unselected").unwrap();
    let copy = crate::core::public_archive::ImportRequest {
        directory: vault.path().to_string_lossy().into_owned(),
        paths: Some(vec![file.clone()]), group: "设计".into(), tags: vec!["稿件".into()],
        batch_id: "drop".into(), timestamp: super::db::now_rfc3339(),
    };
    let copied = db.import_copies(copy, &[], &media).unwrap();
    assert_eq!(copied.len(), 1);
    let dest = Path::new(copied[0].source_path.as_ref().unwrap());
    assert!(dest.starts_with(vault.path()));
    assert_eq!(fs::read_to_string(dest).unwrap(), "original");
    assert!(!vault.path().join("public-archive.json").exists());
    let request = AssetVaultImportManagedRequest {
        paths: Some(vec![file.to_string_lossy().into_owned()]),
        tags: vec!["引用".into()], link: true, ..Default::default()
    };
    for _ in 0..2 {
        let linked = super::pipeline::link_paths(&db, &media, request.clone()).unwrap();
        assert_eq!(linked.len(), 1);
        assert_eq!(linked[0].source_path.as_deref(), file.to_str());
        assert_eq!(linked[0].storage_mode, Some(AssetStorageMode::Indexed));
        assert_eq!(linked[0].tags, ["引用"]);
        assert_eq!(db.entry_count(), 2);
    }
    let folder = AssetVaultImportManagedRequest {
        paths: Some(vec![source.path().to_string_lossy().into_owned()]), ..request
    };
    assert_eq!(super::pipeline::link_paths(&db, &media, folder).unwrap().len(), 2);
    assert_eq!(db.entry_count(), 3);
    assert_eq!(db.export_managed_store().unwrap().entries.len(), 1);
    assert_eq!(fs::read_to_string(&file).unwrap(), "original");
    assert!(db.list_sources().unwrap().iter().all(|s| s.root_path.is_none()));
}

#[test]
fn inbox_filters_trash_restore_and_empty_trash() {
    let dir = tempfile::tempdir().unwrap();
    let (db, _) = VaultDb::open_or_create(dir.path(), Some("inbox")).unwrap();
    let mk = |id: &str, title: &str, tags: Vec<&str>, folder_ids: Option<Vec<&str>>| NewEntryRecord {
        path_tokens: title.into(),
        entry: PublicArchiveEntry {
            id: id.into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: title.into(),
            category: String::new(),
            tags: tags.into_iter().map(String::from).collect(),
            source_path: None,
            note: Some("has note".into()),
            file_meta: Some(PublicArchiveFileMeta {
                ext: "png".into(),
                size_bytes: Some(1024),
                width_px: Some(1920),
                height_px: Some(1080),
                aspect_ratio: Some(1920.0 / 1080.0),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Managed),
            source_id: Some("managed-default".into()),
            folder_ids: folder_ids.map(|v| v.into_iter().map(String::from).collect()),
            rating: Some(4),
            source_url: Some("https://pinterest.com/pin/1".into()),
            dominant_colors: None,
            disk_identity: None,
            trashed_at: None,
            phash: None,
            annotations: None,
            usage_projects: None,
            extensions: None,
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        },
    };
    db.manage_folders(&ManageFoldersRequest {
        action: "create".into(),
        id: Some("f1".into()),
        name: Some("UI".into()),
        auto_tags: Some(vec!["auto-ui".into()]),
        ..Default::default()
    })
    .unwrap();
    db.batch_upsert_entries(&[
        mk("e1", "Classified", vec!["t1"], Some(vec!["f1"])),
        mk("e2", "Unclassified", vec![], None),
    ])
    .unwrap();

    let facets = db.get_facets().unwrap();
    assert_eq!(facets.total_count, 2);
    assert_eq!(facets.unclassified_count, 1);
    assert_eq!(facets.untagged_count, 1);
    assert_eq!(facets.trashed_count, 0);
    assert_eq!(facets.source_domains[0].key, "pinterest.com");

    // Auto-tagging when assigning folder via batch_mutate
    db.batch_mutate(&AssetBatchMutation {
        ids: vec!["e2".into()],
        add_folder_ids: Some(vec!["f1".into()]),
        ..Default::default()
    })
    .unwrap();
    let e2 = db.get_entry("e2").unwrap().unwrap();
    assert!(e2.tags.iter().any(|t| t == "auto-ui"));

    // Trash & restore & empty_trash
    db.batch_mutate(&AssetBatchMutation {
        ids: vec!["e2".into()],
        trash: Some(true),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(db.get_facets().unwrap().trashed_count, 1);
    assert_eq!(
        db.query_layout(&AssetVaultQuery::default()).unwrap().total_count,
        1
    );
    assert_eq!(
        db.query_layout(&AssetVaultQuery {
            trashed: Some(true),
            ..Default::default()
        })
        .unwrap()
        .total_count,
        1
    );
    assert_eq!(db.empty_trash().unwrap(), 1);
    assert_eq!(db.get_facets().unwrap().trashed_count, 0);
}

#[test]
fn tag_groups_duplicates_and_batch_rename() {
    let dir = tempfile::tempdir().unwrap();
    let (db, _) = VaultDb::open_or_create(dir.path(), Some("extras")).unwrap();
    let mk = |id: &str, title: &str, tags: Vec<&str>, rating: u8, hash: &str| NewEntryRecord {
        path_tokens: title.into(),
        entry: PublicArchiveEntry {
            id: id.into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: title.into(),
            category: "海报".into(),
            tags: tags.into_iter().map(String::from).collect(),
            source_path: None,
            note: Some(format!("note-{id}")),
            file_meta: Some(PublicArchiveFileMeta {
                ext: "png".into(),
                size_bytes: Some(2048),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Managed),
            source_id: Some("managed-default".into()),
            folder_ids: None,
            rating: Some(rating),
            source_url: None,
            dominant_colors: None,
            disk_identity: Some(crate::shared::domain::AssetDiskIdentity {
                volume_serial: None,
                file_id: None,
                fast_hash: Some(hash.into()),
                status: Some(AssetOnlineStatus::Online),
            }),
            trashed_at: None,
            phash: Some("00000000000000ff".into()),
            annotations: None,
            usage_projects: None,
            extensions: None,
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        },
    };
    db.batch_upsert_entries(&[
        mk("d1", "First", vec!["UI设计"], 5, "abc123"),
        mk("d2", "Second", vec!["参考"], 3, "abc123"),
    ])
    .unwrap();

    // Tag groups CRUD & merge
    let (groups, _) = db
        .manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
            action: "create".into(),
            name: Some("风格".into()),
            color: Some("#3b82f6".into()),
            tags: vec!["UI设计".into()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(groups.len(), 1);
    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "merge_tags".into(),
        tags: vec!["UI设计".into()],
        target_tag: Some("UI".into()),
        ..Default::default()
    })
    .unwrap();
    assert!(db.get_entry("d1").unwrap().unwrap().tags.contains(&"UI".into()));

    // Find & merge duplicates
    let dups = db.find_duplicates().unwrap();
    assert_eq!(dups.len(), 1);
    assert_eq!(dups[0].entries.len(), 2);
    db.merge_duplicates(&crate::shared::protocol::MergeDuplicatesRequest {
        keeper_id: "d1".into(),
        remove_ids: vec!["d2".into()],
        trash_removed: Some(true),
    })
    .unwrap();
    let keeper = db.get_entry("d1").unwrap().unwrap();
    assert!(keeper.tags.contains(&"UI".into()) && keeper.tags.contains(&"参考".into()));
    assert_eq!(db.get_facets().unwrap().trashed_count, 1);

    // Batch rename
    let renamed = db
        .batch_rename(&crate::shared::protocol::BatchRenameRequest {
            ids: vec!["d1".into()],
            template: "{category}_{seq}".into(),
            start_index: Some(1),
            pad_width: Some(3),
            rename_managed_files: Some(false),
        })
        .unwrap();
    assert_eq!(renamed[0].new_title, "海报_001");
}

#[test]
fn folder_move_rejects_cycles() {
    let dir = tempfile::tempdir().unwrap();
    let (db, _) = VaultDb::open_or_create(dir.path(), Some("cycle")).unwrap();
    db.manage_folders(&ManageFoldersRequest {
        action: "create".into(),
        id: Some("a".into()),
        name: Some("A".into()),
        ..Default::default()
    })
    .unwrap();
    db.manage_folders(&ManageFoldersRequest {
        action: "create".into(),
        id: Some("b".into()),
        parent_id: Some("a".into()),
        name: Some("B".into()),
        ..Default::default()
    })
    .unwrap();
    let err = db.manage_folders(&ManageFoldersRequest {
        action: "move".into(),
        id: Some("a".into()),
        parent_id: Some("b".into()),
        ..Default::default()
    });
    assert!(err.is_err());
}

#[test]
fn tag_rename_delete_and_set_group() {
    let dir = tempfile::tempdir().unwrap();
    let (db, _) = VaultDb::open_or_create(dir.path(), Some("tag-ops")).unwrap();
    db.batch_upsert_entries(&[NewEntryRecord {
        path_tokens: "item".into(),
        entry: PublicArchiveEntry {
            id: "t1".into(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: "Item".into(),
            category: String::new(),
            tags: vec!["旧标".into(), "保留".into()],
            source_path: None,
            note: None,
            file_meta: Some(PublicArchiveFileMeta {
                ext: "png".into(),
                ..Default::default()
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Managed),
            source_id: Some("managed-default".into()),
            folder_ids: None,
            rating: None,
            source_url: None,
            dominant_colors: None,
            disk_identity: None,
            trashed_at: None,
            phash: None,
            annotations: None,
            usage_projects: None,
            extensions: None,
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        },
    }])
    .unwrap();

    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "create".into(),
        id: Some("g1".into()),
        name: Some("风格".into()),
        color: Some("#3b82f6".into()),
        tags: vec!["旧标".into()],
        ..Default::default()
    })
    .unwrap();
    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "create".into(),
        id: Some("g2".into()),
        name: Some("用途".into()),
        color: Some("#22c55e".into()),
        ..Default::default()
    })
    .unwrap();

    // Rename preserves group membership and updates FTS5
    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "rename_tag".into(),
        tags: vec!["旧标".into()],
        target_tag: Some("新标".into()),
        ..Default::default()
    })
    .unwrap();
    assert!(db.get_entry("t1").unwrap().unwrap().tags.contains(&"新标".into()));
    assert!(!db.get_entry("t1").unwrap().unwrap().tags.contains(&"旧标".into()));
    assert_eq!(
        db.query_layout(&AssetVaultQuery {
            query: Some("新标".into()),
            ..Default::default()
        })
        .unwrap()
        .total_count,
        1
    );
    let groups = db.list_tag_groups().unwrap();
    assert!(groups.iter().find(|g| g.id == "g1").unwrap().tags.contains(&"新标".into()));

    // Move tag to another group
    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "set_group".into(),
        id: Some("g2".into()),
        tags: vec!["新标".into()],
        ..Default::default()
    })
    .unwrap();
    let groups = db.list_tag_groups().unwrap();
    assert!(!groups.iter().find(|g| g.id == "g1").unwrap().tags.contains(&"新标".into()));
    assert!(groups.iter().find(|g| g.id == "g2").unwrap().tags.contains(&"新标".into()));

    // Ungroup tag
    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "set_group".into(),
        id: None,
        tags: vec!["新标".into()],
        ..Default::default()
    })
    .unwrap();
    assert!(db.list_tag_groups().unwrap().iter().all(|g| !g.tags.contains(&"新标".into())));

    // Delete tag removes from entries and FTS5
    db.manage_tag_groups(&crate::shared::protocol::ManageTagGroupsRequest {
        action: "delete_tag".into(),
        tags: vec!["新标".into()],
        ..Default::default()
    })
    .unwrap();
    assert!(!db.get_entry("t1").unwrap().unwrap().tags.contains(&"新标".into()));
    assert_eq!(
        db.query_layout(&AssetVaultQuery {
            query: Some("新标".into()),
            ..Default::default()
        })
        .unwrap()
        .total_count,
        0
    );
}
