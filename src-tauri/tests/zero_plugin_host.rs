use std::collections::BTreeMap;

use filelane_lib::build_headless_kernel;
use filelane_lib::shared::domain::{
    CanvasItem, CanvasItemKind, CanvasRelation, HostInfo, LodLevel, MetadataValue,
    PluginToggleState, PluginsConfigFile, Point2D, RelationKind, Size2D, Viewport, ViewportBounds,
    WorkspaceDocument,
};
use filelane_lib::shared::protocol::{
    ListQuickAccessResponse, OpenWorkspaceRequest, SaveWorkspaceRequest, SaveWorkspaceResponse,
    WritePluginsConfigRequest, WritePluginsConfigResponse, commands,
};
use serde_json::Value;
use tempfile::tempdir;

#[tokio::test]
async fn host_get_info_returns_valid_metadata() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let raw = kernel
        .bridge()
        .invoke(commands::HOST_GET_INFO, Value::Null)
        .await
        .expect("invoke host:get-info");
    let info: HostInfo = serde_json::from_value(raw).expect("deserialize HostInfo");

    assert_eq!(info.app_name, "FileLane");
    assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
    assert!(!info.platform.is_empty());
    assert_eq!(info.cache_dir, cache.path().to_string_lossy().into_owned());
    assert_eq!(
        info.config_dir,
        config.path().to_string_lossy().into_owned()
    );

    kernel.shutdown().await;
}

#[tokio::test]
async fn host_save_and_open_workspace_round_trip() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");
    let workspace_dir = tempdir().expect("create workspace tempdir");
    let workspace_path = workspace_dir
        .path()
        .join("nested")
        .join("demo.filelane.json");

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let mut metadata = BTreeMap::new();
    metadata.insert("tag".to_string(), MetadataValue::String("reference".into()));
    metadata.insert("rating".to_string(), MetadataValue::Number(5.0));
    metadata.insert("pinned".to_string(), MetadataValue::Bool(true));

    let doc = WorkspaceDocument {
        base_saved_at: None,
        object_graph: None,
        extensions: Some(serde_json::Map::from_iter([(
            "feature-folder-workbench".to_string(),
            serde_json::json!({"version":1,"width":800,"height":600,"root":null}),
        )])),
        version: 1,
        name: "Integration Test Space".to_string(),
        root_path: Some(workspace_dir.path().to_string_lossy().into_owned()),
        viewport: Viewport {
            x: 120.5,
            y: -45.25,
            zoom: 1.5,
            width: 1440.0,
            height: 900.0,
            bounds: ViewportBounds {
                min_x: -500.0,
                min_y: -300.0,
                max_x: 1200.0,
                max_y: 800.0,
            },
        },
        items: vec![CanvasItem {
            id: "item-1".to_string(),
            kind: CanvasItemKind::Image,
            title: "Hero Shot".to_string(),
            source_path: Some("C:/images/hero.png".to_string()),
            archive_source: None,
            mime_type: Some("image/png".to_string()),
            position: Point2D { x: 10.0, y: 20.0 },
            size: Size2D {
                width: 320.0,
                height: 240.0,
            },
            rotation: 0.0,
            z_index: 3,
            parent_group_id: None,
            display_url: None,
            loaded_lod: LodLevel::Lod1,
            metadata,
        }],
        relations: vec![CanvasRelation {
            id: "rel-1".to_string(),
            source_id: "item-1".to_string(),
            target_id: "item-1".to_string(),
            kind: RelationKind::Reference,
            label: Some("self".to_string()),
            source_handle: None,
            target_handle: None,
        }],
        saved_at: "2026-12-25T16:45:00Z".to_string(),
        intelligence: None,
    };

    let save_req = SaveWorkspaceRequest {
        expected: None,
        path: workspace_path.to_string_lossy().into_owned(),
        document: doc.clone(),
    };
    let save_raw = kernel
        .bridge()
        .invoke(
            commands::HOST_SAVE_WORKSPACE,
            serde_json::to_value(save_req).expect("serialize SaveWorkspaceRequest"),
        )
        .await
        .expect("invoke host:save-workspace");
    let save_res: SaveWorkspaceResponse =
        serde_json::from_value(save_raw).expect("deserialize SaveWorkspaceResponse");
    assert!(save_res.saved);
    assert!(workspace_path.exists());

    let open_req = OpenWorkspaceRequest {
        path: workspace_path.to_string_lossy().into_owned(),
    };
    let open_raw = kernel
        .bridge()
        .invoke(
            commands::HOST_OPEN_WORKSPACE,
            serde_json::to_value(open_req).expect("serialize OpenWorkspaceRequest"),
        )
        .await
        .expect("invoke host:open-workspace");
    let loaded: WorkspaceDocument =
        serde_json::from_value(open_raw).expect("deserialize WorkspaceDocument");

    assert_eq!(loaded, doc);
    let stale = kernel.bridge().invoke(commands::HOST_SAVE_WORKSPACE,
        serde_json::json!({"path": workspace_path, "document":doc, "expected":{"v1":"stale","v2":null}})).await;
    assert!(
        stale
            .unwrap_err()
            .to_string()
            .contains("WORKSPACE_CONFLICT")
    );
    let mut upgraded = doc.clone();
    upgraded.version = 2;
    upgraded.object_graph = Some(
        serde_json::json!({"paths":{"a":"x","b":"y"},"links":[{"from":"a","to":"b","type":"uses"}]}),
    );
    let copy = workspace_path.with_extension("v2");
    for _ in 0..2 {
        kernel
            .bridge()
            .invoke(
                commands::HOST_SAVE_WORKSPACE,
                serde_json::json!({"path":copy,"document":upgraded}),
            )
            .await
            .expect("save v2");
    }
    let roundtrip: WorkspaceDocument =
        serde_json::from_slice(&std::fs::read(copy).unwrap()).unwrap();
    assert_eq!(roundtrip, upgraded);
    assert_eq!(
        serde_json::from_slice::<WorkspaceDocument>(&std::fs::read(workspace_path).unwrap())
            .unwrap(),
        doc
    );

    kernel.shutdown().await;
}

