#![cfg(all(
    windows,
    feature = "plugin-extension-host",
    feature = "plugin-asset-vault",
    feature = "plugin-thumb-generator"
))]
//! Native Windows isolated kernel, production IPC and real worker packages (never actual user's assets).
use base64::{Engine as _, engine::general_purpose::STANDARD};
use filelane_lib::{
    build_headless_kernel,
    core::{AssetMediaRegistry, AssetThumbResolverService, BackendKernel},
    shared::{
        domain::{LodLevel, ThumbTaskDescriptor},
        protocol::{RequestThumbBatchRequest, ThumbBatchReadyPayload, commands, events},
    },
};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

const ID: &str = "io.filelane.extensions.model-preview";
async fn boot(t: &tempfile::TempDir) -> Arc<BackendKernel> {
    let k = build_headless_kernel(t.path().join("cache"), t.path().join("config"))
        .await
        .unwrap();
    assert!(k.enabled_plugin_ids().iter().any(|s| s == "extension_host"));
    k
}
async fn ipc(k: &BackendKernel, c: &str, p: Value) -> Value {
    k.bridge()
        .invoke(c, p)
        .await
        .unwrap_or_else(|e| panic!("{c}: {e}"))
}
async fn enable(k: &BackendKernel, id: &str, enabled: bool) {
    let r = ipc(
        k,
        commands::EXTENSION_HOST_SET_ENABLED,
        json!({"id":id,"enabled":enabled}),
    )
    .await;
    assert_eq!(r["active"], enabled, "{r}");
}
fn mesh_path(root: &Path, r: &Value) -> PathBuf {
    let name = r["path"].as_str().expect("opaque mesh token");
    let key = name.strip_suffix(".flmesh").unwrap();
    assert!(
        key.len() == 64
            && key
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    );
    root.join("cache/extension-model-v1").join(name)
}
fn terrain(root: &Path) -> Vec<PathBuf> {
    let pts = [[-1f32, -1., 0.], [1., -1., 0.], [0., 1., 0.], [0., 0., 1.]];
    let faces = [[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]];
    let obj = root.join("模型 α.obj");
    let mut f = String::new();
    for p in pts {
        f.push_str(&format!("v {} {} {}\n", p[0], p[1], p[2]));
    }
    for [a, b, c] in faces {
        f.push_str(&format!("f {} {} {}\n", a + 1, b + 1, c + 1));
    }
    fs::write(&obj, f).unwrap();
    let stl = root.join("模型.stl");
    let mut f = String::from("solid model\n");
    for face in faces {
        f.push_str(" facet normal 0 0 1\n outer loop\n");
        for i in face {
            let p = pts[i];
            f.push_str(&format!(" vertex {} {} {}\n", p[0], p[1], p[2]));
        }
        f.push_str(" endloop\n endfacet\n");
    }
    f.push_str("endsolid model\n");
    fs::write(&stl, f).unwrap();
    let bin = pts
        .into_iter()
        .flat_map(|p| p.into_iter().flat_map(f32::to_le_bytes))
        .chain(
            faces
                .into_iter()
                .flatten()
                .flat_map(|i| (i as u16).to_le_bytes()),
        )
        .collect::<Vec<_>>();
    let mut doc = json!({"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],"buffers":[{"byteLength":72}], "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":48,"target":34962},{"buffer":0,"byteOffset":48,"byteLength":24,"target":34963}],"accessors":[{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3","min":[-1,-1,0],"max":[1,1,1]},{"bufferView":1,"componentType":5123,"count":12,"type":"SCALAR"}]});
    let gltf = root.join("模型.gltf");
    doc["buffers"][0]["uri"] = json!(format!(
        "data:application/octet-stream;base64,{}",
        STANDARD.encode(&bin)
    ));
    fs::write(&gltf, serde_json::to_vec(&doc).unwrap()).unwrap();
    doc["buffers"][0].as_object_mut().unwrap().remove("uri");
    let mut j = serde_json::to_vec(&doc).unwrap();
    while j.len() % 4 != 0 {
        j.push(b' ');
    }
    let mut b = vec![];
    b.extend(b"glTF");
    b.extend(2u32.to_le_bytes());
    b.extend(((12 + 8 + j.len() + 8 + bin.len()) as u32).to_le_bytes());
    b.extend((j.len() as u32).to_le_bytes());
    b.extend(b"JSON");
    b.extend(j);
    b.extend((bin.len() as u32).to_le_bytes());
    b.extend(b"BIN\0");
    b.extend(bin);
    let glb = root.join("模型.glb");
    fs::write(&glb, b).unwrap();
    vec![obj, stl, gltf, glb]
}
#[tokio::test]
#[ignore = "requires independently packaged model-preview ZIP, ordinary Windows token"]
async fn native_model_thumbs_mesh_inspection_privacy_and_revision() {
    let t = tempfile::tempdir().unwrap();
    let mut files = terrain(t.path());
    // Optional independent SDK-generated extra Assimp format fixtures. Copied into the private test root.
    if let Some(path) = std::env::var_os("FILELANE_MODEL_EXTRA_FIXTURES") {
        for ext in ["fbx", "3ds", "dae", "ply"] {
            let source = PathBuf::from(&path).join(format!("tetra.{ext}"));
            let target = t.path().join(format!("独立样本.{ext}"));
            fs::copy(source, &target).unwrap();
            files.push(target);
        }
    }
    let originals = files
        .iter()
        .map(fs::read)
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    let k = boot(&t).await;
    let zip = std::env::var("FILELANE_MODEL_TEST_ZIP").expect("set FILELANE_MODEL_TEST_ZIP");
    let installed = ipc(&k, commands::EXTENSION_HOST_INSTALL, json!({"path":zip})).await;
    let protocol = installed["manifest"]["worker"]["protocolVersion"]
        .as_u64()
        .unwrap();
    assert!(matches!(protocol, 3 | 4));
    assert_eq!(installed["enabled"], false);
    let ask = |file: &Path| json!({"path":file});
    assert!(ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(&files[0])).await["path"].is_null());
    enable(&k, ID, true).await;
    let registry = k.ctx().try_service::<AssetMediaRegistry>().unwrap();
    for source in &files {
        let ext = source.extension().unwrap().to_str().unwrap();
        assert!(
            registry
                .provider_signature_for_ext(ext)
                .unwrap()
                .contains(ID)
        );
        let p = ipc(
            &k,
            commands::EXTENSION_HOST_RENDER_PREVIEW,
            json!({"path":source,"maxSize":192}),
        )
        .await;
        let image = image::open(p["path"].as_str().unwrap()).unwrap();
        assert!(
            image.width() <= 192
                && image.height() <= 192
                && image.width() > 0
                && image.height() > 0
        );
        let colors = image
            .to_rgba8()
            .pixels()
            .map(|p| p.0)
            .collect::<std::collections::HashSet<_>>();
        assert!(colors.len() >= 2, "thumbnail is blank: {ext}");
        assert!(
            image.to_rgba8().pixels().filter(|p| p.0[3] > 0).count() > 32,
            "model preview has no opaque silhouette: {ext}"
        );
        let start = std::time::Instant::now();
        let r = ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(source)).await;
        let path = mesh_path(t.path(), &r);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(
            &bytes[..8],
            if protocol == 4 {
                b"FLMESH02"
            } else {
                b"FLMESH01"
            }
        );
        assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 4);
        if protocol == 3 {
            assert_eq!(bytes.len(), 12 + 4 * 84);
        } else {
            assert!(bytes.len() >= 24 + 24 + 4 * 108);
        }
        let ms = start.elapsed().as_millis();
        let cached = fs::metadata(&path).unwrap().modified().unwrap();
        let start = std::time::Instant::now();
        assert_eq!(
            ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(source)).await,
            r
        );
        assert_eq!(
            fs::metadata(&path).unwrap().modified().unwrap(),
            cached,
            "cache was rewritten"
        );
        println!(
            "{ext}: mesh cold={ms}ms hot={}ms",
            start.elapsed().as_millis()
        );
        let report = ipc(&k, commands::EXTENSION_HOST_INSPECT, ask(source)).await;
        let group = report["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["extensionId"] == ID)
            .unwrap();
        assert!(
            group["error"].is_null()
                && group["report"]["fields"]
                    .as_array()
                    .is_some_and(|f| !f.is_empty()),
            "{group}"
        );
    }
    let source = &files[0];
    let mut rx = k.events().subscribe();
    let req = RequestThumbBatchRequest {
        generation: Some(883),
        items: vec![ThumbTaskDescriptor {
            id: "model-real".into(),
            source_path: Some(source.to_string_lossy().into_owned()),
            archive_source: None,
            mtime_ms: 0,
            target_lod: LodLevel::Lod1,
        }],
        silent: false,
    };
    ipc(
        &k,
        commands::THUMB_REQUEST_BATCH,
        serde_json::to_value(req).unwrap(),
    )
    .await;
    let thumb = tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            let Ok(event) = rx.recv().await else {
                continue;
            };
            if event.event == events::THUMB_BATCH_READY {
                let batch: ThumbBatchReadyPayload = serde_json::from_value(event.payload).unwrap();
                if let Some(entry) = batch.items.iter().find(|e| e.id == "model-real") {
                    break entry.cache_path.clone();
                }
            }
        }
    })
    .await
    .unwrap();
    assert!(image::open(&thumb).unwrap().width() > 0);
    let vault = t.path().join("vault");
    fs::create_dir_all(&vault).unwrap();
    let r = ipc(
        &k,
        commands::ASSET_VAULT_CREATE_OR_OPEN,
        json!({"directory":vault,"name":"isolated 3D demo"}),
    )
    .await;
    let vault_id = r["vault"]["id"].as_str().unwrap();
    let r = ipc(
        &k,
        commands::ASSET_VAULT_IMPORT_MANAGED,
        json!({"vaultId":vault_id,"link":false,"paths":[source]}),
    )
    .await;
    let id = r["entries"][0]["id"].as_str().unwrap();
    let resolver = k.ctx().try_service::<AssetThumbResolverService>().unwrap();
    let thumb = resolver
        .0
        .resolve_thumb_webp(vault_id, id, 320)
        .await
        .unwrap();
    assert!(image::load_from_memory(&thumb).unwrap().width() > 0);
    let r = ipc(&k, commands::ASSET_VAULT_FETCH_WINDOW, json!({"ids":[id]})).await;
    assert_eq!(r["entries"][0]["fileMeta"]["thumbState"], "ready");
    let old = ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(source)).await;
    let cache = mesh_path(t.path(), &old);
    fs::write(&cache, b"malformed local cache").unwrap();
    let restored = ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(source)).await;
    assert_eq!(restored, old);
    assert_eq!(
        &fs::read(&cache).unwrap()[..8],
        if protocol == 4 {
            b"FLMESH02"
        } else {
            b"FLMESH01"
        }
    );
    assert_eq!(
        files
            .iter()
            .map(fs::read)
            .collect::<Result<Vec<_>, _>>()
            .unwrap(),
        originals
    );
    let mut revised = originals[0].clone();
    revised.extend(b"\n# test revision\n");
    fs::write(source, revised).unwrap();
    assert_ne!(
        ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(source)).await,
        old
    );
    let bad = t.path().join("bad.gltf");
    fs::write(
        &bad,
        br#"{"asset":{"version":"2.0"},"buffers":[{"uri":"../../outside.bin","byteLength":100}]}"#,
    )
    .unwrap();
    assert!(
        k.bridge()
            .invoke(commands::EXTENSION_HOST_LOAD_MODEL, ask(&bad))
            .await
            .is_err()
    );
    enable(&k, ID, false).await;
    assert!(ipc(&k, commands::EXTENSION_HOST_LOAD_MODEL, ask(source)).await["path"].is_null());
    ipc(&k, commands::EXTENSION_HOST_UNINSTALL, json!({"id":ID})).await;
    k.shutdown().await;
}
fn textured_model(root: &Path) -> PathBuf {
    let p = root.join("embedded texture.gltf");
    let vertices = [[-1f32, -1., 0.], [1., -1., 0.], [1., 1., 0.], [-1., 1., 0.]];
    let uvs = [[0f32, 0.], [1., 0.], [1., 1.], [0., 1.]];
    let mut bin = vec![];
    for point in vertices {
        for f in point {
            bin.extend(f.to_le_bytes());
        }
    }
    for _ in vertices {
        for f in [0f32, 0., 1.] {
            bin.extend(f.to_le_bytes());
        }
    }
    for uv in uvs {
        for f in uv {
            bin.extend(f.to_le_bytes());
        }
    }
    for i in [0u16, 1, 2, 0, 2, 3] {
        bin.extend(i.to_le_bytes());
    }
    let mut texture = image::RgbaImage::new(8, 8);
    for y in 0..8 {
        for x in 0..8 {
            let color = match (x < 4, y < 4) {
                (true, true) => [250, 0, 0, 255],
                (false, true) => [0, 244, 0, 255],
                (true, false) => [0, 0, 240, 255],
                (false, false) => [245, 245, 0, 255],
            };
            texture.put_pixel(x, y, image::Rgba(color));
        }
    }
    let mut png = std::io::Cursor::new(vec![]);
    image::DynamicImage::ImageRgba8(texture)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let doc = json!({"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
      "meshes":[{"primitives":[{"attributes":{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2},"indices":3,"material":0}]}],
      "buffers":[{"byteLength":140,"uri":format!("data:application/octet-stream;base64,{}",STANDARD.encode(bin))}],
      "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":48,"target":34962},{"buffer":0,"byteOffset":48,"byteLength":48,"target":34962},{"buffer":0,"byteOffset":96,"byteLength":32,"target":34962},{"buffer":0,"byteOffset":128,"byteLength":12,"target":34963}],
      "accessors":[{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3","min":[-1,-1,0],"max":[1,1,0]},
        {"bufferView":1,"componentType":5126,"count":4,"type":"VEC3"},
        {"bufferView":2,"componentType":5126,"count":4,"type":"VEC2"},
        {"bufferView":3,"componentType":5123,"count":6,"type":"SCALAR"}],
      "images":[{"uri":format!("data:image/png;base64,{}",STANDARD.encode(png.into_inner()))}],
      "textures":[{"source":0}],
      "materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0},"baseColorFactor":[1,1,1,1],"metallicFactor":0.25,"roughnessFactor":0.7}}]});
    fs::write(&p, serde_json::to_vec(&doc).unwrap()).unwrap();
    p
}
#[tokio::test]
#[ignore = "requires independently packaged V4 model-preview ZIP and ordinary token"]
async fn v4_embedded_texture_runs_and_png_are_authentic() {
    let t = tempfile::tempdir().unwrap();
    let source = textured_model(t.path());
    let original = fs::read(&source).unwrap();
    let k = boot(&t).await;
    let zip = std::env::var("FILELANE_MODEL_TEST_ZIP").expect("set FILELANE_MODEL_TEST_ZIP");
    let installed = ipc(&k, commands::EXTENSION_HOST_INSTALL, json!({"path":zip})).await;
    assert_eq!(installed["manifest"]["worker"]["protocolVersion"], 4);
    enable(&k, ID, true).await;
    let mesh = ipc(
        &k,
        commands::EXTENSION_HOST_LOAD_MODEL,
        json!({"path":source}),
    )
    .await;
    let f = fs::read(mesh_path(t.path(), &mesh)).unwrap();
    assert_eq!(&f[..8], b"FLMESH02");
    let number = |n: usize| u32::from_le_bytes(f[n..n + 4].try_into().unwrap()) as usize;
    let count = number(8);
    let materials = number(12);
    let texture_count = number(16);
    assert_eq!(count, 2);
    assert!(materials >= 1 && texture_count >= 1);
    let mut active = false;
    for i in 0..materials {
        let start = 24 + i * 24;
        if number(start + 8) < texture_count {
            let metallic = f32::from_le_bytes(f[start + 12..start + 16].try_into().unwrap());
            let roughness = f32::from_le_bytes(f[start + 16..start + 20].try_into().unwrap());
            assert!(
                (metallic - 0.25).abs() < 0.01,
                "missing embedded material metallic: {metallic}"
            );
            assert!(
                (roughness - 0.7).abs() < 0.01,
                "missing embedded material roughness: {roughness}"
            );
            active = true;
        }
    }
    assert!(active, "no material references texture");
    let mut off = 24 + materials * 24 + count * 108;
    let mut distinct = std::collections::HashSet::new();
    for _ in 0..texture_count {
        let size = number(off) * number(off + 4) * 4;
        off += 8;
        assert!(size >= 4 && off + size <= f.len());
        for pixel in f[off..off + size].chunks_exact(4) {
            if pixel[0] > 200 && pixel[1] < 30 && pixel[2] < 30 {
                distinct.insert("red");
            }
            if pixel[1] > 200 && pixel[0] < 30 && pixel[2] < 30 {
                distinct.insert("green");
            }
            if pixel[2] > 200 && pixel[0] < 30 && pixel[1] < 30 {
                distinct.insert("blue");
            }
            if pixel[0] > 200 && pixel[1] > 200 && pixel[2] < 30 {
                distinct.insert("yellow");
            }
        }
        off += size;
    }
    assert_eq!(off, f.len());
    assert_eq!(distinct.len(), 4, "texture color coverage: {distinct:?}");
    let preview = ipc(
        &k,
        commands::EXTENSION_HOST_RENDER_PREVIEW,
        json!({"path":source,"maxSize":512}),
    )
    .await;
    let image = image::open(preview["path"].as_str().unwrap())
        .unwrap()
        .to_rgba8();
    let mut shades = std::collections::HashSet::new();
    for p in image.pixels().filter(|p| p.0[3] > 200) {
        let [r, g, b, _] = p.0.map(|c| c as i32);
        if r > g + 20 && r > b + 20 {
            shades.insert("red");
        }
        if g > r + 20 && g > b + 20 {
            shades.insert("green");
        }
        if b > r + 20 && b > g + 20 {
            shades.insert("blue");
        }
        if r > b + 20 && g > b + 20 && (r - g).abs() < 30 {
            shades.insert("yellow");
        }
    }
    assert!(
        shades.len() >= 3,
        "render PNG material colors missing: {shades:?}"
    );
    assert_eq!(fs::read(&source).unwrap(), original);
    // A valid existing external buffer must not be loaded even if model JSON gives an absolute path.
    let mut external: Value = serde_json::from_slice(&original).unwrap();
    let embedded = external["buffers"][0]["uri"]
        .as_str()
        .unwrap()
        .split_once(',')
        .unwrap()
        .1;
    let outside = t.path().join("outside-sentinel.bin");
    let sentinel = STANDARD.decode(embedded).unwrap();
    fs::write(&outside, &sentinel).unwrap();
    external["buffers"][0]["uri"] = json!(outside.to_string_lossy().replace('\\', "/"));
    let malicious = t.path().join("external-buffer.gltf");
    fs::write(&malicious, serde_json::to_vec(&external).unwrap()).unwrap();
    assert!(
        k.bridge()
            .invoke(
                commands::EXTENSION_HOST_LOAD_MODEL,
                json!({"path":malicious})
            )
            .await
            .is_err(),
        "Assimp unexpectedly opened an out-of-scope buffer with valid geometry"
    );
    assert_eq!(fs::read(&outside).unwrap(), sentinel);
    // No automatic MTL sidecars: existing and absent referenced file must behave identically.
    let mtl = t.path().join("outside.mtl");
    fs::write(&mtl, b"newmtl external\nKd 1 0 0\n").unwrap();
    let geometry = "v -1 -1 0\nv 1 -1 0\nv 0 1 0\nusemtl external\nf 1 2 3\n";
    let with = t.path().join("with-reference.obj");
    let without = t.path().join("absent-reference.obj");
    fs::write(
        &with,
        format!(
            "mtllib {}\n{geometry}",
            mtl.to_string_lossy().replace('\\', "/")
        ),
    )
    .unwrap();
    fs::write(
        &without,
        format!(
            "mtllib {}\n{geometry}",
            t.path()
                .join("nonexistent.mtl")
                .to_string_lossy()
                .replace('\\', "/")
        ),
    )
    .unwrap();
    let mut outputs = vec![];
    for reference in [&with, &without] {
        let result = k
            .bridge()
            .invoke(
                commands::EXTENSION_HOST_LOAD_MODEL,
                json!({"path":reference}),
            )
            .await;
        outputs.push(
            result
                .ok()
                .map(|r| fs::read(mesh_path(t.path(), &r)).unwrap()),
        );
    }
    assert_eq!(
        outputs[0], outputs[1],
        "outside .mtl changed the imported model"
    );
    assert_eq!(fs::read(&mtl).unwrap(), b"newmtl external\nKd 1 0 0\n");
    println!(
        "V4 texture={texture_count}, material={materials}, PNG {}x{}, shades={shades:?}",
        image.width(),
        image.height()
    );
    k.shutdown().await;
}
fn fake_package(root: &Path, id: &str) -> (PathBuf, String) {
    let source = root.join("probe.rs");
    let name = format!(
        "fl-model-probe-{}.exe",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    );
    let exe = root.join(&name);
    fs::write(
        &source,
        r#"
        use std::{io::Read,time::Duration};
        fn main(){
            let mut req=String::new();std::io::stdin().read_to_string(&mut req).unwrap();
            if !req.contains("\"protocolVersion\":3"){std::process::exit(6);}
            let input=std::fs::read("input.fake3d").unwrap();
            if input==b"sleep"{std::thread::sleep(Duration::from_secs(120));}
            std::fs::write("output.flmesh",b"FLMESH01\x01\x00\x00\x00bad triangle").unwrap();
            println!("{{\"ok\":true}}");
        }
    "#,
    )
    .unwrap();
    let c = std::process::Command::new("rustc")
        .args(["--edition=2024", "-o"])
        .arg(&exe)
        .arg(&source)
        .output()
        .unwrap();
    assert!(c.status.success(), "{}", String::from_utf8_lossy(&c.stderr));
    let z = root.join("probe.zip");
    let mut zip = zip::ZipWriter::new(fs::File::create(&z).unwrap());
    let opts = zip::write::SimpleFileOptions::default();
    zip.start_file("manifest.json", opts).unwrap();
    zip.write_all(&serde_json::to_vec(&json!({"schemaVersion":1,"id":id,"name":"Isolated malformed worker probe","version":"1.0.0","worker":{"entry":name,"protocolVersion":3},"capabilities":[{"kind":"preview","previewMode":"mesh","extensions":["fake3d"]}]})).unwrap()).unwrap();
    zip.start_file(&name, opts).unwrap();
    zip.write_all(&fs::read(exe).unwrap()).unwrap();
    zip.finish().unwrap();
    (z, name)
}
fn running(name: &str) -> bool {
    let out = std::process::Command::new("tasklist")
        .args(["/NH", "/FO", "CSV", "/FI", &format!("IMAGENAME eq {name}")])
        .output()
        .unwrap();
    assert!(out.status.success(), "tasklist failed");
    String::from_utf8_lossy(&out.stdout).contains(name)
}
#[tokio::test]
#[ignore = "requires native rustc and ordinary Windows token"]
async fn malformed_mesh_timeout_cancel_never_publish_partial() {
    let t = tempfile::tempdir().unwrap();
    let k = boot(&t).await;
    let id = "io.filelane.test.fake-model";
    let (z, name) = fake_package(t.path(), id);
    ipc(&k, commands::EXTENSION_HOST_INSTALL, json!({"path":z})).await;
    enable(&k, id, true).await;
    let p = t.path().join("a.fake3d");
    fs::write(&p, b"bad").unwrap();
    assert!(
        k.bridge()
            .invoke(commands::EXTENSION_HOST_LOAD_MODEL, json!({"path":p}))
            .await
            .is_err()
    );
    assert_eq!(
        fs::read_dir(t.path().join("cache/extension-model-v1"))
            .unwrap()
            .count(),
        0
    );
    fs::write(&p, b"sleep").unwrap();
    let start = std::time::Instant::now();
    let r = k
        .bridge()
        .invoke(commands::EXTENSION_HOST_LOAD_MODEL, json!({"path":p}))
        .await;
    assert!(r.is_err());
    assert!(start.elapsed() < Duration::from_secs(20));
    assert!(!running(&name), "worker leaked after timeout");
    let other = k.clone();
    let source = p.clone();
    let job = tokio::spawn(async move {
        other
            .bridge()
            .invoke(
                commands::EXTENSION_HOST_LOAD_MODEL,
                json!({"path":source,"requestId":"model-cancel"}),
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while !running(&name) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("worker never started");
    assert_eq!(
        ipc(
            &k,
            commands::EXTENSION_HOST_CANCEL_TASK,
            json!({"requestId":"model-cancel"})
        )
        .await["cancelled"],
        true
    );
    assert!(
        tokio::time::timeout(Duration::from_secs(3), job)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    assert_eq!(
        fs::read_dir(t.path().join("cache/extension-model-v1"))
            .unwrap()
            .count(),
        0
    );
    assert_eq!(fs::read(&p).unwrap(), b"sleep");
    assert!(!running(&name), "worker leaked after cancellation");
    enable(&k, id, false).await;
    k.shutdown().await;
}
