use super::engine::Result;
use super::{Request, conflicts, execute, planner, sync_mode};
use serde_json::{Value, json};
use std::{fs, path::Path};

fn call(dir: &Path, request: Value) -> Result<Value> {
    execute(
        serde_json::from_value::<Request>(request)?,
        &dir.join("cache"),
        &dir.join("config"),
    )
}

#[test]
#[ignore = "requires installed zpaqfranz"]
fn sync_primary_replica_roundtrip() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let library = dir.join("primary");
    let receiver = dir.join("replica");
    let root = library.join("Archive");
    let copy = receiver.join("Archive");
    fs::create_dir_all(&root)?;
    fs::create_dir_all(copy.join(".filelane"))?;
    call(
        dir,
        json!({"action":"setSyncMode","path":library,"syncMode":"primary"}),
    )?;
    call(
        dir,
        json!({"action":"setSyncMode","path":receiver,"syncMode":"replica"}),
    )?;
    // Same path, size and timestamp. Neither zpaqfranz nor our preview cache
    // may treat the second revision as the original based on metadata alone.
    let rel = "first.txt";
    let stamp = std::time::SystemTime::now();
    for (action, contents) in [("pack", "AAA"), ("append", "BBB")] {
        fs::write(root.join(rel), contents)?;
        fs::OpenOptions::new()
            .write(true)
            .open(root.join(rel))?
            .set_modified(stamp)?;
        call(
            dir,
            json!({"action":action,"path":root,"chunk":0.25,"autoLock":true,"sequential":true}),
        )?;
        let manifest = fs::read(root.join(".filelane/archive.json"))?;
        let data: Value = serde_json::from_slice(&manifest)?;
        for field in ["protectedLock", "extractedFiles"] {
            assert!(data["archive"].get(field).is_none());
        }
        let (_, artifacts) = super::catalog::volumes(&root, "Archive.zpaq")?;
        #[cfg(windows)]
        {
            let st = super::lock::inspect_project_lock(&root, &artifacts);
            assert!(!st.locked && !st.partial && !st.unknown);
        }
        for path in artifacts {
            fs::copy(&path, copy.join(path.file_name().unwrap()))?;
        }
        fs::write(copy.join(".filelane/archive.json"), &manifest)?;
        call(dir, json!({"action":"verify","path":copy}))?;
        let dest = dir.join(action);
        fs::create_dir(&dest)?;
        call(
            dir,
            json!({"action":"save","path":copy,"rel":rel,"destination":dest}),
        )?;
        assert_eq!(fs::read_to_string(dest.join(rel))?, contents);
        assert_eq!(fs::read(copy.join(".filelane/archive.json"))?, manifest);
        assert!(root.join(rel).exists());
    }
    Ok(())
}

#[test]
fn scans_only_scoped_siblings_and_guards_archive_writes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let library = dir.join("库");
    let root = library.join("项目");
    fs::create_dir_all(root.join(".filelane"))?;
    fs::write(
        root.join(".filelane/archive.json"),
        br#"{"archive":{"mode":"archived","archiveFileName":"A.zpaq","volumeCount":1}}"#,
    )?;
    for name in [
        "A_index (1).zpaq",
        "A_0001（2）.zpaq",
        "A_0001 (1)（3）.zpaq",
        "A_0001-PC1.zpaq",
        "A (conflicted copy).zpaq",
        ".filelane/archive (1).json",
        "A_0001.zpaq",
        "A_index.zpaq",
        "B (1).zpaq",
        "A (1).txt",
        "A_0001_backup.txt",
        "A_0001_backup (1).txt",
        "A_0001_backup (conflict).index",
    ] {
        fs::write(root.join(name), b"bytes")?;
    }
    let report = conflicts::scan(&library, false)?;
    let rows = report["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 8, "{report}");
    assert!(rows.iter().all(|r| r.get("digest").is_none()));
    assert!(rows.iter().any(|r| r["status"] == "missing"));
    let meta = super::catalog::read_catalog(&root)?;
    let cls = planner::classify_worktree(&root, &meta, false)?;
    assert_eq!(cls.added.len(), 2);
    assert!(
        cls.added
            .iter()
            .all(|i| matches!(i.rel_path.as_str(), "B (1).zpaq" | "A (1).txt"))
    );
    for action in [
        "pack",
        "append",
        "reclaim",
        "reconcile",
        "unpack",
        "restore",
        "thumb",
        "lock",
    ] {
        let err = call(dir, json!({"path":root,"action":action})).unwrap_err();
        assert!(err.to_string().contains("同步冲突"), "{action} {err}");
    }
    Ok(())
}

