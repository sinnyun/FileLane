#![cfg(all(windows, feature = "plugin-extension-host", feature = "plugin-asset-vault", feature = "plugin-thumb-generator"))]

//! End-to-end exercise of the same headless kernel / BridgeRegistry used by desktop IPC.
//! SDK release packages are produced independently, and passed in through environment variables.

use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, time::Duration};
use filelane_lib::{build_headless_kernel, core::{BackendKernel, AssetMediaRegistry, AssetThumbResolverService}};
use filelane_lib::shared::{domain::{LodLevel, ThumbTaskDescriptor}, protocol::{commands, events, RequestThumbBatchRequest, ThumbBatchReadyPayload}};
use image::GenericImageView;
use serde_json::{json, Value};
use tempfile::TempDir;

const LIST: &str = "extension-host:list";
const INSTALL: &str = "extension-host:install";
const ENABLE: &str = "extension-host:set-enabled";
const UNINSTALL: &str = "extension-host:uninstall";
const PREVIEW: &str = "extension-host:render-preview";

fn package_from_env(name: &str) -> PathBuf {
    let path = PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("set {name} to an independently built SDK release ZIP")));
    assert!(path.is_file(), "missing release ZIP: {}", path.display());
    path
}

async fn invoke(kernel: &BackendKernel, cmd: &str, payload: Value) -> Value {
    kernel.bridge().invoke(cmd, payload).await.unwrap_or_else(|error| panic!("{cmd}: {error}"))
}

fn manifest(path: &Path) -> Value {
    let mut archive = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    let mut entry = archive.by_name("manifest.json").unwrap();
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn rewrite_zip(src: &Path, dest: &Path, change: impl FnOnce(&mut Value)) -> Value {
    let mut manifest = manifest(src);
    change(&mut manifest);
    let mut reader = zip::ZipArchive::new(fs::File::open(src).unwrap()).unwrap();
    let mut writer = zip::ZipWriter::new(fs::File::create(dest).unwrap());
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for i in 0..reader.len() {
        let mut file = reader.by_index(i).unwrap();
        let name = file.name().unwrap().into_owned();
        if file.is_dir() { continue; }
        writer.start_file(&name, options).unwrap();
        if name == "manifest.json" {
            writer.write_all(&serde_json::to_vec(&manifest).unwrap()).unwrap();
        } else {
            std::io::copy(&mut file, &mut writer).unwrap();
        }
    }
    writer.finish().unwrap();
    manifest
}

fn write_malformed_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let mut writer = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, bytes) in entries {
        writer.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap();
}

async fn kernel(root: &TempDir) -> std::sync::Arc<BackendKernel> {
    let _ = tracing_subscriber::fmt().with_max_level(tracing::Level::WARN).with_test_writer().try_init();
    let k = build_headless_kernel(root.path().join("cache"), root.path().join("config")).await.unwrap();
    assert!(k.registered_plugin_ids().iter().any(|id| id=="extension_host"),"extension host not compiled/registered");
    assert!(k.enabled_plugin_ids().iter().any(|id| id=="extension_host"),"extension host failed to boot; inspect trace");
    k
}

async fn install(kernel: &BackendKernel, path: &Path) -> Value {
    invoke(kernel, INSTALL, json!({"path":path})).await
}

async fn toggle(kernel: &BackendKernel, id: &str, enabled: bool) -> Value {
    invoke(kernel, ENABLE, json!({"id":id,"enabled":enabled})).await
}

fn assert_has(k: &BackendKernel, ext: &str, id: &str) {
    let media = k.ctx().try_service::<AssetMediaRegistry>().unwrap();
    let signature = media.provider_signature_for_ext(ext).unwrap_or_else(|| panic!("no provider for {ext}"));
    assert!(signature.contains(id), "expected provider {id} for {ext}, got {signature}");
}

fn signature(k: &BackendKernel, ext: &str) -> Option<String> {
    k.ctx().try_service::<AssetMediaRegistry>().unwrap().provider_signature_for_ext(ext)
}

