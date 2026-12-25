#![cfg(all(
    feature = "plugin-fs-indexer",
    feature = "plugin-fs-watcher",
    feature = "plugin-thumb-generator",
    feature = "plugin-archive-vfs"
))]

use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::time::{Duration, Instant};

use filelane_lib::build_headless_kernel;
use filelane_lib::shared::domain::{ArchiveSourceRef, LodLevel, ThumbTaskDescriptor};
use filelane_lib::shared::protocol::{
    FsChunkReadyPayload, FsItemsChangedPayload, FsScanCompletePayload, IpcPushEnvelope,
    ListArchiveEntriesRequest, ListArchiveEntriesResponse, QueryIndexRequest, QueryIndexResponse,
    ScanDirectoryRequest, ScanDirectoryResponse, SetPriorityViewportRequest,
    SetPriorityViewportResponse, ThumbBatchReadyPayload, UnwatchDirectoryRequest,
    UnwatchDirectoryResponse, WatchDirectoryRequest, WatchDirectoryResponse, commands, events,
};
use image::{ImageFormat, Rgb, RgbImage};
use tempfile::tempdir;
use tokio::sync::broadcast;
use tokio::time::timeout;

fn create_tiny_png_bytes(r: u8, g: u8, b: u8) -> Vec<u8> {
    let mut img = RgbImage::new(4, 4);
    for pixel in img.pixels_mut() {
        *pixel = Rgb([r, g, b]);
    }
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png)
        .expect("encode 4x4 PNG");
    out.into_inner()
}

fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// Write a minimal valid uncompressed (STORE) ZIP archive containing one entry.
fn create_store_zip(path: &Path, entry_name: &str, data: &[u8]) {
    let name_bytes = entry_name.as_bytes();
    let crc = crc32_ieee(data);
    let size = u32::try_from(data.len()).expect("entry fits in u32");
    let name_len = u16::try_from(name_bytes.len()).expect("entry name fits in u16");

    let mut buf = Vec::with_capacity(98 + name_bytes.len() * 2 + data.len());

    // Local file header (30 bytes + name)
    buf.extend_from_slice(&0x0403_4B50u32.to_le_bytes()); // signature
    buf.extend_from_slice(&20u16.to_le_bytes()); // version needed
    buf.extend_from_slice(&0u16.to_le_bytes()); // flags
    buf.extend_from_slice(&0u16.to_le_bytes()); // method: STORE
    buf.extend_from_slice(&0u16.to_le_bytes()); // mod time
    buf.extend_from_slice(&0u16.to_le_bytes()); // mod date
    buf.extend_from_slice(&crc.to_le_bytes()); // CRC-32
    buf.extend_from_slice(&size.to_le_bytes()); // compressed size
    buf.extend_from_slice(&size.to_le_bytes()); // uncompressed size
    buf.extend_from_slice(&name_len.to_le_bytes()); // file name length
    buf.extend_from_slice(&0u16.to_le_bytes()); // extra field length
    buf.extend_from_slice(name_bytes);
    buf.extend_from_slice(data);

    let cd_offset = u32::try_from(buf.len()).expect("cd offset fits in u32");

    // Central directory file header (46 bytes + name)
    buf.extend_from_slice(&0x0201_4B50u32.to_le_bytes()); // signature
    buf.extend_from_slice(&20u16.to_le_bytes()); // version made by
    buf.extend_from_slice(&20u16.to_le_bytes()); // version needed
    buf.extend_from_slice(&0u16.to_le_bytes()); // flags
    buf.extend_from_slice(&0u16.to_le_bytes()); // method: STORE
    buf.extend_from_slice(&0u16.to_le_bytes()); // mod time
    buf.extend_from_slice(&0u16.to_le_bytes()); // mod date
    buf.extend_from_slice(&crc.to_le_bytes()); // CRC-32
    buf.extend_from_slice(&size.to_le_bytes()); // compressed size
    buf.extend_from_slice(&size.to_le_bytes()); // uncompressed size
    buf.extend_from_slice(&name_len.to_le_bytes()); // file name length
    buf.extend_from_slice(&0u16.to_le_bytes()); // extra length
    buf.extend_from_slice(&0u16.to_le_bytes()); // comment length
    buf.extend_from_slice(&0u16.to_le_bytes()); // disk number start
    buf.extend_from_slice(&0u16.to_le_bytes()); // internal file attributes
    buf.extend_from_slice(&0u32.to_le_bytes()); // external file attributes
    buf.extend_from_slice(&0u32.to_le_bytes()); // relative offset of local header
    buf.extend_from_slice(name_bytes);

    let cd_size = u32::try_from(buf.len()).expect("end fits in u32") - cd_offset;

    // End of central directory record (22 bytes)
    buf.extend_from_slice(&0x0605_4B50u32.to_le_bytes()); // signature
    buf.extend_from_slice(&0u16.to_le_bytes()); // disk number
    buf.extend_from_slice(&0u16.to_le_bytes()); // disk with central directory
    buf.extend_from_slice(&1u16.to_le_bytes()); // entries on this disk
    buf.extend_from_slice(&1u16.to_le_bytes()); // total entries
    buf.extend_from_slice(&cd_size.to_le_bytes()); // size of central directory
    buf.extend_from_slice(&cd_offset.to_le_bytes()); // offset of central directory
    buf.extend_from_slice(&0u16.to_le_bytes()); // comment length

    fs::write(path, buf).expect("write store zip");
}

