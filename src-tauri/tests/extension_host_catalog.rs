#![cfg(all(windows, feature = "plugin-extension-host"))]
//! Opt-in real public-network test. Uses a private temp kernel; never calls enable or launches workers.
use filelane_lib::{build_headless_kernel, shared::protocol::commands};
use serde_json::{Value, json};

#[tokio::test]
#[ignore = "needs published official GitHub catalog and assets"]
async fn real_github_catalog_install_and_update() {
    let root = tempfile::tempdir().unwrap();
    let k = build_headless_kernel(root.path().join("cache"), root.path().join("config"))
        .await
        .unwrap();
    let bridge = k.bridge();
    let c = bridge
        .invoke(commands::EXTENSION_HOST_CATALOG, json!({"force":true}))
        .await
        .unwrap();
    assert_eq!(c["stale"], false);
    assert_eq!(
        c["repositoryUrl"],
        "https://github.com/sinnyun/FileLane-Extensions"
    );
    let entries = c["extensions"].as_array().unwrap();
    assert!(!entries.is_empty(), "no release packages published yet");
    // Optional old independently built SDK ZIP for a real local→remote version upgrade.
    let mut old = None;
    if let Some(path) = std::env::var_os("FILELANE_CATALOG_OLD_ZIP") {
        let installed = bridge
            .invoke(
                commands::EXTENSION_HOST_INSTALL,
                json!({"path":path.to_string_lossy()}),
            )
            .await
            .unwrap();
        old = Some((
            installed["manifest"]["id"].clone(),
            installed["manifest"]["version"].clone(),
        ));
    }
    let mut upgraded = false;
    for e in entries {
        let selection = json!({"id":e["id"],"version":e["version"],"sha256":e["sha256"]});
        let installed = bridge
            .invoke(commands::EXTENSION_HOST_INSTALL_REMOTE, selection)
            .await
            .unwrap();
        assert_eq!(installed["manifest"]["id"], e["id"]);
        assert_eq!(installed["manifest"]["version"], e["version"]);
        assert_eq!(installed["enabled"], false);
        assert_eq!(installed["active"], false);
        if old
            .as_ref()
            .is_some_and(|(id, v)| id == &e["id"] && v != &e["version"])
        {
            upgraded = true;
        }
        println!(
            "verified {} {} ({} bytes)",
            e["id"], e["version"], e["sizeBytes"]
        );
    }
    if old.is_some() {
        assert!(
            upgraded,
            "old package did not demonstrate a published upgrade"
        );
    }
    let list: Value = bridge
        .invoke(commands::EXTENSION_HOST_LIST, json!({}))
        .await
        .unwrap();
    assert_eq!(list["extensions"].as_array().unwrap().len(), entries.len());
    let mut mismatched =
        json!({"id":entries[0]["id"],"version":entries[0]["version"],"sha256":"0".repeat(64)});
    assert!(
        bridge
            .invoke(commands::EXTENSION_HOST_INSTALL_REMOTE, mismatched.clone())
            .await
            .is_err()
    );
    mismatched["url"] = json!("https://example.invalid/no-external-input");
    assert!(
        bridge
            .invoke(commands::EXTENSION_HOST_INSTALL_REMOTE, mismatched)
            .await
            .is_err()
    );
    assert_eq!(
        bridge
            .invoke(commands::EXTENSION_HOST_LIST, json!({}))
            .await
            .unwrap(),
        list
    );
    k.shutdown().await;
    println!(
        "remote catalog + {} real verified ZIPs; optional upgrade={upgraded}; no worker ran",
        entries.len()
    );
}
