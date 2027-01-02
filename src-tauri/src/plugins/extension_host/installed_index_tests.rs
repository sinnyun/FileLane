//! Isolated install-index reliability tests. No installed SDK, network, real configuration or worker process.
use super::*;
use crate::{build_headless_kernel, core::BackendKernel};
use serde_json::{Value, json};
use std::fs;
use tempfile::tempdir;

fn row(id: &str) -> Installed {
    serde_json::from_value(json!({
        "manifest": {"id":id,"schemaVersion":1,"name":id,"version":"1.0.0",
        "worker":{"entry":"worker.exe"},"capabilities":[{"kind":"preview","extensions":["png"]}]},
        "digest":"a".repeat(64),"enabled":false
    }))
    .unwrap()
}
fn json_row(id: &str) -> String {
    serde_json::to_string(&row(id)).unwrap()
}
fn config(t: &Path) -> std::path::PathBuf {
    let p = t.join("config/extensions-v1");
    fs::create_dir_all(&p).unwrap();
    p
}
async fn invoke(k: &BackendKernel, cmd: &str, v: Value) -> Result<Value, String> {
    k.bridge().invoke(cmd, v).await.map_err(|e| e.to_string())
}
#[test]
fn isolated_slots_survive_healthy_mutation_reopen_and_id_collisions() {
    let t = tempdir().unwrap();
    let p = t.path();
    let unknown = r#"{ "manifest" : {"id":"example.future","schemaVersion":2}, "counter":1234567890123456789012345 }"#;
    let dup = json_row("example.dup");
    let case = r#"{"manifest":{"id":"Example.Dup"},"future":true}"#;
    fs::write(
        p.join(NAME),
        format!(
            "[{}, {unknown}, {dup}, {case}, {}]",
            json_row("example.left"),
            json_row("example.right")
        ),
    )
    .unwrap();
    let (mut index, mut rows) = Index::open(p);
    assert_eq!(
        rows.iter()
            .map(|r| r.manifest.id.as_str())
            .collect::<Vec<_>>(),
        ["example.left", "example.right"]
    );
    assert!(index.notice().unwrap().contains("3 条"));
    assert!(!index.read_only());
    assert!(index.allow(Some("example.dup")).is_err());
    assert!(index.allow(Some("example.future")).is_err());
    rows[0].enabled = true;
    rows.push(row("example.new"));
    let lease = index.write_lease(p).unwrap();
    index.save(p, &rows, &lease).unwrap();
    let bad_rows = vec![row("example.future")];
    assert!(index.save(p, &bad_rows, &lease).is_err());
    let b = fs::read_to_string(p.join(NAME)).unwrap();
    let raw: Vec<Box<RawValue>> = serde_json::from_str(&b).unwrap();
    assert_eq!(raw[1].get(), unknown);
    assert_eq!(raw[2].get(), dup);
    assert_eq!(raw[3].get(), case);
    assert!(raw[0].get().contains("example.left"));
    assert!(raw[4].get().contains("example.right"));
    assert!(raw[5].get().contains("example.new"));
    assert!(
        !p.join("installed.previous.json").exists(),
        "partial data cannot replace a known-good backup"
    );
    let (reopened, rows) = Index::open(p);
    assert_eq!(rows.len(), 3);
    assert!(rows[0].enabled);
    assert!(reopened.allow(Some("example.future")).is_err());
}
#[test]
fn unknown_shape_truncation_and_io_failures_never_become_empty_writable_lists() {
    for bytes in [
        b"{".as_slice(),
        b"{}",
        b"null",
        b"",
        b"[] extra",
        &vec![b' '; LIMIT + 1],
    ] {
        let t = tempdir().unwrap();
        fs::write(t.path().join(NAME), bytes).unwrap();
        let (index, rows) = Index::open(t.path());
        assert!(index.read_only());
        assert!(rows.is_empty());
        assert!(index.write_lease(t.path()).is_err());
        assert_eq!(fs::read(t.path().join(NAME)).unwrap(), bytes);
    }
    let t = tempdir().unwrap();
    fs::create_dir(t.path().join(NAME)).unwrap();
    let (index, _) = Index::open(t.path());
    assert!(index.read_only());
    assert!(index.write_lease(t.path()).is_err());
}
#[test]
fn writers_guard_snapshots_and_keep_one_exact_good_backup() {
    let t = tempdir().unwrap();
    let p = t.path();
    let original = format!("[\n {} \n]", json_row("example.one"));
    fs::write(p.join(NAME), &original).unwrap();
    let (mut a, mut rows) = Index::open(p);
    let (b, _) = Index::open(p);
    let lease = a.write_lease(p).unwrap();
    assert!(b.write_lease(p).is_err());
    rows[0].enabled = true;
    a.save(p, &rows, &lease).unwrap();
    assert_eq!(
        fs::read_to_string(p.join("installed.previous.json")).unwrap(),
        original
    );
    drop(lease);
    assert!(b.write_lease(p).is_err());
    let lease = a.write_lease(p).unwrap();
    fs::write(p.join(NAME), "external edit").unwrap();
    assert!(a.save(p, &rows, &lease).is_err());
    assert_eq!(fs::read_to_string(p.join(NAME)).unwrap(), "external edit");
    assert_eq!(
        fs::read_to_string(p.join("installed.previous.json")).unwrap(),
        original
    );
}
#[tokio::test]
async fn corrupt_index_does_not_prevent_native_bridge_startup_or_overwrite_user_evidence() {
    let t = tempdir().unwrap();
    let p = config(t.path());
    fs::write(p.join(NAME), b"[broken").unwrap();
    let k = build_headless_kernel(t.path().join("cache"), t.path().join("config"))
        .await
        .unwrap();
    let list = invoke(&k, "extension-host:list", json!({})).await.unwrap();
    assert_eq!(list["indexReadOnly"], true);
    assert!(list["indexNotice"].as_str().unwrap().contains("只读"));
    assert!(
        invoke(&k, "extension-host:uninstall", json!({"id":"example.one"}))
            .await
            .is_err()
    );
    assert!(
        invoke(
            &k,
            "extension-host:install",
            json!({"path": t.path().join("missing.zip")})
        )
        .await
        .is_err()
    );
    assert_eq!(fs::read(p.join(NAME)).unwrap(), b"[broken");
    k.shutdown().await;
}
#[tokio::test]
async fn healthy_siblings_remain_manageable_through_actual_bridge() {
    let t = tempdir().unwrap();
    let p = config(t.path());
    let bad = r#"{ "manifest":{"id":"example.future","schemaVersion":5}, "new":1.2300 }"#;
    fs::write(
        p.join(NAME),
        format!(
            "[{}, {bad}, {}]",
            json_row("example.one"),
            json_row("example.two")
        ),
    )
    .unwrap();
    let k = build_headless_kernel(t.path().join("cache"), t.path().join("config"))
        .await
        .unwrap();
    let list = invoke(&k, "extension-host:list", json!({})).await.unwrap();
    assert_eq!(list["extensions"].as_array().unwrap().len(), 2);
    assert_eq!(list["indexReadOnly"], false);
    for (cmd, args) in [
        (
            "extension-host:set-enabled",
            json!({"id":"example.future","enabled":true}),
        ),
        ("extension-host:uninstall", json!({"id":"example.future"})),
    ] {
        assert!(invoke(&k, cmd, args).await.unwrap_err().contains("隔离"));
    }
    let rm = invoke(&k, "extension-host:uninstall", json!({"id":"example.two"}))
        .await
        .unwrap();
    assert_eq!(rm["removed"], true);
    let list = invoke(&k, "extension-host:list", json!({})).await.unwrap();
    assert_eq!(list["extensions"][0]["manifest"]["id"], "example.one");
    assert_eq!(list["extensions"].as_array().unwrap().len(), 1);
    assert!(fs::read_to_string(p.join(NAME)).unwrap().contains(bad));
    k.shutdown().await;
}
fn archive(p: &Path, version: &str) {
    let mut m = row("example.native").manifest;
    m.version = version.into();
    let mut writer = zip::ZipWriter::new(File::create(p).unwrap());
    let opt = zip::write::SimpleFileOptions::default();
    writer.start_file("manifest.json", opt).unwrap();
    writer.write_all(&serde_json::to_vec(&m).unwrap()).unwrap();
    // Only the PE header used by package validation. This fixture stays disabled and is NEVER executed.
    let mut pe = [0u8; 90];
    pe[..2].copy_from_slice(b"MZ");
    pe[60] = 64;
    pe[64..68].copy_from_slice(b"PE\0\0");
    pe[68] = 0x64;
    pe[69] = 0x86;
    pe[86] = 2;
    pe[88] = 0x0b;
    pe[89] = 2;
    writer.start_file("worker.exe", opt).unwrap();
    writer.write_all(&pe).unwrap();
    writer.finish().unwrap();
}
#[tokio::test]
async fn failed_update_keeps_old_index_payload_and_runtime_record() {
    let t = tempdir().unwrap();
    let p = config(t.path());
    let k = build_headless_kernel(t.path().join("cache"), t.path().join("config"))
        .await
        .unwrap();
    let old = t.path().join("old.zip");
    let new = t.path().join("new.zip");
    archive(&old, "1.0.0");
    archive(&new, "1.1.0");
    invoke(&k, "extension-host:install", json!({"path":old}))
        .await
        .unwrap();
    let old_index = fs::read(p.join(NAME)).unwrap();
    let (_, rows) = Index::open(&p);
    let old_dir = super::super::package::version_dir(&p, &rows[0]);
    let payload = fs::read(old_dir.join("worker.exe")).unwrap();
    // An occupied backup target injects failure specifically after package validation, before the index commit.
    fs::create_dir(p.join("installed.previous.json")).unwrap();
    assert!(
        invoke(&k, "extension-host:install", json!({"path":new}))
            .await
            .is_err()
    );
    assert_eq!(fs::read(p.join(NAME)).unwrap(), old_index);
    assert_eq!(fs::read(old_dir.join("worker.exe")).unwrap(), payload);
    assert_eq!(old_dir.parent().unwrap().read_dir().unwrap().count(), 1);
    let list = invoke(&k, "extension-host:list", json!({})).await.unwrap();
    assert_eq!(list["extensions"][0]["manifest"]["version"], "1.0.0");
    assert_eq!(list["extensions"][0]["enabled"], false);
    k.shutdown().await;
}