async fn recv_event(rx: &mut broadcast::Receiver<IpcPushEnvelope>) -> Option<IpcPushEnvelope> {
    loop {
        match rx.recv().await {
            Ok(env) => return Some(env),
            Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => return None,
        }
    }
}

#[tokio::test]
async fn fs_scan_is_non_blocking_and_queryable() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let scan_dir = tempdir().expect("create scan tempdir");

    for i in 0..60 {
        let name = if i == 42 {
            "needle_photo_42.png".to_string()
        } else {
            format!("sample_{i:03}.txt")
        };
        let path = scan_dir.path().join(name);
        if i == 42 {
            fs::write(&path, create_tiny_png_bytes(20, 120, 220)).expect("write needle png");
        } else {
            fs::write(&path, format!("item {i}")).expect("write sample file");
        }
    }

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let mut rx = kernel.events().subscribe();
    let root_path = scan_dir.path().to_string_lossy().into_owned();

    let scan_req = ScanDirectoryRequest {
        root_path: root_path.clone(),
        initial_window_limit: Some(100),
        max_chunk_size: Some(25),
    };

    let started = Instant::now();
    let scan_raw = kernel
        .bridge()
        .invoke(
            commands::FS_SCAN_DIRECTORY,
            serde_json::to_value(scan_req).expect("serialize ScanDirectoryRequest"),
        )
        .await
        .expect("invoke fs:scan-directory");
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_millis(50),
        "fs:scan-directory should return immediately, took {elapsed:?}"
    );

    let scan_res: ScanDirectoryResponse =
        serde_json::from_value(scan_raw).expect("deserialize ScanDirectoryResponse");

    let mut saw_chunk = false;
    let mut complete_payload: Option<FsScanCompletePayload> = None;

    timeout(Duration::from_secs(10), async {
        while complete_payload.is_none() {
            let env = recv_event(&mut rx).await.expect("event bus stayed open");
            if env.event == events::FS_CHUNK_READY {
                let chunk: FsChunkReadyPayload =
                    serde_json::from_value(env.payload).expect("deserialize FsChunkReadyPayload");
                if chunk.task_id == scan_res.task_id {
                    saw_chunk = true;
                }
            } else if env.event == events::FS_SCAN_COMPLETE {
                let done: FsScanCompletePayload = serde_json::from_value(env.payload)
                    .expect("deserialize FsScanCompletePayload");
                if done.task_id == scan_res.task_id {
                    complete_payload = Some(done);
                }
            }
        }
    })
    .await
    .expect("timed out waiting for fs:scan-complete");

    assert!(saw_chunk, "expected at least one fs:chunk-ready event");
    let complete = complete_payload.expect("complete payload");
    assert!(!complete.cancelled);
    assert!(complete.total_indexed >= 60);

    let query_req = QueryIndexRequest {
        query: "needle_photo".to_string(),
        root_path: Some(root_path),
        limit: Some(20),
        offset: Some(0),
    };
    let query_raw = kernel
        .bridge()
        .invoke(
            commands::FS_QUERY_INDEX,
            serde_json::to_value(query_req).expect("serialize QueryIndexRequest"),
        )
        .await
        .expect("invoke fs:query-index");
    let query_res: QueryIndexResponse =
        serde_json::from_value(query_raw).expect("deserialize QueryIndexResponse");

    assert!(
        query_res
            .entries
            .iter()
            .any(|entry| entry.name == "needle_photo_42.png"),
        "expected needle_photo_42.png in query results: {:?}",
        query_res.entries
    );

    kernel.shutdown().await;
}