fn ppm(path: &Path) {
    fs::write(path, [b"P6\n2 1\n255\n".as_slice(), &[240, 24, 17, 15, 190, 42]].concat()).unwrap();
}

fn assert_pixels(path: &Path) {
    let image = image::open(path).unwrap_or_else(|error| panic!("cannot decode {}: {error}", path.display())).to_rgb8();
    assert_eq!(image.dimensions(), (2, 1));
    let a = image.get_pixel(0,0).0;
    let b = image.get_pixel(1,0).0;
    assert!(a[0] > a[1] && a[0] > a[2]);
    assert!(b[1] > b[0] && b[1] > b[2]);
}

async fn assert_preview(k: &BackendKernel, source: &Path) {
    let out = invoke(k, PREVIEW, json!({"path":source,"maxSize":128})).await;
    let path = PathBuf::from(out["path"].as_str().expect("preview cache path"));
    assert_pixels(&path);
}

async fn preview_path(k: &BackendKernel, source: &Path, size: u32) -> PathBuf {
    let out = invoke(k, PREVIEW, json!({"path":source,"maxSize":size})).await;
    PathBuf::from(out["path"].as_str().expect("preview cache path"))
}

async fn assert_browser_thumb(k: &BackendKernel, source: &Path) {
    let mut rx = k.events().subscribe();
    let id = "real-sdk-thumbnail";
    let req = RequestThumbBatchRequest { generation: Some(741), items: vec![ThumbTaskDescriptor {
        id: id.into(), source_path: Some(source.to_string_lossy().into_owned()), archive_source: None,
        mtime_ms: 0, target_lod: LodLevel::Lod1,
    }], silent: false };
    invoke(k, commands::THUMB_REQUEST_BATCH, serde_json::to_value(req).unwrap()).await;
    let output = tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let Ok(event) = rx.recv().await else { continue; };
            if event.event != events::THUMB_BATCH_READY { continue; }
            let payload: ThumbBatchReadyPayload = serde_json::from_value(event.payload).unwrap();
            if let Some(item) = payload.items.iter().find(|item| item.id == id) { break item.cache_path.clone() }
        }
    }).await.expect("browser/canvas real thumbnail pipeline did not emit");
    assert_pixels(Path::new(&output));
}

/// Always run package parser failure cases without installing or executing an actual third-party worker.
#[tokio::test]
async fn rejects_invalid_package_schema_and_path_escape() {
    let root = tempfile::tempdir().unwrap();
    let k = kernel(&root).await;
    let bad_manifest = json!({"schemaVersion":999,"id":"io.filelane.invalid","name":"Invalid","version":"1.0.0","worker":{"entry":"bin/worker.exe"},"capabilities":[{"kind":"thumbnail","extensions":["ppm"]}]});
    let bad = root.path().join("bad-schema.zip");
    write_malformed_zip(&bad, &[("manifest.json", &serde_json::to_vec(&bad_manifest).unwrap()),("bin/worker.exe", b"MZ")]);
    assert!(k.bridge().invoke(INSTALL, json!({"path":bad})).await.is_err());
    let mut escaped = bad_manifest;
    escaped["schemaVersion"] = json!(1);
    escaped["worker"]["entry"] = json!("../escape.exe");
    let escape = root.path().join("escape.zip");
    write_malformed_zip(&escape, &[("manifest.json", &serde_json::to_vec(&escaped).unwrap()),("../escape.exe", b"MZ")]);
    assert!(k.bridge().invoke(INSTALL, json!({"path":escape})).await.is_err());
    escaped["worker"]["entry"] = json!("bin/worker.exe");
    let duplicate = root.path().join("duplicate.zip");
    write_malformed_zip(&duplicate,&[("manifest.json",&serde_json::to_vec(&escaped).unwrap()),("bin/worker.exe",b"MZ"),("BIN/worker.exe",b"MZ")]);
    assert!(k.bridge().invoke(INSTALL,json!({"path":duplicate})).await.is_err());
    assert!(invoke(&k, LIST, json!({})).await["extensions"].as_array().unwrap().is_empty());
    assert!(!root.path().join("escape.exe").exists());
    k.shutdown().await;
}

