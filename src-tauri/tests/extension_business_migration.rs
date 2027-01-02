#![cfg(all(
    windows,
    feature = "plugin-extension-host",
    feature = "plugin-thumb-generator",
    feature = "plugin-asset-vault"
))]
//! Real independent ZIPs, actual production BridgeRegistry and Windows worker.
//! Run with an ordinary Windows token. Inputs and config/cache use a private tempdir.

use filelane_lib::{
    build_headless_kernel,
    core::{AssetMediaRegistry, BackendKernel},
    shared::{
        domain::{LodLevel, ThumbTaskDescriptor},
        protocol::{RequestThumbBatchRequest, ThumbBatchReadyPayload, commands, events},
    },
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

const PRINT: &str = "io.filelane.extensions.print-dimensions";
const IMAGE: &str = "io.filelane.extensions.image-metadata";
const SVG: &str = "io.filelane.extensions.svg";
const PNM: &str = "io.filelane.extensions.pnm";
const MODEL: &str = "io.filelane.extensions.model-preview";
const INSPECT: &str = "extension-host:inspect";
const TOOL: &str = "extension-host:run-tool";
const PREVIEW: &str = "extension-host:render-preview";
const BUILTIN: &[&str] = &[
    "jpg", "jpeg", "png", "psd", "psb", "pdf", "raw", "dng", "tif", "tiff",
];
const ALL_MEDIA: &[&str] = &[
    "jpg", "jpeg", "png", "psd", "psb", "pdf", "raw", "dng", "tif", "tiff", "svg", "ppm", "obj",
];

fn provided(name: &str) -> PathBuf {
    let path = PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("set {name}")));
    assert!(
        path.is_file(),
        "missing independent fixture {name}: {path:?}"
    );
    path
}

async fn boot(root: &Path) -> Arc<BackendKernel> {
    let k = build_headless_kernel(root.join("cache"), root.join("config"))
        .await
        .unwrap();
    assert!(
        k.enabled_plugin_ids()
            .iter()
            .any(|id| id == "extension_host")
    );
    k
}

async fn ipc(k: &BackendKernel, cmd: &str, payload: Value) -> Value {
    k.bridge()
        .invoke(cmd, payload)
        .await
        .unwrap_or_else(|err| panic!("{cmd}: {err}"))
}

async fn install(k: &BackendKernel, id: &str, env: &str) {
    let row = ipc(
        k,
        commands::EXTENSION_HOST_INSTALL,
        json!({"path":provided(env)}),
    )
    .await;
    assert_eq!(row["manifest"]["id"], id);
    assert_eq!(row["enabled"], false, "{row}");
    assert_eq!(row["active"], false, "{row}");
}

async fn enable(k: &BackendKernel, id: &str, enabled: bool) {
    let row = ipc(
        k,
        commands::EXTENSION_HOST_SET_ENABLED,
        json!({"id":id,"enabled":enabled}),
    )
    .await;
    assert_eq!(row["enabled"], enabled, "{row}");
    assert_eq!(row["active"], enabled, "{row}");
}

fn providers(k: &BackendKernel) -> Vec<Option<String>> {
    let media = k.ctx().try_service::<AssetMediaRegistry>().unwrap();
    ALL_MEDIA
        .iter()
        .map(|ext| media.provider_signature_for_ext(ext))
        .collect()
}
fn preview_signature(k: &BackendKernel, ext: &str) -> Option<String> {
    k.ctx()
        .try_service::<AssetMediaRegistry>()
        .unwrap()
        .resolve_preview_provider(ext)
        .map(|p| format!("{}@{}", p.id(), p.version()))
}