#[tokio::test]
async fn thumb_generator_lifo_cancellation_and_disk_cache() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let img_dir = tempdir().expect("create images tempdir");

    let paths = [
        img_dir.path().join("first.png"),
        img_dir.path().join("second.png"),
        img_dir.path().join("third.png"),
    ];
    for (idx, path) in paths.iter().enumerate() {
        let c = u8::try_from(idx * 80).unwrap_or(0);
        fs::write(path, create_tiny_png_bytes(c, 100, 200)).expect("write tiny png");
    }

    let make_task = |id: &str, path: &Path| ThumbTaskDescriptor {
        id: id.to_string(),
        source_path: Some(path.to_string_lossy().into_owned()),
        archive_source: None,
        mtime_ms: 1_700_000_000_000,
        target_lod: LodLevel::Lod1,
    };

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let mut rx = kernel.events().subscribe();

    for (generation, (id, path)) in [
        (1u64, ("thumb-1", paths[0].as_path())),
        (2u64, ("thumb-2", paths[1].as_path())),
        (3u64, ("thumb-3", paths[2].as_path())),
    ] {
        let req = SetPriorityViewportRequest {
            generation,
            items: vec![make_task(id, path)],
        };
        let raw = kernel
            .bridge()
            .invoke(
                commands::THUMB_SET_PRIORITY_VIEWPORT,
                serde_json::to_value(req).expect("serialize SetPriorityViewportRequest"),
            )
            .await
            .expect("invoke thumb:set-priority-viewport");
        let res: SetPriorityViewportResponse =
            serde_json::from_value(raw).expect("deserialize SetPriorityViewportResponse");
        assert_eq!(res.generation, generation);
        assert_eq!(res.accepted, 1);
    }

    let gen3_cache_path = timeout(Duration::from_secs(10), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus stayed open");
            if env.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(env.payload)
                    .expect("deserialize ThumbBatchReadyPayload");
                if batch.generation == 3
                    && let Some(item) = batch.items.iter().find(|i| i.id == "thumb-3")
                {
                    return item.cache_path.clone();
                }
            }
        }
    })
    .await
    .expect("timed out waiting for thumb:batch-ready generation 3");

    assert!(
        Path::new(&gen3_cache_path).exists(),
        "expected cached thumbnail on disk at {gen3_cache_path}"
    );

    // Re-request generation 4 for the same file and verify immediate cache hit.
    let cache_hit_start = Instant::now();
    let req4 = SetPriorityViewportRequest {
        generation: 4,
        items: vec![make_task("thumb-3", &paths[2])],
    };
    kernel
        .bridge()
        .invoke(
            commands::THUMB_SET_PRIORITY_VIEWPORT,
            serde_json::to_value(req4).expect("serialize gen4 request"),
        )
        .await
        .expect("invoke thumb:set-priority-viewport gen4");

    let gen4_cache_path = timeout(Duration::from_secs(5), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus stayed open");
            if env.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(env.payload)
                    .expect("deserialize ThumbBatchReadyPayload");
                if batch.generation == 4
                    && let Some(item) = batch.items.iter().find(|i| i.id == "thumb-3")
                {
                    return item.cache_path.clone();
                }
            }
        }
    })
    .await
    .expect("timed out waiting for thumb:batch-ready generation 4");

    assert_eq!(gen4_cache_path, gen3_cache_path);
    assert!(Path::new(&gen4_cache_path).exists());
    assert!(
        cache_hit_start.elapsed() < Duration::from_secs(2),
        "cache hit should return quickly, took {:?}",
        cache_hit_start.elapsed()
    );

    kernel.shutdown().await;
}

