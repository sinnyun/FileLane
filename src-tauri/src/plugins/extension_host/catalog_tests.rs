use super::*;
use serde_json::{Value, json};
use std::net::TcpListener;
fn row(v: &str) -> Entry {
    let id = "io.filelane.test";
    let asset = format!("{id}-{v}-windows-x86_64.zip");
    let tag = format!("test-renderer-v{v}");
    serde_json::from_value(json!({"id":id,"name":"测试项目","version":v,"platform":"windows-x86_64","sha256":"a".repeat(64),
        "sizeBytes":5,"tag":tag,"asset":asset,"url":format!("{REPO}/releases/download/{tag}/{asset}")})).unwrap()
}
fn index(v: &str) -> Index {
    Index {
        schema_version: 1,
        extensions: vec![row(v)],
    }
}
#[test]
fn rejects_untrusted_source_and_invalid_coordinates() {
    let good = serde_json::to_value(index("1.2.0")).unwrap();
    check_index(&serde_json::from_value(good.clone()).unwrap()).unwrap();
    for (field, bad) in [
        ("id", json!("../other")),
        ("version", json!("01.0.0")),
        ("platform", json!("linux")),
        ("sha256", json!("ab")),
        ("sizeBytes", json!(package::MAX_PACKAGE + 1)),
        (
            "url",
            json!("https://github.com/other/x/releases/download/test-v1.2.0/asset.zip"),
        ),
        ("tag", json!("../test-v1.2.0")),
        ("asset", json!("other.zip")),
        ("name", json!("a\nb")),
    ] {
        let mut j = good.clone();
        j["extensions"][0][field] = bad;
        assert!(
            check_index(&serde_json::from_value(j).unwrap()).is_err(),
            "{field}"
        );
    }
    let mut i = index("1.0.0");
    i.extensions.push(i.extensions[0].clone());
    assert!(check_index(&i).is_err());
    for url in [
        "http://release-assets.githubusercontent.com/a",
        "https://evil.githubusercontent.com/a",
        "https://release-assets.githubusercontent.com.evil.invalid/a",
        "https://u:p@objects.githubusercontent.com/a",
        "https://objects.githubusercontent.com:8081/a",
        "https://github.com/other/repository",
    ] {
        assert!(!cdn(&Url::parse(url).unwrap()), "{url}");
    }
    assert!(cdn(&Url::parse(
        "https://release-assets.githubusercontent.com/a?token=temporary"
    )
    .unwrap()));
}
#[tokio::test]
async fn catalog_cache_refresh_restart_and_offline_retention() {
    let t = tempfile::tempdir().unwrap();
    let s = Store::new();
    assert!(
        s.resolve(t.path(), false, || async { Err("offline".into()) })
            .await
            .is_err()
    );
    let one = s
        .resolve(t.path(), false, || async { Ok(index("1.0.0")) })
        .await
        .unwrap();
    assert!(!one.stale);
    let second = s
        .resolve(t.path(), false, || async {
            panic!("TTL should avoid network")
        })
        .await
        .unwrap();
    assert_eq!(second.checked_at, one.checked_at);
    let mut updated = index("1.1.0");
    let mut new = row("1.0.0");
    new.id = "io.filelane.new".into();
    new.asset = new.asset.replace("io.filelane.test", "io.filelane.new");
    new.url = new.url.replace("io.filelane.test", "io.filelane.new");
    updated.extensions.push(new);
    let two = s
        .resolve(t.path(), true, || async { Ok(updated) })
        .await
        .unwrap();
    assert_eq!(two.extensions.len(), 2);
    assert!(!two.stale);
    let offline = Store::new()
        .resolve(t.path(), true, || async { Err("模拟断网".into()) })
        .await
        .unwrap();
    assert!(offline.stale);
    assert_eq!(offline.extensions.len(), 2);
    let rollback = s
        .resolve(t.path(), true, || async { Ok(index("1.0.0")) })
        .await
        .unwrap();
    assert!(rollback.stale);
    assert_eq!(rollback.extensions[0].version, "1.1.0");
    let mut conflict = index("1.1.0");
    conflict.extensions[0].sha256 = "b".repeat(64);
    assert!(
        s.resolve(t.path(), true, || async { Ok(conflict) })
            .await
            .unwrap()
            .stale
    );
    assert_eq!(Cached::load(t.path()).unwrap().index.extensions.len(), 2);
}
// Only the test transport accepts local HTTP; shipping client requires pinned HTTPS.
async fn reply(body: &[u8], declared: usize, status: &str) -> Response {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = server.local_addr().unwrap().port();
    let response = [
        format!("HTTP/1.1 {status}\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n")
            .as_bytes(),
        body,
    ]
    .concat();
    std::thread::spawn(move || {
        let (mut sock, _) = server.accept().unwrap();
        let _ = sock.read(&mut [0; 1024]);
        let _ = sock.write_all(&response);
    });
    Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("http://127.0.0.1:{port}"))
        .send()
        .await
        .unwrap()
}
#[tokio::test]
async fn real_http_response_size_digest_status_and_cleanup() {
    let t = tempfile::tempdir().unwrap();
    let bytes = b"hello";
    let mut e = row("1.0.0");
    e.sha256 = format!("{:x}", Sha256::digest(bytes));
    let mut f = verified_file(t.path(), &e, reply(bytes, bytes.len(), "200 OK").await)
        .await
        .unwrap();
    let mut read = vec![];
    f.read_to_end(&mut read).unwrap();
    assert_eq!(&read, bytes);
    drop(f);
    for (b, n, status) in [
        (&b"world"[..], 5, "200 OK"),
        (&bytes[..], 6, "200 OK"),
        (&bytes[..], 4, "200 OK"),
        (&bytes[..], 5, "404 Not Found"),
        (&bytes[..], 5, "206 Partial Content"),
    ] {
        assert!(
            verified_file(t.path(), &e, reply(b, n, status).await)
                .await
                .is_err()
        );
    }
    let sz = fs::read_dir(t.path()).unwrap().count();
    assert_eq!(sz, 0, "temporary download survived");
    let doc = serde_json::to_vec(&index("1.0.0")).unwrap();
    assert_eq!(
        1,
        fetch_index(reply(&doc, doc.len(), "200 OK").await)
            .await
            .unwrap()
            .extensions
            .len()
    );
    assert!(fetch_index(reply(b"{", 1, "200 OK").await).await.is_err());
}
#[test]
fn manifest_binding_rejects_wrong_id_or_version_before_install() {
    let t = tempfile::tempdir().unwrap();
    let mut archive = std::io::Cursor::new(vec![]);
    let mut writer = zip::ZipWriter::new(&mut archive);
    let m: Value = json!({"schemaVersion":1,"id":"io.filelane.a","name":"测试","version":"1.0.0","worker":{"entry":"worker.exe"},"capabilities":[{"kind":"thumbnail","extensions":["x"]}]});
    writer
        .start_file("manifest.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    writer.write_all(&serde_json::to_vec(&m).unwrap()).unwrap();
    writer.finish().unwrap();
    for expected in [("io.filelane.b", "1.0.0"), ("io.filelane.a", "1.1.0")] {
        let mut f = tempfile::tempfile().unwrap();
        f.write_all(archive.get_ref()).unwrap();
        let failure = package::import_file(t.path(), f, Some(expected)).unwrap_err();
        assert!(failure.contains("身份或版本"), "{failure}");
    }
    assert_eq!(fs::read_dir(t.path()).unwrap().count(), 0);
}

/// Real released ZIPs through the same response verifier used by the production HTTPS transport.
/// Local loopback is test-only; no attempt to contact, alter or publish any GitHub resources.
#[cfg(windows)]
#[tokio::test]
#[ignore = "requires old and next PNM SDK artifacts, ordinary Windows token"]
async fn real_zip_bad_sha_and_identity_preserve_active_extension() {
    let old = std::path::PathBuf::from(std::env::var_os("FILELANE_EXTENSION_TEST_PNM_ZIP").unwrap());
    let new = std::path::PathBuf::from(std::env::var_os("FILELANE_EXTENSION_TEST_PNM_UPDATE_ZIP").unwrap());
    let bytes = fs::read(&new).unwrap();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
    let manifest: package::Manifest = serde_json::from_reader(archive.by_name("manifest.json").unwrap()).unwrap();
    let id = manifest.id.as_str();
    let ext_root = tempfile::tempdir().unwrap();
    let k = crate::build_headless_kernel(ext_root.path().join("cache"),ext_root.path().join("config")).await.unwrap();
    let bridge = k.bridge();
    bridge.invoke("extension-host:install",json!({"path":old})).await.unwrap();
    let active=bridge.invoke("extension-host:set-enabled",json!({"id":id,"enabled":true})).await.unwrap();assert_eq!(active["active"],true);
    let root = ext_root.path().join("config/extensions-v1");
    let before = fs::read(root.join("installed.json")).unwrap();
    let mut expected=row(&manifest.version);
    expected.size_bytes=bytes.len() as u64;
    expected.sha256 = format!("{:x}",Sha256::digest(&bytes));
    // Exact HTTP status/body length, corrupted byte: digest check alone must reject it.
    let mut tampered=bytes.clone();tampered[0]^=1;
    let error=verified_file(&root,&expected,reply(&tampered,tampered.len(),"200 OK").await).await.unwrap_err();
    assert!(error.contains("SHA-256"),"{error}");
    // A genuinely verified download that binds to the wrong manifest cannot reach publication.
    let approved=verified_file(&root,&expected,reply(&bytes,bytes.len(),"200 OK").await).await.unwrap();
    let error=package::import_file(&root,approved,Some((id,"99.0.0"))).unwrap_err();
    assert!(error.contains("身份或版本"),"{error}");
    assert_eq!(fs::read(root.join("installed.json")).unwrap(),before);
    assert_eq!(fs::read_dir(root.join("packages").join(id)).unwrap().count(),1);
    let list=bridge.invoke("extension-host:list",json!({})).await.unwrap();
    assert_eq!(list["extensions"][0]["active"],true);
    let source=ext_root.path().join("uncached.ppm");
    fs::write(&source,[b"P6\n1 1\n255\n".as_slice(),&[240,30,15]].concat()).unwrap();
    let result=bridge.invoke("extension-host:render-preview",json!({"path":source,"maxSize":32})).await.unwrap();
    let rendered=image::open(result["path"].as_str().unwrap()).unwrap().to_rgb8();
    assert_eq!(rendered.get_pixel(0,0).0,[240,30,15]);
    k.shutdown().await;
    println!("DELIVERY real ZIP {} bytes SHA-256 incorrect rejection; correct bytes incorrect manifest binding rejection; old Worker still rendered uncached source",bytes.len());
}