async fn inspect(k: &BackendKernel, path: &Path, req: &str) -> Value {
    ipc(k, INSPECT, json!({"path":path,"requestId":req})).await
}
fn group<'a>(v: &'a Value, id: &str, cap: &str) -> &'a Value {
    v["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["extensionId"] == id && row["capabilityId"] == cap)
        .unwrap_or_else(|| panic!("missing inspector {id}/{cap}: {v}"))
}
fn fields(v: &Value) -> &[Value] {
    v["report"]["fields"]
        .as_array()
        .unwrap_or_else(|| panic!("missing report fields: {v}"))
}
fn field<'a>(v: &'a Value, label: &str) -> &'a Value {
    &fields(v)
        .iter()
        .find(|f| f["label"] == label)
        .unwrap_or_else(|| panic!("missing field {label}: {v}"))["value"]
}
fn near(v: &Value, label: &str, expected: f64, epsilon: f64) {
    let value = field(v, label)
        .as_f64()
        .unwrap_or_else(|| panic!("not numeric field {label}: {v}"));
    assert!(
        (value - expected).abs() <= epsilon,
        "{label}: expected {expected} got {value}",
    );
}

fn print_report(v: &Value) {
    near(v, "宽度像素", 600., 0.001);
    near(v, "高度像素", 300., 0.001);
    near(v, "水平分辨率", 150., 0.05);
    near(v, "垂直分辨率", 150., 0.05);
    near(v, "宽度", 101.6, 0.15);
    near(v, "高度", 50.8, 0.15);
    assert_eq!(field(v, "分辨率来源"), "PNG pHYs");
}
fn image_report(v: &Value) {
    near(v, "宽度像素", 120., 0.001);
    near(v, "高度像素", 60., 0.001);
    near(v, "方向", 6., 0.001);
    near(v, "水平分辨率", 300., 0.05);
    near(v, "垂直分辨率", 150., 0.05);
    assert_eq!(field(v, "分辨率来源"), "JPEG EXIF");
    near(v, "页面数", 1., 0.001);
}

async fn tool(k: &BackendKernel, id: &str, cap: &str, paths: &[PathBuf], request: &str) -> Value {
    ipc(
        k,
        TOOL,
        json!({"id":id,"capabilityId":cap,"paths":paths,"requestId":request}),
    )
    .await
}

#[derive(Debug, Eq, PartialEq)]
struct Stamp {
    hash: [u8; 32],
    mtime: SystemTime,
}
fn stamp(p: &Path) -> Stamp {
    Stamp {
        hash: Sha256::digest(fs::read(p).unwrap()).into(),
        mtime: fs::metadata(p).unwrap().modified().unwrap(),
    }
}
fn copy_fixture(root: &Path, env: &str, name: &str) -> PathBuf {
    let p = root.join(name);
    fs::copy(provided(env), &p).unwrap();
    p
}

async fn request_thumb(k: &BackendKernel, source: &Path, serial: u64) -> PathBuf {
    let mut rx = k.events().subscribe();
    let id = format!("migration-thumb-{serial}");
    let req = RequestThumbBatchRequest {
        generation: Some(40_000 + serial),
        items: vec![ThumbTaskDescriptor {
            id: id.clone(),
            source_path: Some(source.to_string_lossy().into_owned()),
            archive_source: None,
            mtime_ms: 0,
            target_lod: LodLevel::Lod1,
        }],
        silent: false,
    };
    ipc(
        k,
        commands::THUMB_REQUEST_BATCH,
        serde_json::to_value(req).unwrap(),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let Ok(event) = rx.recv().await else { continue };
            if event.event != events::THUMB_BATCH_READY {
                continue;
            }
            let batch: ThumbBatchReadyPayload = serde_json::from_value(event.payload).unwrap();
            if let Some(item) = batch.items.iter().find(|x| x.id == id) {
                return PathBuf::from(&item.cache_path);
            }
        }
    })
    .await
    .expect("real thumbnail pipeline did not publish")
}

async fn preview(k: &BackendKernel, p: &Path, size: u32) -> PathBuf {
    let v = ipc(k, PREVIEW, json!({"path":p,"maxSize":size})).await;
    PathBuf::from(
        v["path"]
            .as_str()
            .unwrap_or_else(|| panic!("missing preview: {v}")),
    )
}
fn read_image(p: &Path) {
    let img = image::open(p).unwrap_or_else(|e| panic!("invalid cache image {p:?}: {e}"));
    assert!(img.width() > 0 && img.height() > 0)
}