/// The fixture's executable is generated into an isolated temporary directory; no existing tool
/// or other process is terminated. It deliberately fails to finish a host media request.
#[tokio::test]
#[ignore = "requires a native Rust toolchain and non-elevated Windows token"]
async fn timed_out_and_disabled_workers_release_processes() {
    let root = tempfile::tempdir().unwrap();
    let worker_name = format!("fl-probe-{}.exe", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let rust = root.path().join("worker.rs");
    let exe = root.path().join(&worker_name);
    fs::write(&rust, r#"
        use std::{io::Read,time::Duration};
        fn main() {
            let mut request=String::new();std::io::stdin().read_to_string(&mut request).unwrap();
            if !request.contains("\"protocolVersion\":1") { std::process::exit(13); }
            std::thread::sleep(Duration::from_secs(120));
        }
    "#).unwrap();
    let build = std::process::Command::new("rustc").args(["--edition=2024","-o"]).arg(&exe).arg(&rust).output().unwrap();
    assert!(build.status.success(),"fixture compile: {}",String::from_utf8_lossy(&build.stderr));
    let m = json!({"schemaVersion":1,"id":"io.filelane.test.timeout","name":"Timeout probe","version":"1.0.0","worker":{"entry":format!("bin/{worker_name}")},"capabilities":[{"kind":"preview","extensions":["flhang"]}]});
    let zip = root.path().join("timeout.zip");
    write_malformed_zip(&zip,&[("manifest.json", &serde_json::to_vec(&m).unwrap()),(&format!("bin/{worker_name}"),&fs::read(&exe).unwrap())]);
    let source = root.path().join("source.flhang");
    fs::write(&source, b"isolated source").unwrap();
    let k = kernel(&root).await;
    install(&k,&zip).await;
    toggle(&k,"io.filelane.test.timeout",true).await;
    let start = std::time::Instant::now();
    let result = tokio::time::timeout(Duration::from_secs(30),k.bridge().invoke(PREVIEW,json!({"path":source,"maxSize":128}))).await.expect("host did not enforce timeout");
    assert!(result.as_ref().is_err() || result.as_ref().unwrap()["path"].is_null(),"timed-out worker returned a preview");
    assert!(start.elapsed() >= Duration::from_secs(8),"worker did not reach timeout (permissions, launch or protocol likely failed): {result:?}");

    fn running(name:&str)->bool {
        let out=std::process::Command::new("tasklist").args(["/NH","/FO","CSV","/FI",&format!("IMAGENAME eq {name}")]).output().unwrap();
        assert!(out.status.success(),"tasklist failed: {}",String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).contains(name)
    }
    assert!(!running(&worker_name),"timed-out process was leaked");
    let clone=k.clone();let request=json!({"path":source,"maxSize":128});
    let job=tokio::spawn(async move {clone.bridge().invoke(PREVIEW,request).await});
    tokio::time::timeout(Duration::from_secs(5),async {
        while !running(&worker_name) {tokio::time::sleep(Duration::from_millis(100)).await;}
    }).await.expect("second worker never started");
    assert!(k.disable_plugin("extension_host").await.unwrap());
    let result=tokio::time::timeout(Duration::from_secs(5),job).await.expect("host disable failed to cancel the active worker").unwrap();
    assert!(result.as_ref().is_err() || result.as_ref().unwrap()["path"].is_null());
    assert!(!running(&worker_name),"disabled host leaked worker process");
    assert_eq!(fs::read(&source).unwrap(),b"isolated source");
    k.shutdown().await;
}

/// The ignored test is intentionally explicit: it requires externally compiled release artifacts.
/// Use the SDK repository's packaging script first, then run this under a non-elevated desktop token.
#[tokio::test]
#[ignore = "requires two independently packaged SDK Windows executables and non-elevated token"]
async fn independent_sdk_packages_use_real_runtime_and_existing_media_services() {
    let svg_zip = package_from_env("FILELANE_EXTENSION_TEST_SVG_ZIP");
    let pnm_zip = package_from_env("FILELANE_EXTENSION_TEST_PNM_ZIP");
    let pnm_manifest = manifest(&pnm_zip);
    let pnm_id = pnm_manifest["id"].as_str().unwrap();
    let svg_id = manifest(&svg_zip)["id"].as_str().unwrap().to_owned();
    let root = tempfile::tempdir().unwrap();
    let k = kernel(&root).await;
    let source = root.path().join("中文 source.ppm");
    ppm(&source);
    let original = fs::read(&source).unwrap();
    let baseline = signature(&k, "ppm");
    install(&k, &svg_zip).await;
    toggle(&k, &svg_id, true).await;
    let svg = root.path().join("source.svg");
    fs::write(&svg, r#"<svg xmlns="http://www.w3.org/2000/svg" width="6" height="4"><rect width="6" height="4" fill="red"/></svg>"#).unwrap();
    let p = preview_path(&k,&svg,32).await;
    let pixels=image::open(p).unwrap().to_rgb8();
    assert_eq!(pixels.width(),32);
    assert!((20..=22).contains(&pixels.height()));
    assert!(pixels.get_pixel(1,1).0[0]>240);
    install(&k, &pnm_zip).await;
    toggle(&k, pnm_id, true).await;
    assert_has(&k, "ppm", pnm_id);
    let initial = signature(&k,"ppm").unwrap();
    assert_preview(&k, &source).await;
    let cached = preview_path(&k,&source,128).await;
    assert_eq!(cached,preview_path(&k,&source,128).await,"identical source/version/size should reuse preview cache");
    assert_browser_thumb(&k, &source).await;

    // The desktop thumb:// resolver is the same service used by the real WebView protocol.
    let vault_dir = root.path().join("vault");
    fs::create_dir_all(&vault_dir).unwrap();
    let opened = invoke(&k, commands::ASSET_VAULT_CREATE_OR_OPEN, json!({"directory":vault_dir,"name":"isolated demo"})).await;
    let vault_id = opened["vault"]["id"].as_str().unwrap();
    let imported = invoke(&k, commands::ASSET_VAULT_IMPORT_MANAGED, json!({"vaultId":vault_id,"link":false,"paths":[source]})).await;
    let entry_id = imported["entries"][0]["id"].as_str().unwrap();
    let resolver = k.ctx().try_service::<AssetThumbResolverService>().unwrap();
    let bytes = resolver.0.resolve_thumb_webp(vault_id, entry_id, 320).await.expect("asset vault actual thumbnail pipeline");
    assert_eq!(image::load_from_memory(&bytes).unwrap().dimensions(), (2,1));
    assert_eq!(bytes, resolver.0.resolve_thumb_webp(vault_id,entry_id,320).await.unwrap(), "cache hit changed bytes");
    let fetch = || json!({"ids":[entry_id]});
    let ready=invoke(&k,commands::ASSET_VAULT_FETCH_WINDOW,fetch()).await;
    assert_eq!(ready["entries"][0]["fileMeta"]["thumbState"],"ready");

    // Either an externally released next version or the same independently built worker with a bumped manifest.
    let checker=root.path().join("checkerboard.ppm");
    let mut contents=b"P6\n64 64\n255\n".to_vec();
    for y in 0..64 {for x in 0..64 {let v=if(x+y)%2==0{255}else{0};contents.extend([v,v,v]);}}
    fs::write(&checker,contents).unwrap();
    let previous=preview_path(&k,&checker,17).await;
    let previous_bytes=fs::read(&previous).unwrap();
    let real_update = std::env::var_os("FILELANE_EXTENSION_TEST_PNM_UPDATE_ZIP").filter(|s| !s.is_empty());
    let next = if let Some(path) = real_update.as_ref() { PathBuf::from(path.as_os_str()) } else {
        let path = root.path().join("pnm-update.zip");
        rewrite_zip(&pnm_zip,&path, |m| m["version"] = json!("9.9.9"));
        path
    };
    install(&k, &next).await;
    toggle(&k,pnm_id,true).await;
    assert_has(&k,"ppm",pnm_id);
    assert_ne!(initial, signature(&k,"ppm").unwrap(), "provider cache signature failed to follow update");
    let pending=invoke(&k,commands::ASSET_VAULT_FETCH_WINDOW,fetch()).await;
    assert_eq!(pending["entries"][0]["fileMeta"]["thumbState"],"pending");
    assert!(pending["entries"][0]["fileMeta"]["thumbKey"].is_null());
    let after=preview_path(&k,&checker,17).await;
    assert_ne!(previous,after,"preview cache key must change on extension update");
    if real_update.is_some(){assert_ne!(previous_bytes,fs::read(after).unwrap(),"independently released next version did not change output pixels/encoding");}
    assert!(k.bridge().invoke(INSTALL,json!({"path":pnm_zip})).await.is_err(),"older extension version unexpectedly overwrote approval");

    // Competing provider with identical worker but independent identity; disabling current winner cannot disable the other one.
    let alternate = root.path().join("pnm-alternate.zip");
    let alt_id = "io.filelane.extensions.pnm-alternate";
    rewrite_zip(&pnm_zip,&alternate, |m| m["id"] = json!(alt_id));
    install(&k,&alternate).await;
    toggle(&k,alt_id,true).await;
    let winner = signature(&k,"ppm").unwrap();
    let (winner_id, other_id) = if winner.contains(alt_id) {(alt_id,pnm_id)} else {(pnm_id,alt_id)};
    toggle(&k,winner_id,false).await;
    assert_has(&k,"ppm",other_id);
    assert_preview(&k,&source).await;
    toggle(&k,other_id,false).await;
    assert_eq!(signature(&k,"ppm"),baseline);
    let expected=if baseline.is_some(){"pending"}else{"none"};
    let retired=invoke(&k,commands::ASSET_VAULT_FETCH_WINDOW,fetch()).await;
    assert_eq!(retired["entries"][0]["fileMeta"]["thumbState"],expected);
    let layout=invoke(&k,commands::ASSET_VAULT_QUERY_LAYOUT,json!({"query":{"ext":"ppm"}})).await;
    let rows=layout["items"].as_array().unwrap();
    let row=rows.iter().find(|row|row["id"]==entry_id).expect("existing vault entry");
    assert_eq!(row["thumbState"],expected);
    assert!(row["thumbKey"].is_null());
    toggle(&k,pnm_id,true).await;

    let future_id="io.filelane.extensions.future-tool";
    let future_zip=root.path().join("future-tool.zip");
    rewrite_zip(&pnm_zip,&future_zip,|m|{m["id"]=json!(future_id);m["capabilities"]=json!([{"kind":"tool"}]);});
    install(&k,&future_zip).await;
    // A v1 media worker with a forged tool declaration cannot execute the v2 report ABI.
    let reserved=toggle(&k,future_id,true).await;
    assert_eq!(reserved["active"],false,"legacy ABI declarations falsely reported active");
    assert!(reserved["error"].as_str().is_some_and(|s|!s.is_empty()));
    assert!(k.bridge().invoke("extension-host:run-tool",json!({"id":future_id,"paths":[source],"requestId":"legacy-forged-tool"})).await.is_err());
    invoke(&k,UNINSTALL,json!({"id":future_id})).await;

    // Disable the internal bridge host; every independent extension fiber/provider owned by it must disappear.
    assert!(k.disable_plugin("extension_host").await.unwrap());
    assert_eq!(signature(&k,"ppm"),baseline);
    assert!(!k.bridge().registered_commands().iter().any(|cmd|cmd.starts_with("extension-host:")));
    assert!(k.enable_plugin("extension_host").await.unwrap());
    assert_has(&k,"ppm",pnm_id);
    invoke(&k,UNINSTALL,json!({"id":pnm_id})).await;
    invoke(&k,UNINSTALL,json!({"id":alt_id})).await;
    invoke(&k,UNINSTALL,json!({"id":svg_id})).await;
    assert_eq!(signature(&k,"ppm"),baseline);
    assert_eq!(fs::read(&source).unwrap(),original);
    assert!(invoke(&k,LIST,json!({})).await["extensions"].as_array().unwrap().is_empty());
    k.shutdown().await;
}

/// Independent release artifacts on disk, actual Worker, actual BridgeRegistry. No network or user data.
#[tokio::test]
#[ignore = "requires existing PNM 1.0 and next independently released ZIPs, ordinary Windows token"]
async fn real_active_worker_survives_delivery_failures_and_index_recovery() {
    let old = package_from_env("FILELANE_EXTENSION_TEST_PNM_ZIP");
    let new = package_from_env("FILELANE_EXTENSION_TEST_PNM_UPDATE_ZIP");
    let old_manifest = manifest(&old);
    let new_manifest = manifest(&new);
    let id = old_manifest["id"].as_str().unwrap();
    assert_eq!(new_manifest["id"], id);
    assert_ne!(new_manifest["version"], old_manifest["version"]);
    let root = tempfile::tempdir().unwrap();
    let index_dir = root.path().join("config/extensions-v1");
    let index_file = index_dir.join("installed.json");
    let source = root.path().join("原生缩略图.ppm");
    ppm(&source);
    let original = fs::read(&source).unwrap();
    let k = kernel(&root).await;
    let record = install(&k,&old).await;
    assert_eq!(record["enabled"],false);
    assert_eq!(record["active"],false);
    let record = toggle(&k,id,true).await;
    assert_eq!(record["active"],true);
    let preserved = fs::read(&index_file).unwrap();
    let providers = signature(&k,"ppm").expect("old live provider");
    let payload = fs::read_dir(index_dir.join("packages").join(id)).unwrap().next().unwrap().unwrap().path();
    let worker_path = payload.join(old_manifest["worker"]["entry"].as_str().unwrap());
    let worker_bytes = fs::read(&worker_path).unwrap();
    assert_preview(&k,&source).await;

    // Deliberately invalid manifest and same-version different bytes: each fail before publication.
    let bad = root.path().join("unsupported-manifest.zip");
    rewrite_zip(&new,&bad,|m| m["schemaVersion"] = json!(999));
    let collision = root.path().join("same-version.zip");
    rewrite_zip(&old,&collision, |m| m["name"]=json!("Different package, same version"));
    for p in [&bad,&collision] {
        assert!(k.bridge().invoke(INSTALL,json!({"path":p})).await.is_err());
        assert_eq!(fs::read(&index_file).unwrap(),preserved);
        assert_eq!(fs::read(&worker_path).unwrap(),worker_bytes);
        assert_eq!(signature(&k,"ppm").as_deref(),Some(providers.as_str()));
    }
    // The real valid update passes preflight/ZIP verification but cannot commit its manifest.
    let backup = index_dir.join("installed.previous.json");
    fs::remove_file(&backup).unwrap();fs::create_dir(&backup).unwrap();
    assert!(k.bridge().invoke(INSTALL,json!({"path":new})).await.is_err());
    assert_eq!(fs::read(&index_file).unwrap(),preserved);
    assert_eq!(fs::read_dir(index_dir.join("packages").join(id)).unwrap().count(),1);
    assert_eq!(signature(&k,"ppm").as_deref(),Some(providers.as_str()));
    let keep=invoke(&k,LIST,json!({})).await;
    assert_eq!(keep["extensions"][0]["active"],true);
    assert_eq!(keep["extensions"][0]["manifest"]["version"],old_manifest["version"]);
    // New source revision forces actual old native Worker, not a preview cache response.
    let second=root.path().join("failure-old-uncached.ppm");ppm(&second);assert_preview(&k,&second).await;
    fs::remove_dir(&backup).unwrap();
    println!("DELIVERY rollback older version={} actual Worker verified after manifest/digest collision/index commit failures",old_manifest["version"]);

    let installed=install(&k,&new).await;
    assert_eq!(installed["enabled"],false);assert_eq!(installed["active"],false);
    assert!(!signature(&k,"ppm").is_some_and(|s|s.contains(id)));
    let enabled=toggle(&k,id,true).await;assert_eq!(enabled["active"],true);
    let current=signature(&k,"ppm").unwrap();assert_ne!(current,providers);
    assert_preview(&k,&source).await;
    let committed=fs::read(&index_file).unwrap();
    k.shutdown().await;

    // Mixed unknown future record: healthy active package still starts; exact unknown bytes survive edits.
    let poison=r#"{ "manifest": {"id":"io.filelane.test.future","schemaVersion":9}, "unrecognized":1.23400 }"#;
    let healthy=std::str::from_utf8(&committed).unwrap();assert!(healthy.starts_with('[')&&healthy.ends_with(']'));
    fs::write(&index_file,format!("[{},{}]",&healthy[1..healthy.len()-1],poison)).unwrap();
    let k=kernel(&root).await;
    let list=invoke(&k,LIST,json!({})).await;
    assert_eq!(list["indexReadOnly"],false);
    assert_eq!(list["extensions"].as_array().unwrap().len(),1);
    assert_eq!(list["extensions"][0]["active"],true);
    assert!(list["indexNotice"].as_str().unwrap().contains("io.filelane.test.future"));
    let third=root.path().join("recovered-sibling-uncached.ppm");ppm(&third);assert_preview(&k,&third).await;
    assert!(k.bridge().invoke(UNINSTALL,json!({"id":"io.filelane.test.future"})).await.is_err());
    toggle(&k,id,false).await;
    assert!(!signature(&k,"ppm").is_some_and(|s|s.contains(id)));
    assert!(fs::read_to_string(&index_file).unwrap().contains(poison));
    assert_eq!(toggle(&k,id,true).await["active"],true);
    assert!(fs::read_to_string(&index_file).unwrap().contains(poison));
    k.shutdown().await;

    // Structural damage cannot silently become an empty install list or start unknown runtime code.
    let damaged=b"[{ broken";
    fs::write(&index_file,damaged).unwrap();
    let k=kernel(&root).await;
    let readonly=invoke(&k,LIST,json!({})).await;
    assert_eq!(readonly["indexReadOnly"],true);
    assert!(readonly["extensions"].as_array().unwrap().is_empty());
    assert!(!signature(&k,"ppm").is_some_and(|s|s.contains(id)));
    assert!(k.bridge().invoke(INSTALL,json!({"path":new})).await.is_err());
    assert!(k.bridge().invoke(UNINSTALL,json!({"id":id})).await.is_err());
    assert_eq!(fs::read(&index_file).unwrap(),damaged);
    k.shutdown().await;

    // Explicit recovery example: restore known-good v2 record; payload was never discarded.
    fs::write(&index_file,&committed).unwrap();
    let k=kernel(&root).await;
    let restored=invoke(&k,LIST,json!({})).await;
    assert_eq!(restored["indexReadOnly"],false);
    assert_eq!(restored["extensions"][0]["manifest"]["version"],new_manifest["version"]);
    assert_eq!(restored["extensions"][0]["active"],true);
    let fourth=root.path().join("manual-recovery-uncached.ppm");ppm(&fourth);assert_preview(&k,&fourth).await;
    assert!(k.disable_plugin("extension_host").await.unwrap());
    assert!(!signature(&k,"ppm").is_some_and(|s|s.contains(id)));
    assert!(k.enable_plugin("extension_host").await.unwrap());
    assert_preview(&k,&source).await;
    assert_eq!(invoke(&k,UNINSTALL,json!({"id":id})).await["removed"],true);
    assert!(invoke(&k,LIST,json!({})).await["extensions"].as_array().unwrap().is_empty());
    assert!(!signature(&k,"ppm").is_some_and(|s|s.contains(id)));
    assert_eq!(fs::read(&source).unwrap(),original);
    k.shutdown().await;
    println!("DELIVERY v{} -> v{}, active rollback; isolated future row; structural read-only; restart recovery; host stop/start and uninstall with unchanged original",old_manifest["version"],new_manifest["version"]);
}
