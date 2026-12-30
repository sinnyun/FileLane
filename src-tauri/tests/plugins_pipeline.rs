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
    ListArchiveEntriesRequest, ListArchiveEntriesResponse, ListChildrenRequest,
    ListChildrenResponse, QueryIndexRequest, QueryIndexResponse, ScanDirectoryRequest,
    ScanDirectoryResponse, SetPriorityViewportRequest, SetPriorityViewportResponse,
    ThumbBatchReadyPayload, UnwatchDirectoryRequest, UnwatchDirectoryResponse,
    WatchDirectoryRequest, WatchDirectoryResponse, commands, events,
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
        excluded_dirs: Vec::new(),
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
        recursive: None,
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
        recursive: None,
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

#[tokio::test]
async fn fs_list_children_returns_shallow_paginated_entries_and_ignores_lane_dir() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let root_dir = tempdir().expect("create root tempdir");

    // Top-level structure: 1 ignored dir (.lane), 2 visible dirs, 2 visible files, plus deep nested files.
    fs::create_dir_all(root_dir.path().join(".lane")).expect("create .lane");
    fs::write(root_dir.path().join(".lane/project.json"), "{}").expect("write .lane project");
    fs::create_dir_all(root_dir.path().join("3D")).expect("create 3D dir");
    fs::create_dir_all(root_dir.path().join("Design/Sub")).expect("create Design/Sub dir");
    fs::write(root_dir.path().join("hero.png"), create_tiny_png_bytes(10, 20, 30))
        .expect("write hero.png");
    fs::write(root_dir.path().join("spec.pdf"), "pdf").expect("write spec.pdf");
    for i in 0..12 {
        fs::write(root_dir.path().join("3D").join(format!("render_{i:02}.png")), "png")
            .expect("write nested file");
    }

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let root_path = root_dir.path().to_string_lossy().into_owned();

    // 1) Even BEFORE scanning, fs:list-children falls back to fast single-level read_dir.
    let pre_scan_raw = kernel
        .bridge()
        .invoke(
            commands::FS_LIST_CHILDREN,
            serde_json::to_value(ListChildrenRequest {
                parent_path: root_path.clone(),
                offset: Some(0),
                limit: Some(10),
                include_hidden: Some(false),
            })
            .expect("serialize ListChildrenRequest"),
        )
        .await
        .expect("invoke pre-scan fs:list-children");
    let pre_scan: ListChildrenResponse =
        serde_json::from_value(pre_scan_raw).expect("deserialize pre-scan ListChildrenResponse");
    assert_eq!(pre_scan.total_count, 4);
    assert_eq!(pre_scan.direct_folder_count, 2);
    assert_eq!(pre_scan.direct_file_count, 2);
    assert!(!pre_scan.entries.iter().any(|e| e.name == ".lane"));

    // 2) Scan full tree, then verify arena-backed list_children returns direct counts + recursive total.
    let mut rx = kernel.events().subscribe();
    let scan_raw = kernel
        .bridge()
        .invoke(
            commands::FS_SCAN_DIRECTORY,
            serde_json::to_value(ScanDirectoryRequest {
                excluded_dirs: Vec::new(),
                root_path: root_path.clone(),
                initial_window_limit: Some(500),
                max_chunk_size: Some(200),
            })
            .expect("serialize ScanDirectoryRequest"),
        )
        .await
        .expect("invoke fs:scan-directory");
    let scan_res: ScanDirectoryResponse =
        serde_json::from_value(scan_raw).expect("deserialize ScanDirectoryResponse");

    timeout(Duration::from_secs(10), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus stayed open");
            if env.event == events::FS_SCAN_COMPLETE {
                let done: FsScanCompletePayload =
                    serde_json::from_value(env.payload).expect("deserialize FsScanCompletePayload");
                if done.task_id == scan_res.task_id {
                    break;
                }
            }
        }
    })
    .await
    .expect("timed out waiting for scan complete");

    let post_scan_raw = kernel
        .bridge()
        .invoke(
            commands::FS_LIST_CHILDREN,
            serde_json::to_value(ListChildrenRequest {
                parent_path: root_path.clone(),
                offset: Some(0),
                limit: Some(2),
                include_hidden: Some(false),
            })
            .expect("serialize ListChildrenRequest"),
        )
        .await
        .expect("invoke post-scan fs:list-children");
    let post_scan: ListChildrenResponse =
        serde_json::from_value(post_scan_raw).expect("deserialize post-scan ListChildrenResponse");
    assert_eq!(post_scan.total_count, 4);
    assert_eq!(post_scan.entries.len(), 2);
    assert_eq!(post_scan.direct_folder_count, 2);
    assert_eq!(post_scan.direct_file_count, 2);
    // 4 top-level + 12 in 3D + 1 Sub in Design = 17 total recursive entries (.lane excluded)
    assert_eq!(post_scan.total_recursive_count, 17);

    // 3) Query direct children of nested `3D` folder with pagination.
    let sub_raw = kernel
        .bridge()
        .invoke(
            commands::FS_LIST_CHILDREN,
            serde_json::to_value(ListChildrenRequest {
                parent_path: root_dir.path().join("3D").to_string_lossy().into_owned(),
                offset: Some(5),
                limit: Some(4),
                include_hidden: Some(false),
            })
            .expect("serialize sub ListChildrenRequest"),
        )
        .await
        .expect("invoke sub fs:list-children");
    let sub_res: ListChildrenResponse =
        serde_json::from_value(sub_raw).expect("deserialize sub ListChildrenResponse");
    assert_eq!(sub_res.total_count, 12);
    assert_eq!(sub_res.entries.len(), 4);

    kernel.shutdown().await;
}