#[tokio::test]
#[ignore = "requires independently built print/image report packages, historical V1/V4 ZIPs and ordinary Windows token"]
async fn independently_delivered_business_reports_preserve_legacy_media_and_source_files() {
    let root = tempfile::tempdir().unwrap();
    let png = copy_fixture(root.path(), "FILELANE_MIGRATION_PRINT_PNG", "会议尺寸.png");
    let jpg = copy_fixture(root.path(), "FILELANE_MIGRATION_IMAGE_JPEG", "图片方向.jpg");
    let bad_png = root.path().join("bad.png");
    let bad_jpg = root.path().join("bad.jpg");
    fs::write(&bad_png, b"not a PNG").unwrap();
    fs::write(&bad_jpg, b"not a JPEG").unwrap();
    let pnm = root.path().join("legacy.ppm");
    fs::write(
        &pnm,
        [b"P6\n2 1\n255\n".as_slice(), &[240, 24, 17, 15, 190, 42]].concat(),
    )
    .unwrap();
    let svg = root.path().join("legacy.svg");
    fs::write(&svg,r#"<svg xmlns="http://www.w3.org/2000/svg" width="6" height="4"><rect width="6" height="4" fill="red"/></svg>"#).unwrap();
    let obj = root.path().join("legacy.obj");
    fs::write(
        &obj,
        b"v -1 -1 0\nv 1 -1 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 4 2\nf 2 4 3\nf 3 4 1\n",
    )
    .unwrap();
    let originals = [&png, &jpg, &bad_png, &bad_jpg, &pnm, &svg, &obj]
        .into_iter()
        .map(|p| (p.clone(), stamp(p)))
        .collect::<Vec<_>>();

    let k = boot(root.path()).await;
    let builtin = providers(&k);
    for ext in BUILTIN {
        let index = ALL_MEDIA.iter().position(|x| x == ext).unwrap();
        assert!(
            builtin[index]
                .as_deref()
                .unwrap()
                .starts_with("builtin-raster-design@"),
            "{ext}"
        );
        assert_eq!(
            preview_signature(&k, ext),
            None,
            "newly isolated host had explicit extension preview for {ext}"
        );
    }
    let start = Instant::now();
    let png_cache = request_thumb(&k, &png, 1).await;
    read_image(&png_cache);
    let png_cold = start.elapsed().as_secs_f64() * 1000.;
    let start = Instant::now();
    let jpg_cache = request_thumb(&k, &jpg, 2).await;
    read_image(&jpg_cache);
    let jpg_cold = start.elapsed().as_secs_f64() * 1000.;
    let builtin_bytes = [fs::read(&png_cache).unwrap(), fs::read(&jpg_cache).unwrap()];

    for (id, env) in [
        (SVG, "FILELANE_EXTENSION_TEST_SVG_ZIP"),
        (PNM, "FILELANE_EXTENSION_TEST_PNM_ZIP"),
        (MODEL, "FILELANE_MODEL_TEST_ZIP"),
    ] {
        install(&k, id, env).await;
        enable(&k, id, true).await;
    }
    let legacy = providers(&k);
    for (ext, id) in [("svg", SVG), ("ppm", PNM), ("obj", MODEL)] {
        let index = ALL_MEDIA.iter().position(|x| *x == ext).unwrap();
        assert!(
            legacy[index].as_deref().unwrap().contains(id),
            "{ext} legacy signature changed"
        );
        assert!(preview_signature(&k, ext).unwrap().contains(id));
    }
    let mut legacy_previews = Vec::new();
    let mut legacy_metrics = Vec::new();
    for (id, source) in [(SVG, &svg), (PNM, &pnm), (MODEL, &obj)] {
        let start = Instant::now();
        let p = preview(&k, source, 128).await;
        let cold = start.elapsed().as_secs_f64() * 1000.;
        read_image(&p);
        let original = stamp(&p);
        let start = Instant::now();
        assert_eq!(preview(&k, source, 128).await, p);
        let warm = start.elapsed().as_secs_f64() * 1000.;
        assert_eq!(stamp(&p), original, "legacy cache rewritten");
        legacy_metrics.push(json!({"id":id,"n":1,"coldMs":cold,"warmMs":warm}));
        legacy_previews.push((p, original));
    }

    install(&k, PRINT, "FILELANE_MIGRATION_PRINT_ZIP").await;
    install(&k, IMAGE, "FILELANE_MIGRATION_IMAGE_ZIP").await;
    assert_eq!(providers(&k), legacy);
    assert!(
        inspect(&k, &png, "disabled-print").await["groups"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        inspect(&k, &jpg, "disabled-image").await["groups"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    enable(&k, PRINT, true).await;
    enable(&k, IMAGE, true).await;
    assert_eq!(
        providers(&k),
        legacy,
        "read-only reporting packages changed thumbnail provider selection"
    );
    for ext in BUILTIN {
        assert_eq!(
            preview_signature(&k, ext),
            None,
            "report packages hijacked native explicit-preview capability for {ext}"
        );
    }

    let start = Instant::now();
    assert_eq!(request_thumb(&k, &png, 3).await, png_cache);
    let png_warm = start.elapsed().as_secs_f64() * 1000.;
    let start = Instant::now();
    assert_eq!(request_thumb(&k, &jpg, 4).await, jpg_cache);
    let jpg_warm = start.elapsed().as_secs_f64() * 1000.;
    assert_eq!(fs::read(&png_cache).unwrap(), builtin_bytes[0]);
    assert_eq!(fs::read(&jpg_cache).unwrap(), builtin_bytes[1]);

    let mut measurements = Vec::new();
    for (id, cap, source, verify) in [
        (PRINT, "print-dimensions", &png, print_report as fn(&Value)),
        (IMAGE, "image-metadata", &jpg, image_report as fn(&Value)),
    ] {
        let mut cold = Vec::new();
        let mut warm = Vec::new();
        for n in 0..4 {
            let path = root.path().join(format!(
                "perf-{cap}-{n}.{}",
                source.extension().unwrap().to_str().unwrap()
            ));
            fs::copy(source, &path).unwrap();
            let original = stamp(&path);
            let now = Instant::now();
            let first = inspect(&k, &path, &format!("cold-{cap}-{n}")).await;
            cold.push(now.elapsed().as_secs_f64() * 1000.);
            let v = group(&first, id, cap);
            assert_eq!(v["cached"], false);
            verify(v);
            let now = Instant::now();
            let second = inspect(&k, &path, &format!("warm-{cap}-{n}")).await;
            warm.push(now.elapsed().as_secs_f64() * 1000.);
            let hit = group(&second, id, cap);
            assert_eq!(hit["cached"], true);
            assert_eq!(hit["report"], v["report"]);
            assert_eq!(stamp(&path), original, "report mutated private source");
        }
        measurements.push(json!({"id":id,"coldMs":cold,"warmMs":warm}));
    }
    let print = inspect(&k, &png, "primary-print").await;
    print_report(group(&print, PRINT, "print-dimensions"));
    let info = inspect(&k, &jpg, "primary-image").await;
    image_report(group(&info, IMAGE, "image-metadata"));
    let p2 = root.path().join("会议尺寸副本.png");
    fs::copy(&png, &p2).unwrap();
    let j2 = root.path().join("图片方向副本.jpg");
    fs::copy(&jpg, &j2).unwrap();
    let p2_stamp = stamp(&p2);
    let j2_stamp = stamp(&j2);
    for (id, cap, paths) in [
        (
            PRINT,
            "print-dimensions-batch",
            vec![png.clone(), p2.clone()],
        ),
        (IMAGE, "image-metadata-batch", vec![jpg.clone(), j2.clone()]),
    ] {
        let v = tool(&k, id, cap, &paths, cap).await;
        assert_eq!(v["extensionId"], id);
        assert_eq!(v["capabilityId"], cap);
        let values = fields(&v);
        assert!(values.len() >= 2, "two-file batch report empty: {v}");
        let text = v["report"].to_string();
        for source in &paths {
            assert!(
                text.contains(source.file_name().unwrap().to_str().unwrap()),
                "batch omitted a source: {v}"
            );
        }
        for (i, source) in paths.iter().enumerate() {
            let name = source.file_name().unwrap().to_str().unwrap();
            let prefix = format!("[{}] {name} · ", i + 1);
            let px = field(&v, &(prefix.clone() + "宽度像素"));
            assert_eq!(px.as_u64(), Some(if id == PRINT { 600 } else { 120 }));
            assert!(
                fields(&v)
                    .iter()
                    .any(|f| f["label"] == prefix.clone() + "宽度像素" && f["unit"] == "px")
            );
        }
        println!("[migration batch report] {id} {}", v["report"]);
    }
    assert_eq!(stamp(&p2), p2_stamp);
    assert_eq!(stamp(&j2), j2_stamp);
    for (id, cap, bad, wrong, inspect_cap) in [
        (
            PRINT,
            "print-dimensions-batch",
            &bad_png,
            &jpg,
            "print-dimensions",
        ),
        (
            IMAGE,
            "image-metadata-batch",
            &bad_jpg,
            &png,
            "image-metadata",
        ),
    ] {
        for (kind, path) in [("wrong", wrong), ("malformed", bad)] {
            let result=k.bridge().invoke(TOOL,json!({"id":id,"capabilityId":cap,"paths":[path],"requestId":format!("{kind}-{cap}")})).await;
            assert!(result.is_err(), "unexpected {kind} result {result:?}");
        }
        for n in 0..2 {
            let bad_report = inspect(&k, bad, &format!("bad-{inspect_cap}-{n}")).await;
            let v = group(&bad_report, id, inspect_cap);
            assert!(v["error"].as_str().is_some_and(|s| !s.is_empty()), "{v}");
            assert_eq!(v["cached"], false, "malformed file error was cached");
        }
    }

    for (id, cap, path) in [
        (PRINT, "print-dimensions", &png),
        (IMAGE, "image-metadata", &jpg),
    ] {
        enable(&k, id, false).await;
        let result = inspect(&k, path, &format!("after-disable-{cap}")).await;
        assert!(result["groups"].as_array().unwrap().is_empty());
        enable(&k, id, true).await;
        let result = inspect(&k, path, &format!("after-enable-{cap}")).await;
        assert_eq!(
            group(&result, id, cap)["cached"],
            false,
            "disabled owner retained its report cache"
        );
    }
    for (i, p) in [&svg, &pnm, &obj].into_iter().enumerate() {
        assert_eq!(
            preview(&k, p, 128).await,
            legacy_previews[i].0,
            "report package changes invalidated old media cache"
        );
        assert_eq!(stamp(&legacy_previews[i].0), legacy_previews[i].1);
    }
    assert_eq!(providers(&k), legacy);
    for (p, original) in &originals {
        assert_eq!(&stamp(p), original, "source changed: {p:?}");
    }
    println!(
        "[migration metrics] {}",
        json!({
            "inspector":measurements,"builtinPng":{"coldMs":png_cold,"warmMs":png_warm},
            "builtinJpg":{"coldMs":jpg_cold,"warmMs":jpg_warm},"legacyMedia":legacy_metrics,"providers":legacy
        })
    );
    k.shutdown().await;
    drop(k);

    let k = boot(root.path()).await;
    assert_eq!(providers(&k), legacy);
    for (id, cap, p, verify) in [
        (PRINT, "print-dimensions", &png, print_report as fn(&Value)),
        (IMAGE, "image-metadata", &jpg, image_report as fn(&Value)),
    ] {
        let result = inspect(&k, p, &format!("post-restart-{cap}")).await;
        let v = group(&result, id, cap);
        assert_eq!(v["cached"], false);
        verify(v);
    }
    for id in [PRINT, IMAGE, SVG, PNM, MODEL] {
        enable(&k, id, false).await;
    }
    assert_eq!(
        providers(&k),
        builtin,
        "disabling all test packages did not restore original registry"
    );
    for p in [&svg, &pnm, &obj] {
        let result = ipc(&k, PREVIEW, json!({"path":p,"maxSize":128})).await;
        assert!(
            result["path"].is_null(),
            "disabled media provider still returned its cached preview"
        );
    }
    for (p, original) in &originals {
        assert_eq!(&stamp(p), original, "source changed after restart: {p:?}");
    }
    k.shutdown().await;
}