#[tokio::test]
async fn archive_vfs_lists_and_thumbs_zip_entry() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let zip_dir = tempdir().expect("create zip tempdir");
    let zip_path = zip_dir.path().join("pets.zip");

    create_store_zip(&zip_path, "cat.png", &create_tiny_png_bytes(240, 140, 60));

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let archive_path = zip_path.to_string_lossy().into_owned();
    let list_req = ListArchiveEntriesRequest {
        archive_path: archive_path.clone(),
        images_only: Some(true),
    };
    let list_raw = kernel
        .bridge()
        .invoke(
            commands::ARCHIVE_LIST_ENTRIES,
            serde_json::to_value(list_req).expect("serialize ListArchiveEntriesRequest"),
        )
        .await
        .expect("invoke archive:list-entries");
    let list_res: ListArchiveEntriesResponse =
        serde_json::from_value(list_raw).expect("deserialize ListArchiveEntriesResponse");

    assert!(
        list_res
            .entries
            .iter()
            .any(|e| e.entry_path == "cat.png" && e.is_image),
        "expected cat.png in archive entries: {:?}",
        list_res.entries
    );

    let mut rx = kernel.events().subscribe();
    let thumb_req = SetPriorityViewportRequest {
        generation: 1,
        items: vec![ThumbTaskDescriptor {
            id: "archive-cat".to_string(),
            source_path: None,
            archive_source: Some(ArchiveSourceRef {
                archive_path,
                entry_path: "cat.png".to_string(),
            }),
            mtime_ms: 0,
            target_lod: LodLevel::Lod1,
        }],
    };
    kernel
        .bridge()
        .invoke(
            commands::THUMB_SET_PRIORITY_VIEWPORT,
            serde_json::to_value(thumb_req).expect("serialize archive thumb request"),
        )
        .await
        .expect("invoke thumb:set-priority-viewport for archive entry");

    let cache_path = timeout(Duration::from_secs(10), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus stayed open");
            if env.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(env.payload)
                    .expect("deserialize ThumbBatchReadyPayload");
                if batch.generation == 1
                    && let Some(item) = batch.items.iter().find(|i| i.id == "archive-cat")
                {
                    return item.cache_path.clone();
                }
            }
        }
    })
    .await
    .expect("timed out waiting for archive entry thumbnail");

    assert!(
        Path::new(&cache_path).exists(),
        "expected archive entry thumbnail PNG on disk at {cache_path}"
    );

    kernel.shutdown().await;
}

#[tokio::test]
async fn fs_watcher_debounces_changes() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let watch_dir = tempdir().expect("create watch tempdir");
    let root_path = watch_dir.path().to_string_lossy().into_owned();

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let mut rx = kernel.events().subscribe();

    let watch_req = WatchDirectoryRequest {
        root_path: root_path.clone(),
    };
    let watch_raw = kernel
        .bridge()
        .invoke(
            commands::FS_WATCH_DIRECTORY,
            serde_json::to_value(watch_req).expect("serialize WatchDirectoryRequest"),
        )
        .await
        .expect("invoke fs:watch-directory");
    let watch_res: WatchDirectoryResponse =
        serde_json::from_value(watch_raw).expect("deserialize WatchDirectoryResponse");
    assert!(watch_res.watching);

    for name in ["watch_a.txt", "watch_b.txt", "watch_c.txt"] {
        fs::write(watch_dir.path().join(name), "changed").expect("write watched file");
    }

    let payload = timeout(Duration::from_secs(5), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus stayed open");
            if env.event == events::FS_ITEMS_CHANGED {
                let changed: FsItemsChangedPayload = serde_json::from_value(env.payload)
                    .expect("deserialize FsItemsChangedPayload");
                return changed;
            }
        }
    })
    .await
    .expect("timed out waiting for fs:items-changed");

    assert!(
        !payload.changes.is_empty(),
        "expected non-empty debounced changes list"
    );

    let unwatch_req = UnwatchDirectoryRequest {
        root_path: Some(root_path),
    };
    let unwatch_raw = kernel
        .bridge()
        .invoke(
            commands::FS_UNWATCH_DIRECTORY,
            serde_json::to_value(unwatch_req).expect("serialize UnwatchDirectoryRequest"),
        )
        .await
        .expect("invoke fs:unwatch-directory");
    let unwatch_res: UnwatchDirectoryResponse =
        serde_json::from_value(unwatch_raw).expect("deserialize UnwatchDirectoryResponse");
    assert!(!unwatch_res.watching);

    kernel.shutdown().await;
}