#[tokio::test]
async fn host_write_and_read_plugins_config_round_trip() {
    let cache = tempdir().expect("create cache tempdir");
    let config = tempdir().expect("create config tempdir");

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let mut frontend = BTreeMap::new();
    frontend.insert(
        "canvas_hud".to_string(),
        PluginToggleState { enabled: true },
    );
    frontend.insert("minimap".to_string(), PluginToggleState { enabled: false });

    let mut backend = BTreeMap::new();
    backend.insert(
        "fs_indexer".to_string(),
        PluginToggleState { enabled: true },
    );
    backend.insert(
        "archive_vfs".to_string(),
        PluginToggleState { enabled: false },
    );

    let cfg = PluginsConfigFile {
        version: 1,
        frontend,
        backend,
    };

    let write_req = WritePluginsConfigRequest {
        config: cfg.clone(),
    };
    let write_raw = kernel
        .bridge()
        .invoke(
            commands::HOST_WRITE_PLUGINS_CONFIG,
            serde_json::to_value(write_req).expect("serialize WritePluginsConfigRequest"),
        )
        .await
        .expect("invoke host:write-plugins-config");
    let write_res: WritePluginsConfigResponse =
        serde_json::from_value(write_raw).expect("deserialize WritePluginsConfigResponse");
    assert!(write_res.saved);

    let read_raw = kernel
        .bridge()
        .invoke(commands::HOST_READ_PLUGINS_CONFIG, Value::Null)
        .await
        .expect("invoke host:read-plugins-config");
    let loaded: PluginsConfigFile =
        serde_json::from_value(read_raw).expect("deserialize PluginsConfigFile");

    assert_eq!(loaded, cfg);

    kernel.shutdown().await;
}

#[tokio::test]
async fn quicklook_snapshot_survives_late_subscription_and_clears_on_close() {
    let root = tempdir().unwrap();
    let kernel = build_headless_kernel(root.path().join("cache"), root.path().join("config"))
        .await
        .unwrap();
    let bridge = kernel.bridge();
    let item = serde_json::json!({
        "id":"art", "kind":"image", "title":"demo.kra", "sourcePath":"C:/demo.kra",
        "mimeType":"application/x-filelane-design", "position":{"x":0,"y":0},
        "size":{"width":80,"height":80}, "rotation":0, "zIndex":1,
        "loadedLod":"lod0", "metadata":{}
    });
    bridge
        .invoke(
            commands::HOST_OPEN_QUICKLOOK,
            serde_json::json!({"item":item}),
        )
        .await
        .unwrap();
    let current = bridge
        .invoke(commands::HOST_GET_QUICKLOOK, serde_json::json!({}))
        .await
        .unwrap();
    assert_eq!(current["item"]["id"], "art");
    bridge
        .invoke(commands::HOST_CLOSE_QUICKLOOK, serde_json::json!({}))
        .await
        .unwrap();
    let empty = bridge
        .invoke(commands::HOST_GET_QUICKLOOK, serde_json::json!({}))
        .await
        .unwrap();
    assert!(empty["item"].is_null());
    kernel.shutdown().await;
}