#[test]
fn quarantine_rechecks_hash_path_and_preserves_different_copies() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let library = dir.join("库");
    let root = library.join("A");
    fs::create_dir_all(root.join(".filelane"))?;
    for (name, data) in [
        ("A.zpaq", "aa"),
        ("A (1).zpaq", "aa"),
        ("A（2）.zpaq", "aa"),
        ("A (3).zpaq", "bb"),
        ("A (4).zpaq", "aaa"),
        (".filelane/archive.json", "{}"),
        (".filelane/archive (1).json", "{}"),
    ] {
        fs::write(root.join(name), data)?;
    }
    let report = call(dir, json!({"action":"compareConflicts","path":library}))?;
    let rows = report["rows"].as_array().unwrap();
    let mut selection: Vec<_> = rows
        .iter()
        .filter(|r| r["status"] == "identical")
        .cloned()
        .collect();
    assert_eq!(selection.len(), 3, "{report}");
    assert_eq!(
        rows.iter().filter(|r| r["status"] == "different").count(),
        2
    );
    fs::write(root.join("A（2）.zpaq"), "cc")?;
    let mut forged = selection[0].clone();
    forged["rel"] = json!("../A/A.zpaq");
    selection.push(forged);
    let mut req = json!({"action":"isolateConflicts","path":library,"selection":selection,"destination":root});
    assert!(call(dir, req.clone()).is_err());
    req["destination"] = json!(dir);
    let result = call(dir, req)?;
    assert_eq!(result["moved"].as_array().unwrap().len(), 2, "{result}");
    assert_eq!(result["errors"].as_array().unwrap().len(), 2);
    assert_eq!(fs::read(root.join("A.zpaq"))?, b"aa");
    assert_eq!(fs::read(root.join("A（2）.zpaq"))?, b"cc");
    assert_eq!(fs::read(root.join("A (3).zpaq"))?, b"bb");
    assert!(!root.join("A (1).zpaq").exists());
    let out = Path::new(result["path"].as_str().unwrap()).join("A");
    assert_eq!(fs::read(out.join("A (1).zpaq"))?, b"aa");
    assert_eq!(fs::read(out.join(".filelane/archive (1).json"))?, b"{}");
    Ok(())
}

#[test]
fn sync_revision_detects_same_size_replacement_and_policy_is_per_library() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let library = dir.join("library");
    let root = library.join("A");
    let config = dir.join("config");
    fs::create_dir_all(root.join(".filelane"))?;
    assert!(super::tx::catalog_revision(&root)?.is_none());
    let path = root.join(".filelane/archive.json");
    fs::write(&path, b"{\"v\":1}")?;
    let before = super::tx::catalog_revision(&root)?;
    fs::write(&path, b"{\"v\":2}")?;
    assert_ne!(before, super::tx::catalog_revision(&root)?);
    let request = Request {
        action: "pack".into(),
        path: root,
        ..Default::default()
    };
    let lock = sync_mode::guard(&config, &request)?;
    let _active = lock.read().unwrap();
    assert!(
        call(
            dir,
            json!({"action":"setSyncMode","path":library,"syncMode":"replica"})
        )
        .is_err()
    );
    call(
        dir,
        json!({"action":"setSyncMode","path":dir,"syncMode":"replica"}),
    )?;
    Ok(())
}

#[test]
#[cfg(windows)]
fn receiver_unlock_does_not_rewrite_the_shared_manifest() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let library = dir.join("library");
    let root = library.join("A");
    fs::create_dir_all(root.join(".filelane"))?;
    let volume = root.join("A.zpaq");
    fs::write(&volume, b"fixture")?;
    let manifest = root.join(".filelane/archive.json");
    let original =
        br#"{"archive":{"mode":"archived","archiveFileName":"A.zpaq","protectedLock":true}}"#;
    fs::write(&manifest, original)?;
    super::lock::lock_project_artifacts(&root, &[volume])?;
    call(
        dir,
        json!({"action":"setSyncMode","path":library,"syncMode":"replica"}),
    )?;
    let result = call(dir, json!({"action":"unlock","path":root}))?;
    assert_eq!(result["lockStatus"]["locked"], false);
    assert_eq!(fs::read(&manifest)?, original);
    Ok(())
}

#[test]
fn sync_roles_are_local_per_library_and_guard_direct_requests() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let library = dir.join("library");
    let root = library.join("A");
    fs::create_dir_all(&root)?;
    let config = dir.join("config");
    let set = |mode: &str| {
        call(
            dir,
            json!({"action":"setSyncMode","path":library,"syncMode":mode}),
        )
    };
    set("replica")?;
    assert_eq!(
        call(dir, json!({"action":"status","path":library}))?["mode"],
        "replica"
    );
    assert_eq!(
        call(dir, json!({"action":"status","path":dir}))?["mode"],
        "local"
    );
    for action in [
        "pack",
        "append",
        "thumb",
        "reconcile",
        "saveAnnotations",
        "reclaim",
        "extract",
        "discardLocal",
        "lock",
    ] {
        assert!(call(dir, json!({"path":root,"action":action})).is_err());
    }
    assert!(
        call(dir, json!({"path":library,"action":"isolateConflicts"}))
            .unwrap_err()
            .to_string()
            .contains("主机")
    );
    assert_eq!(fs::read_dir(&root)?.count(), 0);
    set("primary")?;
    let mut req = Request {
        path: root.clone(),
        action: "pack".into(),
        auto_lock: true,
        ..Default::default()
    };
    sync_mode::enforce(&config, &mut req)?;
    assert!(!req.auto_lock);
    req.reclaim_after = true;
    assert!(sync_mode::enforce(&config, &mut req).is_err());
    for action in ["reclaim", "extract", "unpack", "lock", "restore"] {
        assert!(call(dir, json!({"path":root,"action":action})).is_err());
    }
    assert!(call(dir, json!({"path":library,"action":"lockLibrary"})).is_err());
    req.action = "save".into();
    req.destination = root.clone();
    assert!(sync_mode::enforce(&config, &mut req).is_err());
    req.destination = dir.to_owned();
    sync_mode::enforce(&config, &mut req)?;
    set("local")?;
    assert_eq!(
        sync_mode::enforce(&config, &mut req)?,
        sync_mode::Mode::Local
    );
    Ok(())
}
