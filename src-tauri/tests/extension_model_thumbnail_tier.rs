#![cfg(all(
    windows,
    feature = "plugin-extension-host",
    feature = "plugin-thumb-generator"
))]
//! Repeatable real backend cold/hot thumbnail timing and version-isolated cache verification.
//! All inputs, extension config/cache, and outputs belong to the disposable test root.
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
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const ID: &str = "io.filelane.extensions.model-preview";
async fn ipc(k: &BackendKernel, c: &str, p: Value) -> Value {
    k.bridge()
        .invoke(c, p)
        .await
        .unwrap_or_else(|e| panic!("{c}: {e}"))
}
async fn install(k: &BackendKernel, zip: &Path) -> Value {
    ipc(k, commands::EXTENSION_HOST_INSTALL, json!({"path":zip})).await
}
async fn enable(k: &BackendKernel) {
    let r = ipc(
        k,
        commands::EXTENSION_HOST_SET_ENABLED,
        json!({"id":ID,"enabled":true}),
    )
    .await;
    assert_eq!(r["active"], true, "{r}");
}
fn get_path(name: &str) -> PathBuf {
    PathBuf::from(
        std::env::var_os(name)
            .unwrap_or_else(|| panic!("set {name} to an independently built package")),
    )
}
struct Thumb {
    path: PathBuf,
    elapsed: f64,
    modified: std::time::SystemTime,
    sha: String,
    width: u32,
    height: u32,
}
async fn request(k: &BackendKernel, source: &Path, next: &mut u64, lod: LodLevel) -> Thumb {
    *next += 1;
    let generation = *next;
    let id = format!("native-model-tier-{generation}");
    let mut rx = k.events().subscribe();
    let r = RequestThumbBatchRequest {
        generation: Some(generation),
        items: vec![ThumbTaskDescriptor {
            id: id.clone(),
            source_path: Some(source.to_string_lossy().into_owned()),
            archive_source: None,
            mtime_ms: 0,
            target_lod: lod,
        }],
        silent: false,
    };
    let start = Instant::now();
    ipc(
        k,
        commands::THUMB_REQUEST_BATCH,
        serde_json::to_value(r).unwrap(),
    )
    .await;
    let path = tokio::time::timeout(Duration::from_secs(35), async {
        loop {
            let Ok(event) = rx.recv().await else {
                continue;
            };
            if event.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(event.payload).unwrap();
                if let Some(item) = batch.items.iter().find(|e| e.id == id) {
                    break PathBuf::from(&item.cache_path);
                }
            }
        }
    })
    .await
    .expect("actual thumb:batch-ready timeout");
    let elapsed = start.elapsed().as_secs_f64() * 1000.0;
    let bytes = fs::read(&path).unwrap();
    let sha = format!("{:x}", Sha256::digest(&bytes));
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let image = image::load_from_memory(&bytes).unwrap().to_rgba8();
    let colors = image.pixels().map(|p| p.0).collect::<HashSet<_>>();
    assert!(
        colors.len() >= 2 && image.pixels().any(|p| p.0[3] > 0),
        "model thumbnail blank: {}",
        source.display()
    );
    let (width, height) = image.dimensions();
    let limit = if lod == LodLevel::Lod0 { 64 } else { 256 };
    assert!(width > 0 && height > 0 && width <= limit && height <= limit);
    Thumb {
        path,
        elapsed,
        modified,
        sha,
        width,
        height,
    }
}
fn stats(samples: &[f64]) -> Value {
    let mut sorted = samples.to_vec();
    sorted.sort_by(f64::total_cmp);
    let n = sorted.len();
    let median = if n % 2 == 0 {
        (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
    } else {
        sorted[n / 2]
    };
    json!({"ms":samples,"medianMs":median,"p95Ms":sorted[((n as f64*0.95).ceil() as usize).saturating_sub(1)]})
}
async fn trials(
    k: &BackendKernel,
    sources: &[PathBuf],
    next: &mut u64,
    root_label: &str,
    lod: LodLevel,
    prior: Option<&[PathBuf]>,
) -> Vec<PathBuf> {
    let mut cold_ms = vec![];
    let mut hot_ms = vec![];
    let mut paths = vec![];
    let mut sizes = vec![];
    for (i, p) in sources.iter().enumerate() {
        let cold = request(k, p, next, lod).await;
        let hot = request(k, p, next, lod).await;
        if let Some(previous) = prior {
            assert_ne!(
                cold.path, previous[i],
                "provider version failed to invalidate thumbnail cache"
            );
        }
        assert_eq!(
            cold.path, hot.path,
            "same source/LOD/version did not use cached output"
        );
        assert_eq!(cold.modified, hot.modified, "thumbnail cache rewritten");
        assert_eq!(cold.sha, hot.sha, "thumbnail pixels changed on hit");
        cold_ms.push(cold.elapsed);
        hot_ms.push(hot.elapsed);
        paths.push(cold.path);
        sizes.push([cold.width, cold.height]);
    }
    println!(
        "BENCHMARK {}",
        json!({"version":root_label,"lod":if lod==LodLevel::Lod0{"lod0/64"}else{"lod1/256"},
        "cold":stats(&cold_ms),"hot":stats(&hot_ms),"imageSizes":sizes})
    );
    paths
}
#[tokio::test]
#[ignore = "needs independent v1.1.0 and v1.1.1 packages, normal Windows token"]
async fn model_thumbnail_version_switch_cache_benchmark() {
    let baseline = get_path("FILELANE_MODEL_BASELINE_ZIP");
    let updated = get_path("FILELANE_MODEL_UPDATE_ZIP");
    let t = tempfile::tempdir().unwrap();
    let k = build_headless_kernel(t.path().join("cache"), t.path().join("config"))
        .await
        .unwrap();
    assert!(k.enabled_plugin_ids().iter().any(|x| x == "extension_host"));
    let entry = install(&k, &baseline).await;
    assert_eq!(entry["manifest"]["id"], ID);
    assert_eq!(entry["manifest"]["version"], "1.1.0");
    assert_eq!(entry["active"], false);
    enable(&k).await;
    let media = k.ctx().try_service::<AssetMediaRegistry>().unwrap();
    let old_signature = media.provider_signature_for_ext("obj").unwrap();
    // Small, opaque, uneven tetrahedron. Optional path is explicitly supplied by
    // a test operator and copied into each unique temp source (not rewritten).
    let sample = if let Some(path) = std::env::var_os("FILELANE_MODEL_BENCH_SOURCE") {
        fs::read(path).unwrap()
    } else {
        b"v -1 -1 0\nv 1 -1 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n".to_vec()
    };
    let mut sources = vec![];
    for n in 0..8 {
        let p = t.path().join(format!("original-{n}.obj"));
        fs::write(&p, &sample).unwrap();
        sources.push(p);
    }
    let mut generation = 10u64;
    let old0 = trials(&k, &sources, &mut generation, "1.1.0", LodLevel::Lod0, None).await;
    let old1 = trials(&k, &sources, &mut generation, "1.1.0", LodLevel::Lod1, None).await;
    let new = install(&k, &updated).await;
    assert_eq!(new["manifest"]["id"], ID);
    assert_eq!(new["manifest"]["version"], "1.1.1");
    assert_eq!(new["enabled"], false);
    assert_eq!(new["active"], false);
    assert!(
        media.provider_signature_for_ext("obj").as_deref() != Some(old_signature.as_str()),
        "old runtime still active after update"
    );
    enable(&k).await;
    let new_signature = media.provider_signature_for_ext("obj").unwrap();
    assert_ne!(old_signature, new_signature);
    trials(
        &k,
        &sources,
        &mut generation,
        "1.1.1",
        LodLevel::Lod0,
        Some(&old0),
    )
    .await;
    trials(
        &k,
        &sources,
        &mut generation,
        "1.1.1",
        LodLevel::Lod1,
        Some(&old1),
    )
    .await;
    assert!(sources.iter().all(|p| fs::read(p).unwrap() == sample));
    // Legacy package's attempted downgrade cannot alter enabled upgraded runtime.
    assert!(
        k.bridge()
            .invoke(commands::EXTENSION_HOST_INSTALL, json!({"path":baseline}))
            .await
            .is_err()
    );
    assert_eq!(media.provider_signature_for_ext("obj"), Some(new_signature));
    k.shutdown().await;
}