#[tokio::test]
async fn host_list_quick_access_returns_empty_in_headless_host() {
    let root = tempdir().expect("create tempdir");
    let kernel = build_headless_kernel(root.path().join("cache"), root.path().join("config"))
        .await
        .expect("build headless kernel");

    let raw = kernel
        .bridge()
        .invoke(commands::HOST_LIST_QUICK_ACCESS, Value::Null)
        .await
        .expect("invoke host:list-quick-access");
    let res: ListQuickAccessResponse =
        serde_json::from_value(raw).expect("deserialize ListQuickAccessResponse");
    assert!(res.entries.is_empty());

    kernel.shutdown().await;
}

#[tokio::test]
async fn host_file_identities_distinguish_rename_copy_and_replacement() {
    let cache = tempdir().unwrap();
    let config = tempdir().unwrap();
    let files = tempdir().unwrap();
    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .unwrap();
    let original = files.path().join("original.psd");
    let renamed = files.path().join("renamed.psd");
    let copy = files.path().join("copy.psd");
    std::fs::write(&original, b"original").unwrap();
    let identities = |paths: Vec<&std::path::Path>| {
        let paths: Vec<String> = paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        serde_json::json!({"paths":paths})
    };
    let first = kernel
        .bridge()
        .invoke(commands::HOST_FILE_IDENTITIES, identities(vec![&original]))
        .await
        .unwrap();
    std::fs::rename(&original, &renamed).unwrap();
    std::fs::copy(&renamed, &copy).unwrap();
    let after: Vec<Option<String>> = serde_json::from_value(
        kernel
            .bridge()
            .invoke(
                commands::HOST_FILE_IDENTITIES,
                identities(vec![&renamed, &copy, &original]),
            )
            .await
            .unwrap(),
    )
    .unwrap();
    let first: Vec<Option<String>> = serde_json::from_value(first).unwrap();
    assert!(first[0].is_some());
    assert_eq!(first[0], after[0]);
    assert_ne!(after[0], after[1]);
    assert_eq!(after[2], None);
    // Replace the same path with a separately created file.
    std::fs::remove_file(&renamed).unwrap();
    std::fs::write(&renamed, b"replacement").unwrap();
    let replacement: Vec<Option<String>> = serde_json::from_value(
        kernel
            .bridge()
            .invoke(commands::HOST_FILE_IDENTITIES, identities(vec![&renamed]))
            .await
            .unwrap(),
    )
    .unwrap();
    assert_ne!(
        first[0], replacement[0],
        "same-path replacement must be detected"
    );
    kernel.shutdown().await;
}

#[cfg(windows)]
#[tokio::test]
async fn host_readonly_workspace_preserves_original_on_save_failure() {
    let temp = tempdir().unwrap();
    let kernel = build_headless_kernel(temp.path().join("cache"), temp.path().join("config"))
        .await
        .unwrap();
    let path = temp.path().join("workspace.json");
    let doc = serde_json::json!({
        "version":1,"name":"fixture","rootPath":null,"items":[],"relations":[],
        "savedAt":"2026-01-01T00:00:00Z",
        "viewport":{"x":0,"y":0,"zoom":1,"width":100,"height":100,
            "bounds":{"minX":0,"minY":0,"maxX":100,"maxY":100}}
    });
    std::fs::write(&path, serde_json::to_vec(&doc).unwrap()).unwrap();
    let original = std::fs::read(&path).unwrap();
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions.clone()).unwrap();
    let mut changed = doc.clone();
    changed["name"] = "changed".into();
    let result = kernel
        .bridge()
        .invoke(
            commands::HOST_SAVE_WORKSPACE,
            serde_json::json!({
                "path":path, "document":changed, "expected":{"v1":"2026-01-01T00:00:00Z","v2":null}
            }),
        )
        .await;
    let actual = std::fs::read(&path).unwrap();
    permissions.set_readonly(false);
    std::fs::set_permissions(&path, permissions).unwrap();
    assert!(result.is_err(), "read-only file must reject save");
    assert_eq!(actual, original);
    kernel.shutdown().await;
}
