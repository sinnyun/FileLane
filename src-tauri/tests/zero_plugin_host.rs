use std::collections::BTreeMap;

use filelane_lib::build_headless_kernel;
use filelane_lib::shared::domain::{
    CanvasItem, CanvasItemKind, CanvasRelation, HostInfo, LodLevel, MetadataValue,
    PluginToggleState, PluginsConfigFile, Point2D, RelationKind, Size2D, Viewport,
    ViewportBounds, WorkspaceDocument,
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
    assert_eq!(
        info.cache_dir,
        cache.path().to_string_lossy().into_owned()
    );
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
    let workspace_path = workspace_dir.path().join("nested").join("demo.filelane.json");

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    let mut metadata = BTreeMap::new();
    metadata.insert("tag".to_string(), MetadataValue::String("reference".into()));
    metadata.insert("rating".to_string(), MetadataValue::Number(5.0));
    metadata.insert("pinned".to_string(), MetadataValue::Bool(true));

    let doc = WorkspaceDocument {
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
    frontend.insert(
        "minimap".to_string(),
        PluginToggleState { enabled: false },
    );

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
    bridge.invoke(commands::HOST_OPEN_QUICKLOOK, serde_json::json!({"item":item})).await.unwrap();
    let current = bridge.invoke(commands::HOST_GET_QUICKLOOK, serde_json::json!({})).await.unwrap();
    assert_eq!(current["item"]["id"], "art");
    bridge.invoke(commands::HOST_CLOSE_QUICKLOOK, serde_json::json!({})).await.unwrap();
    let empty = bridge.invoke(commands::HOST_GET_QUICKLOOK, serde_json::json!({})).await.unwrap();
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