#[tokio::test]
#[ignore = "Manual real-folder performance benchmark (set FILELANE_BENCH_DIR)"]
async fn bench_real_folder_pipeline() {
    use filelane_lib::shared::protocol::RequestThumbBatchRequest;

    let target = std::env::var("FILELANE_BENCH_DIR")
        .unwrap_or_else(|_| r"D:\桌面文件夹\测试\huawei1024\restored".to_string());
    let target_path = Path::new(&target);
    assert!(target_path.exists(), "benchmark folder does not exist: {target}");

    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    // 1. Pre-scan single-level fallback fs:list-children
    let t0 = Instant::now();
    let pre_raw = kernel
        .bridge()
        .invoke(
            commands::FS_LIST_CHILDREN,
            serde_json::to_value(ListChildrenRequest {
                parent_path: target.clone(),
                offset: Some(0),
                limit: Some(24),
                include_hidden: Some(false),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let pre_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let pre: ListChildrenResponse = serde_json::from_value(pre_raw).unwrap();

    // 2. Full recursive scan
    let mut rx = kernel.events().subscribe();
    let t_scan = Instant::now();
    let scan_raw = kernel
        .bridge()
        .invoke(
            commands::FS_SCAN_DIRECTORY,
            serde_json::to_value(ScanDirectoryRequest {
                excluded_dirs: Vec::new(),
                root_path: target.clone(),
                initial_window_limit: Some(500),
                max_chunk_size: Some(200),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let invoke_ms = t_scan.elapsed().as_secs_f64() * 1000.0;
    let scan_res: ScanDirectoryResponse = serde_json::from_value(scan_raw).unwrap();

    let complete = timeout(Duration::from_secs(15), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus open");
            if env.event == events::FS_SCAN_COMPLETE {
                let done: FsScanCompletePayload = serde_json::from_value(env.payload).unwrap();
                if done.task_id == scan_res.task_id {
                    return done;
                }
            }
        }
    })
    .await
    .expect("scan complete");
    let scan_total_ms = t_scan.elapsed().as_secs_f64() * 1000.0;

    // 3. Post-scan O(1) list-children on root and 3D/ (191 items)
    let t_root = Instant::now();
    let post_root_raw = kernel
        .bridge()
        .invoke(
            commands::FS_LIST_CHILDREN,
            serde_json::to_value(ListChildrenRequest {
                parent_path: target.clone(),
                offset: Some(0),
                limit: Some(24),
                include_hidden: Some(false),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let post_root_ms = t_root.elapsed().as_secs_f64() * 1000.0;
    let post_root: ListChildrenResponse = serde_json::from_value(post_root_raw).unwrap();

    let sub_3d = target_path.join("3D").to_string_lossy().into_owned();
    let t_3d = Instant::now();
    let post_3d_raw = kernel
        .bridge()
        .invoke(
            commands::FS_LIST_CHILDREN,
            serde_json::to_value(ListChildrenRequest {
                parent_path: sub_3d.clone(),
                offset: Some(0),
                limit: Some(24),
                include_hidden: Some(false),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let post_3d_ms = t_3d.elapsed().as_secs_f64() * 1000.0;
    let post_3d: ListChildrenResponse = serde_json::from_value(post_3d_raw).unwrap();

    // 4. Fuzzy search benchmark
    let t_q = Instant::now();
    let q_raw = kernel
        .bridge()
        .invoke(
            commands::FS_QUERY_INDEX,
            serde_json::to_value(QueryIndexRequest {
                query: "KV".to_string(),
                root_path: Some(target.clone()),
                limit: Some(50),
                offset: Some(0),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let query_ms = t_q.elapsed().as_secs_f64() * 1000.0;
    let q_res: QueryIndexResponse = serde_json::from_value(q_raw).unwrap();

    // 5. Cold vs warm thumbnail batch for the first 16 raster PNG/JPG images in 3D/
    let img_tasks: Vec<ThumbTaskDescriptor> = post_3d
        .entries
        .iter()
        .filter(|e| {
            e.kind == filelane_lib::shared::domain::CanvasItemKind::Image
                && e.size > 0
                && !e.path.to_ascii_lowercase().ends_with(".svg")
        })
        .take(16)
        .map(|e| ThumbTaskDescriptor {
            id: e.id.clone(),
            source_path: Some(e.path.clone()),
            archive_source: None,
            mtime_ms: e.mtime_ms,
            target_lod: LodLevel::Lod1,
        })
        .collect();
    let expected_thumbs = img_tasks.len();

    let t_cold = Instant::now();
    let _ = kernel
        .bridge()
        .invoke(
            commands::THUMB_REQUEST_BATCH,
            serde_json::to_value(RequestThumbBatchRequest {
                generation: Some(1),
                items: img_tasks.clone(),
                silent: false,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let mut got_cold = 0usize;
    let _ = timeout(Duration::from_secs(10), async {
        while got_cold < expected_thumbs {
            if let Some(env) = recv_event(&mut rx).await
                && env.event == events::THUMB_BATCH_READY
            {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(env.payload).unwrap();
                if batch.generation == 1 {
                    got_cold += batch.items.len();
                }
            }
        }
    })
    .await;
    let cold_thumb_ms = t_cold.elapsed().as_secs_f64() * 1000.0;

    // Warm in-memory hit-cache repeat
    let t_warm = Instant::now();
    let _ = kernel
        .bridge()
        .invoke(
            commands::THUMB_REQUEST_BATCH,
            serde_json::to_value(RequestThumbBatchRequest {
                generation: Some(2),
                items: img_tasks,
                silent: false,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let mut got_warm = 0usize;
    let _ = timeout(Duration::from_secs(5), async {
        while got_warm < expected_thumbs {
            if let Some(env) = recv_event(&mut rx).await
                && env.event == events::THUMB_BATCH_READY
            {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(env.payload).unwrap();
                if batch.generation == 2 {
                    got_warm += batch.items.len();
                }
            }
        }
    })
    .await;
    let warm_thumb_ms = t_warm.elapsed().as_secs_f64() * 1000.0;

    println!("=== REAL BENCHMARK: {target} ===");
    println!(
        "1. Pre-scan shallow list-children(root): {pre_ms:.2} ms (direct={}, folders={}, files={})",
        pre.total_count, pre.direct_folder_count, pre.direct_file_count
    );
    println!(
        "2. fs:scan-directory invoke: {invoke_ms:.2} ms | full scan: {scan_total_ms:.2} ms (total_indexed={})",
        complete.total_indexed
    );
    println!(
        "3. Post-scan O(1) list-children(root): {post_root_ms:.3} ms (direct={}, recursive={})",
        post_root.total_count, post_root.total_recursive_count
    );
    println!(
        "4. Post-scan O(1) list-children(3D/):  {post_3d_ms:.3} ms (direct={}, page={})",
        post_3d.total_count, post_3d.entries.len()
    );
    println!(
        "5. Fuzzy query 'KV':                   {query_ms:.3} ms (matched={}/{})",
        q_res.matched, q_res.total_indexed
    );
    println!(
        "6. Thumbs cold ({got_cold}/{expected_thumbs} imgs):         {cold_thumb_ms:.2} ms | warm hit-cache ({got_warm}/{expected_thumbs}): {warm_thumb_ms:.2} ms"
    );

    kernel.shutdown().await;
}

#[tokio::test]
async fn disk_transfers_preserve_names_and_unscanned_siblings() {
    let root = tempdir().unwrap();
    let dir = root.path();
    let kernel = build_headless_kernel(dir.join("cache"), dir.join("config")).await.unwrap();
    let target = dir.join("target");
    fs::create_dir(&target).unwrap();
    let src = dir.join("素材.png");
    fs::write(&src, b"original").unwrap();
    fs::write(target.join("existing.txt"), b"keep").unwrap();
    let req = serde_json::json!({"sourcePath":src,"targetDir":target});
    let bridge = kernel.bridge();
    let copied = bridge.invoke(commands::FS_COPY_ENTRY, req.clone()).await.unwrap();
    assert_eq!(fs::read(copied["newPath"].as_str().unwrap()).unwrap(), b"original");
    fs::write(&src, b"changed").unwrap();
    for cmd in [commands::FS_MOVE_ENTRY, commands::FS_COPY_ENTRY] {
        assert!(bridge.invoke(cmd, req.clone()).await.is_err());
    }
    assert_eq!(fs::read(target.join("素材.png")).unwrap(), b"original");
    let page = bridge.invoke(commands::FS_LIST_CHILDREN, serde_json::json!({"parentPath":target})).await.unwrap();
    assert_eq!(page["totalCount"], 2);
    let other = dir.join("other");
    fs::create_dir(&other).unwrap();
    let moved = bridge.invoke(commands::FS_MOVE_ENTRY, serde_json::json!({"sourcePath":src,"targetDir":other})).await.unwrap();
    assert_eq!(moved["moved"], true);
    assert!(!src.exists());
    assert_eq!(fs::read(other.join("素材.png")).unwrap(), b"changed");
    #[cfg(windows)]
    for query in ["*.PNG", "素材 ext:png", "素?.png"] {
        let results = bridge.invoke(commands::FS_QUERY_INDEX, serde_json::json!({"query":query,"rootPath":target})).await.unwrap();
        assert_eq!(results["matched"], 1, "{query}");
    }
}

#[cfg(windows)]
#[tokio::test]
async fn native_psd_thumbnail_preserves_color() {
    let root = tempdir().unwrap();
    let dir = root.path();
    let kernel = build_headless_kernel(dir.join("cache"), dir.join("config")).await.unwrap();
    let mut rx = kernel.events().subscribe();
    let path = dir.join("red.psd");
    // Flattened 1x1 RGB PSD, uncompressed, with no embedded JPEG.
    let mut data = [0u8; 43];
    data[..4].copy_from_slice(b"8BPS");
    for (index, value) in [(5,1), (13,3), (17,1), (21,1), (23,8), (25,3), (40,255)] {
        data[index] = value;
    }
    fs::write(&path, data).unwrap();
    kernel.bridge().invoke(commands::THUMB_SET_PRIORITY_VIEWPORT, serde_json::json!({
        "generation": 1,
        "items": [{"id":"red","sourcePath":path,"mtimeMs":1,"targetLod":"lod1"}]
    })).await.unwrap();
    let item = timeout(Duration::from_secs(8), async {
        loop {
            let event = recv_event(&mut rx).await.unwrap();
            if event.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(event.payload).unwrap();
                return batch.items.into_iter().find(|i| i.id == "red").unwrap();
            }
        }
    }).await.unwrap();
    let pixels = image::open(item.cache_path).unwrap().into_rgba8();
    assert_eq!(pixels.get_pixel(0,0).0, [255,0,0,255]);
}

#[cfg(windows)]
#[tokio::test]
async fn transfer_between_temp_and_build_volumes() {
    let source = tempdir().unwrap();
    let target = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
    let dir = source.path();
    let kernel = build_headless_kernel(dir.join("cache"), dir.join("config")).await.unwrap();
    let path = dir.join("volume-test.bin");
    let bytes = vec![17u8; 65537];
    fs::write(&path, &bytes).unwrap();
    kernel.bridge().invoke(commands::FS_MOVE_ENTRY, serde_json::json!({
        "sourcePath":path,"targetDir":target.path()
    })).await.unwrap();
    assert_eq!(fs::read(target.path().join("volume-test.bin")).unwrap(), bytes);
    assert!(!path.exists());
}

#[cfg(windows)]
#[tokio::test]
async fn native_listing_and_design_previews_share_paths_and_colors() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path().join("设计");
    fs::create_dir(&dir).unwrap();
    let kernel = build_headless_kernel(tmp.path().join("cache"), tmp.path().join("config")).await.unwrap();
    let mut rx = kernel.events().subscribe();
    let png = create_tiny_png_bytes(10, 70, 130);
    for (name, preview) in [
        ("a.CDR", "previews/thumbnail.png"),
        ("b.kra", "mergedimage.png"),
        ("c.sketch", "previews/preview.png"),
        ("d.fig", "thumbnail.png"),
    ] {
        create_store_zip(&dir.join(name), preview, &png);
    }
    fs::create_dir(dir.join(".lane")).unwrap();
    let bridge = kernel.bridge();
    let mut tasks = Vec::new();
    for offset in [0, 2] {
        let page = bridge.invoke(commands::FS_LIST_CHILDREN, serde_json::json!({
            "parentPath": dir, "offset":offset, "limit":2
        })).await.unwrap();
        let page: ListChildrenResponse = serde_json::from_value(page).unwrap();
        assert_eq!(page.total_count, 4);
        assert_eq!(page.entries.len(), 2);
        for item in page.entries {
            assert!(item.mtime_ms > 0 && item.size > 0);
            assert_eq!(serde_json::to_value(item.kind).unwrap(), "image");
            assert_eq!(Path::new(&item.path), dir.join(&item.name));
            tasks.push(serde_json::json!({
                "id":item.id,"sourcePath":item.path,"mtimeMs":item.mtime_ms,"targetLod":"lod2"
            }));
        }
    }
    bridge.invoke(commands::THUMB_REQUEST_BATCH, serde_json::json!({"items":tasks})).await.unwrap();
    let mut seen = std::collections::HashSet::new();
    timeout(Duration::from_secs(8), async {
        while seen.len() < 4 {
            let event = recv_event(&mut rx).await.unwrap();
            if event.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(event.payload).unwrap();
                for item in batch.items {
                    let pixels = image::open(item.cache_path).unwrap().into_rgba8();
                    assert_eq!(pixels.get_pixel(0, 0).0, [10, 70, 130, 255]);
                    seen.insert(item.id);
                }
            }
        }
    }).await.expect("missing native preview");
}

#[cfg(windows)]
#[tokio::test]
async fn windows_search_requires_scope_and_limits_local_fallback() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path();
    let kernel = build_headless_kernel(dir.join("cache"), dir.join("config")).await.unwrap();
    let bridge = kernel.bridge();
    assert!(bridge.invoke(commands::FS_WINDOWS_SEARCH, serde_json::json!({
        "rootPath":"", "query":"report"
    })).await.is_err());
    let src = dir.join("report.txt");
    fs::write(&src, "test").unwrap();
    for name in ["inside", "outside"] {
        fs::create_dir(dir.join(name)).unwrap();
        bridge.invoke(commands::FS_COPY_ENTRY, serde_json::json!({
            "sourcePath":src, "targetDir":dir.join(name)
        })).await.unwrap();
    }
    let result = bridge.invoke(commands::FS_WINDOWS_SEARCH, serde_json::json!({
        "rootPath":dir.join("inside"), "query":"report", "limit":1
    })).await.unwrap();
    if result["fallback"] == true {
        assert_eq!(result["entries"].as_array().unwrap().len(), 1);
        assert_eq!(result["hasMore"], false);
    }
    for entry in result["entries"].as_array().unwrap() {
        assert!(Path::new(entry["path"].as_str().unwrap()).starts_with(dir.join("inside")));
    }
}

#[tokio::test]
#[ignore = "Manual real-project smoke test (set FILELANE_TEST_PROJECT_DIR)"]
async fn real_project_sync_smoke() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            std::env::var("RUST_LOG").unwrap_or_else(|_| "info,filelane_lib=info".to_string()),
        )
        .with_test_writer()
        .try_init();

    let project_dir = std::env::var("FILELANE_TEST_PROJECT_DIR")
        .unwrap_or_else(|_| r"D:\桌面文件夹\测试".to_string());
    let tmp = tempdir().unwrap();
    let kernel = build_headless_kernel(tmp.path().join("cache"), tmp.path().join("config"))
        .await
        .unwrap();
    let mut rx = kernel.events().subscribe();
    let bridge = kernel.bridge();

    // 1. Bind mirrored thumbnail root to project directory.
    let root_resp = bridge
        .invoke(
            commands::THUMB_SET_PROJECT_ROOT,
            serde_json::json!({ "rootPath": project_dir }),
        )
        .await
        .unwrap();
    println!("[test] thumb:set-project-root => {root_resp}");

    // 2. Start watching the project directory (exact same order as projectBackgroundSync).
    let watch_resp = bridge
        .invoke(
            commands::FS_WATCH_DIRECTORY,
            serde_json::json!({ "rootPath": project_dir }),
        )
        .await
        .unwrap();
    println!("[test] fs:watch-directory => {watch_resp}");

    // 3. Save initial single-root project.json inside <project>/.filelane/project.json.
    let project_file = Path::new(&project_dir)
        .join(".filelane")
        .join("project.json");
    let _ = bridge
        .invoke(
            commands::HOST_SAVE_WORKSPACE,
            serde_json::json!({
                "path": project_file,
                "document": {
                    "version": 1,
                    "name": "测试",
                    "rootPath": project_dir,
                    "viewport": {
                        "x": 0, "y": 0, "zoom": 1, "width": 1280, "height": 720,
                        "bounds": { "minX": 0, "minY": 0, "maxX": 1280, "maxY": 720 }
                    },
                    "items": [{
                        "id": "proj-root-test",
                        "kind": "folder",
                        "title": "测试",
                        "sourcePath": project_dir,
                        "archiveSource": null,
                        "mimeType": null,
                        "position": { "x": 100, "y": 80 },
                        "size": { "width": 520, "height": 380 },
                        "rotation": 0,
                        "zIndex": 1,
                        "parentGroupId": null,
                        "displayUrl": null,
                        "loadedLod": "lod0",
                        "metadata": { "manual": true, "lazyDirectory": true, "isProjectRoot": true }
                    }],
                    "relations": [],
                    "savedAt": "2026-12-26T16:00:00Z"
                }
            }),
        )
        .await
        .unwrap();

    // 4. Launch full background scan and queue lod1 thumbnails for image/design entries.
    let scan_resp = bridge
        .invoke(
            commands::FS_SCAN_DIRECTORY,
            serde_json::json!({ "rootPath": project_dir }),
        )
        .await
        .unwrap();
    println!("[test] fs:scan-directory => {scan_resp}");

    let mut total_indexed = 0usize;
    let mut queued_thumbs = 0usize;
    let mut ready_thumbs = 0usize;
    let mut watcher_events = 0usize;
    let mut leaked_filelane_paths: Vec<String> = Vec::new();
    let mut watcher_paths: Vec<String> = Vec::new();
    let mut scan_done = false;
    let idle_deadline = Duration::from_secs(3);

    loop {
        let wait_dur = if scan_done {
            idle_deadline
        } else {
            Duration::from_secs(20)
        };
        match timeout(wait_dur, recv_event(&mut rx)).await {
            Ok(Some(ev)) => match ev.event.as_str() {
                events::FS_CHUNK_READY => {
                    let payload: FsChunkReadyPayload = serde_json::from_value(ev.payload).unwrap();
                    total_indexed = payload.total_indexed;
                    let batch: Vec<serde_json::Value> = payload
                        .entries
                        .into_iter()
                        .filter(|e| {
                            let p = e.path.replace('\\', "/").to_lowercase();
                            if p.contains("/.filelane/") {
                                return false;
                            }
                            let ext = Path::new(&e.name)
                                .extension()
                                .and_then(|s| s.to_str())
                                .unwrap_or("")
                                .to_ascii_lowercase();
                            matches!(e.kind, filelane_lib::shared::domain::CanvasItemKind::Image)
                                || matches!(
                                    ext.as_str(),
                                    "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "ico" | "avif"
                                        | "heic" | "heif" | "tif" | "tiff" | "psd" | "psb" | "ai"
                                        | "eps" | "raw" | "dng" | "cr2" | "cr3" | "nef" | "arw"
                                )
                        })
                        .map(|e| {
                            serde_json::json!({
                                "id": e.id,
                                "sourcePath": e.path,
                                "archiveSource": null,
                                "mtimeMs": e.mtime_ms,
                                "targetLod": "lod1"
                            })
                        })
                        .collect();
                    if !batch.is_empty() {
                        queued_thumbs += batch.len();
                        let _ = bridge
                            .invoke(
                                commands::THUMB_REQUEST_BATCH,
                                serde_json::json!({ "items": batch }),
                            )
                            .await;
                    }
                }
                events::FS_SCAN_COMPLETE => {
                    let payload: FsScanCompletePayload =
                        serde_json::from_value(ev.payload).unwrap();
                    total_indexed = payload.total_indexed;
                    scan_done = true;
                    println!(
                        "[test] fs:scan-complete total_indexed={} elapsed_ms={} queued_thumbs={}",
                        payload.total_indexed, payload.elapsed_ms, queued_thumbs
                    );
                }
                events::THUMB_BATCH_READY => {
                    let payload: ThumbBatchReadyPayload =
                        serde_json::from_value(ev.payload).unwrap();
                    ready_thumbs += payload.items.len();
                }
                events::FS_ITEMS_CHANGED => {
                    let payload: FsItemsChangedPayload =
                        serde_json::from_value(ev.payload).unwrap();
                    watcher_events += payload.changes.len();
                    for ch in payload.changes {
                        let norm = ch.path.replace('\\', "/").to_lowercase();
                        if norm.contains("/.filelane/") || norm.ends_with("/.filelane") {
                            leaked_filelane_paths.push(ch.path.clone());
                        }
                        watcher_paths.push(ch.path);
                    }
                }
                _ => {}
            },
            Ok(None) | Err(_) => break,
        }
    }

    println!(
        "[test] SUMMARY: total_indexed={total_indexed}, queued_thumbs={queued_thumbs}, ready_thumbs={ready_thumbs}, watcher_events={watcher_events}, leaked_filelane={}",
        leaked_filelane_paths.len()
    );
    if !watcher_paths.is_empty() {
        println!("[test] watcher_paths: {watcher_paths:?}");
    }
    assert!(
        leaked_filelane_paths.is_empty(),
        "fs_watcher leaked .filelane paths: {leaked_filelane_paths:?}"
    );
}

#[cfg(feature = "plugin-project-intelligence")]
#[tokio::test]
async fn project_intelligence_returns_default_rules_and_analyzes_indexed_project() {
    use filelane_lib::shared::domain::{FolderInferencePolicy, FolderRule, IntelligenceSnapshot, WorkStage};
    use filelane_lib::shared::protocol::AnalyzeProjectRequest;

    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let proj = tempdir().expect("create project tempdir");

    fs::create_dir_all(proj.path().join("0")).unwrap();
    fs::create_dir_all(proj.path().join("导图")).unwrap();
    fs::create_dir_all(proj.path().join("平面设计文件/制作文件/下单文件")).unwrap();
    fs::write(proj.path().join("0/101-拱门-参考.jpg"), b"ref").unwrap();
    fs::write(proj.path().join("导图/方案v1.pdf"), b"pdf1").unwrap();
    fs::write(proj.path().join("平面设计文件/101-拱门.cdr"), b"d1").unwrap();
    fs::write(proj.path().join("平面设计文件/制作文件/101-拱门-制作文件.cdr"), b"p1").unwrap();
    fs::write(
        proj.path()
            .join("平面设计文件/制作文件/下单文件/101-拱门-制作文件_转曲X4.cdr"),
        b"o1",
    )
    .unwrap();

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");
    let mut rx = kernel.events().subscribe();
    let root_path = proj.path().to_string_lossy().into_owned();

    // 1. Verify default rules include `0`, `资料`, `xuan`, and `导图`.
    let rules_raw = kernel
        .bridge()
        .invoke(commands::INTEL_GET_DEFAULT_RULES, serde_json::Value::Null)
        .await
        .expect("intel:get-default-rules");
    let default_rules: Vec<FolderRule> = serde_json::from_value(rules_raw).unwrap();
    assert!(default_rules.iter().any(|r| r.pattern == "0" && r.inference == FolderInferencePolicy::Ignore));
    assert!(default_rules.iter().any(|r| r.pattern == "资料" && r.stage == WorkStage::Client));
    assert!(default_rules.iter().any(|r| r.pattern == "xuan" && r.stage == WorkStage::Render));
    assert!(default_rules.iter().any(|r| r.pattern == "导图" && r.stage == WorkStage::Proposal));

    // 2. Scan project into IndexArena.
    let scan_raw = kernel
        .bridge()
        .invoke(
            commands::FS_SCAN_DIRECTORY,
            serde_json::to_value(ScanDirectoryRequest {
                excluded_dirs: Vec::new(),
                root_path: root_path.clone(),
                initial_window_limit: Some(100),
                max_chunk_size: Some(50),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let scan_res: ScanDirectoryResponse = serde_json::from_value(scan_raw).unwrap();
    timeout(Duration::from_secs(10), async {
        loop {
            let env = recv_event(&mut rx).await.expect("event bus open");
            if env.event == events::FS_SCAN_COMPLETE {
                let done: FsScanCompletePayload = serde_json::from_value(env.payload).unwrap();
                if done.task_id == scan_res.task_id {
                    break;
                }
            }
        }
    })
    .await
    .expect("scan complete");

    // 3. Analyze project via IPC.
    let snap_raw = kernel
        .bridge()
        .invoke(
            commands::INTEL_ANALYZE_PROJECT,
            serde_json::to_value(AnalyzeProjectRequest {
                root_path,
                config: None,
            })
            .unwrap(),
        )
        .await
        .expect("intel:analyze-project");
    let snap: IntelligenceSnapshot = serde_json::from_value(snap_raw).unwrap();
    assert!(snap.total_files >= 5);
    assert!(snap.materials.iter().any(|m| m.name == "拱门" && !m.is_auxiliary));

    kernel.shutdown().await;
}
