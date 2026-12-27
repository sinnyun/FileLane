use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::core::kernel::BackendKernel;
use crate::shared::domain::{
    CanvasItem, HostInfo, PluginToggleState, PluginsConfigFile,
    WorkspaceDocument,
};
use crate::shared::protocol::{
    CloseQuickLookResponse, CreateDirRequest, CreateDirResponse, DeleteEntryRequest,
    DeleteEntryResponse, MoveEntryRequest,
    MoveEntryResponse, OpenEntryRequest, OpenEntryResponse, OpenQuickLookRequest,
    OpenQuickLookResponse, OpenWorkspaceRequest,
    PickDirectoryRequest, PickDirectoryResponse, QuickLookTargetChangedPayload,
    RenameEntryRequest, RenameEntryResponse, RevealEntryRequest, RevealEntryResponse,
    SaveWorkspaceRequest, SaveWorkspaceResponse,
    SetBackendPluginRequest, SetBackendPluginResponse, WritePluginsConfigRequest,
    WritePluginsConfigResponse, commands, events,
};

pub const QUICKLOOK_WINDOW_LABEL: &str = "quicklook";

/// Host abstraction for opening/closing the standalone QuickLook window.
pub trait QuickLookController: Send + Sync + 'static {
    fn open(&self, item: CanvasItem) -> Result<String, String>;
    fn close(&self) -> Result<bool, String>;
}

/// Headless/test no-op QuickLook controller.
#[derive(Debug, Default)]
pub struct NoopQuickLookController;

impl QuickLookController for NoopQuickLookController {
    fn open(&self, _item: CanvasItem) -> Result<String, String> {
        Ok(QUICKLOOK_WINDOW_LABEL.to_string())
    }

    fn close(&self) -> Result<bool, String> {
        Ok(false)
    }
}

/// Tauri desktop implementation managing the `quicklook` WebviewWindow.
pub struct TauriQuickLookController {
    app: AppHandle,
}

impl TauriQuickLookController {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl QuickLookController for TauriQuickLookController {
    fn open(&self, item: CanvasItem) -> Result<String, String> {
        let payload = QuickLookTargetChangedPayload {
            item: Some(item.clone()),
        };

        if let Some(win) = self.app.get_webview_window(QUICKLOOK_WINDOW_LABEL) {
            win.show()
                .map_err(|err| format!("Failed to show QuickLook window: {err}"))?;
            win.set_focus()
                .map_err(|err| format!("Failed to focus QuickLook window: {err}"))?;
            let _ = win.emit(events::QUICKLOOK_TARGET_CHANGED, &payload);
            let _ = self.app.emit(events::QUICKLOOK_TARGET_CHANGED, &payload);
            return Ok(QUICKLOOK_WINDOW_LABEL.to_string());
        }

        let title = if item.title.is_empty() {
            "FileLane QuickLook".to_string()
        } else {
            format!("QuickLook — {}", item.title)
        };

        let win = WebviewWindowBuilder::new(
            &self.app,
            QUICKLOOK_WINDOW_LABEL,
            WebviewUrl::App("index.html?window=quicklook".into()),
        )
        .title(title)
        .inner_size(960.0, 680.0)
        .min_inner_size(480.0, 360.0)
        .center()
        .resizable(true)
        .build()
        .map_err(|err| format!("Failed to create QuickLook window: {err}"))?;

        let _ = win.emit(events::QUICKLOOK_TARGET_CHANGED, &payload);
        let _ = self.app.emit(events::QUICKLOOK_TARGET_CHANGED, &payload);
        Ok(QUICKLOOK_WINDOW_LABEL.to_string())
    }

    fn close(&self) -> Result<bool, String> {
        if let Some(win) = self.app.get_webview_window(QUICKLOOK_WINDOW_LABEL) {
            win.close()
                .map_err(|err| format!("Failed to close QuickLook window: {err}"))?;
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

/// Register all host-level IPC commands on the kernel's [`BridgeRegistry`].
/// These commands live for the entire lifetime of the kernel.
pub fn register_host_commands(kernel: Arc<BackendKernel>, quicklook: Arc<dyn QuickLookController>) {
    let bridge = Arc::clone(kernel.bridge());

    // host:get-info
    {
        let k = Arc::clone(&kernel);
        let _ = bridge.register_typed(commands::HOST_GET_INFO, move |_: ()| {
            let k = Arc::clone(&k);
            async move {
                Ok(HostInfo {
                    version: env!("CARGO_PKG_VERSION").to_string(),
                    app_name: "FileLane".to_string(),
                    platform: std::env::consts::OS.to_string(),
                    cache_dir: k.paths().cache_dir.to_string_lossy().into_owned(),
                    config_dir: k.paths().config_dir.to_string_lossy().into_owned(),
                    enabled_backend_plugins: k.enabled_plugin_ids(),
                })
            }
        });
    }

    // host:open-workspace
    {
        let _ = bridge.register_typed(
            commands::HOST_OPEN_WORKSPACE,
            move |req: OpenWorkspaceRequest| async move {
                let raw = tokio::fs::read_to_string(&req.path).await.map_err(|err| {
                    format!("Failed to read workspace file '{}': {err}", req.path)
                })?;
                let doc: WorkspaceDocument = serde_json::from_str(&raw).map_err(|err| {
                    format!("Failed to parse workspace file '{}': {err}", req.path)
                })?;
                Ok(doc)
            },
        );
    }

    // host:save-workspace
    {
        let _ = bridge.register_typed(
            commands::HOST_SAVE_WORKSPACE,
            move |req: SaveWorkspaceRequest| async move {
                let path = PathBuf::from(&req.path);
                if let Some(parent) = path.parent()
                    && !parent.as_os_str().is_empty()
                {
                    tokio::fs::create_dir_all(parent).await.map_err(|err| {
                        format!(
                            "Failed to create workspace parent directory '{}': {err}",
                            parent.display()
                        )
                    })?;
                }
                let encoded = serde_json::to_string_pretty(&req.document)
                    .map_err(|err| format!("Failed to serialize workspace document: {err}"))?;
                tokio::fs::write(&path, encoded).await.map_err(|err| {
                    format!("Failed to write workspace file '{}': {err}", path.display())
                })?;
                Ok(SaveWorkspaceResponse {
                    saved: true,
                    path: req.path,
                })
            },
        );
    }

    // host:read-plugins-config
    {
        let k = Arc::clone(&kernel);
        let _ = bridge.register_typed(commands::HOST_READ_PLUGINS_CONFIG, move |_: ()| {
            let k = Arc::clone(&k);
            async move {
                tokio::task::spawn_blocking(move || k.read_plugins_config())
                    .await
                    .map_err(|err| format!("Failed to read plugins config task: {err}"))
            }
        });
    }

    // host:write-plugins-config
    {
        let k = Arc::clone(&kernel);
        let _ = bridge.register_typed(
            commands::HOST_WRITE_PLUGINS_CONFIG,
            move |req: WritePluginsConfigRequest| {
                let k = Arc::clone(&k);
                async move {
                    let cfg: PluginsConfigFile = req.config;
                    tokio::task::spawn_blocking(move || k.write_plugins_config(&cfg))
                        .await
                        .map_err(|err| format!("Failed to write plugins config task: {err}"))??;
                    Ok(WritePluginsConfigResponse { saved: true })
                }
            },
        );
    }

    // host:set-backend-plugin
    {
        let k = Arc::clone(&kernel);
        let _ = bridge.register_typed(
            commands::HOST_SET_BACKEND_PLUGIN,
            move |req: SetBackendPluginRequest| {
                let k = Arc::clone(&k);
                async move {
                    if req.enabled {
                        k.enable_plugin(&req.plugin_id).await?;
                    } else {
                        k.disable_plugin(&req.plugin_id).await?;
                    }

                    let active = k.enabled_plugin_ids().contains(&req.plugin_id);
                    let plugin_id = req.plugin_id.clone();
                    let enabled = req.enabled;
                    let k_cfg = Arc::clone(&k);
                    tokio::task::spawn_blocking(move || {
                        let mut cfg = k_cfg.read_plugins_config();
                        cfg.backend
                            .insert(plugin_id, PluginToggleState { enabled });
                        k_cfg.write_plugins_config(&cfg)
                    })
                    .await
                    .map_err(|err| format!("Failed to persist plugin toggle: {err}"))??;

                    Ok(SetBackendPluginResponse {
                        plugin_id: req.plugin_id,
                        enabled: req.enabled,
                        active,
                    })
                }
            },
        );
    }

    // A newly created WebView may subscribe after the first target event.
    let target = Arc::new(std::sync::Mutex::new(None::<CanvasItem>));
    {
        let target = Arc::clone(&target);
        let _ = bridge.register_typed(commands::HOST_GET_QUICKLOOK, move |_: serde_json::Value| {
            let item = target.lock().unwrap_or_else(|e| e.into_inner()).clone();
            async move { Ok(QuickLookTargetChangedPayload { item }) }
        });
    }

    // host:open-quicklook
    {
        let target = Arc::clone(&target);
        let ql = Arc::clone(&quicklook);
        let events_bus = Arc::clone(kernel.events());
        let _ = bridge.register_typed(
            commands::HOST_OPEN_QUICKLOOK,
            move |req: OpenQuickLookRequest| {
                let ql = Arc::clone(&ql);
                let target = Arc::clone(&target);
                let events_bus = Arc::clone(&events_bus);
                async move {
                    let item_clone = req.item.clone();
                    let window_label = ql.open(req.item)?;
                    *target.lock().unwrap_or_else(|e| e.into_inner()) = Some(item_clone.clone());
                    events_bus.emit(
                        events::QUICKLOOK_TARGET_CHANGED,
                        &QuickLookTargetChangedPayload {
                            item: Some(item_clone),
                        },
                    );
                    Ok(OpenQuickLookResponse {
                        opened: true,
                        window_label,
                    })
                }
            },
        );
    }

    // host:close-quicklook
    {
        let ql = Arc::clone(&quicklook);
        let events_bus = Arc::clone(kernel.events());
        let _ = bridge.register_typed(commands::HOST_CLOSE_QUICKLOOK, move |_: serde_json::Value| {
            let target = Arc::clone(&target);
            let ql = Arc::clone(&ql);
            let events_bus = Arc::clone(&events_bus);
            async move {
                let closed = ql.close()?;
                *target.lock().unwrap_or_else(|e| e.into_inner()) = None;
                events_bus.emit(
                    events::QUICKLOOK_TARGET_CHANGED,
                    &QuickLookTargetChangedPayload { item: None },
                );
                Ok(CloseQuickLookResponse { closed })
            }
        });
    }

    // host:pick-directory (native OS folder dialog)
    {
        let _ = bridge.register_typed(
            commands::HOST_PICK_DIRECTORY,
            move |req: PickDirectoryRequest| async move {
                let picked = tokio::task::spawn_blocking(move || {
                    let mut dialog = rfd::FileDialog::new();
                    if let Some(title) = req.title.filter(|t| !t.trim().is_empty()) {
                        dialog = dialog.set_title(&title);
                    }
                    dialog.pick_folder()
                })
                .await
                .map_err(|err| format!("Failed to open native folder picker: {err}"))?;

                Ok(PickDirectoryResponse {
                    path: picked.map(|p| p.to_string_lossy().into_owned()),
                })
            },
        );
    }

    for (command, copy) in [(commands::FS_MOVE_ENTRY, false), (commands::FS_COPY_ENTRY, true)] {
        let host = Arc::clone(&kernel);
        let _ = bridge.register_typed(command, move |req: MoveEntryRequest| {
            let host = Arc::clone(&host);
            async move {
                let old_path = req.source_path.clone();
                let new_path = tokio::task::spawn_blocking(move || {
                    super::transfer::run(&host, &req, copy)
                })
                .await
                .map_err(|err| err.to_string())??;
                if copy {
                    Ok(serde_json::json!({ "newPath": new_path }))
                } else {
                    serde_json::to_value(MoveEntryResponse {
                        moved: true, old_path, new_path, simulated: false,
                    }).map_err(|err| err.to_string())
                }
            }
        });
    }

    // fs:rename-entry (reuses rf-core rename validation + rf-win shell rename)
    {
        let host = Arc::clone(&kernel);
        let _ = bridge.register_typed(commands::FS_RENAME_ENTRY, move |req: RenameEntryRequest| {
            let host = Arc::clone(&host);
            async move {
                let old_path = req.source_path.clone();
                let new_path = tokio::task::spawn_blocking(move || {
                    super::transfer::rename(&host, &req)
                })
                .await
                .map_err(|err| err.to_string())??;
                Ok(RenameEntryResponse {
                    renamed: true,
                    old_path,
                    new_path,
                })
            }
        });
    }

    // fs:create-dir (validated non-overwriting mkdir)
    {
        let host = Arc::clone(&kernel);
        let _ = bridge.register_typed(commands::FS_CREATE_DIR, move |req: CreateDirRequest| {
            let host = Arc::clone(&host);
            async move {
                let path = tokio::task::spawn_blocking(move || {
                    super::transfer::create_dir(&host, &req)
                })
                .await
                .map_err(|err| err.to_string())??;
                Ok(CreateDirResponse {
                    created: true,
                    path,
                })
            }
        });
    }

    // fs:delete-entry (reuses rf-win Recycle Bin / permanent delete)
    {
        let host = Arc::clone(&kernel);
        let _ = bridge.register_typed(commands::FS_DELETE_ENTRY, move |req: DeleteEntryRequest| {
            let host = Arc::clone(&host);
            async move {
                let permanent = req.permanent;
                let deleted_paths = tokio::task::spawn_blocking(move || {
                    super::transfer::delete(&host, &req)
                })
                .await
                .map_err(|err| err.to_string())??;
                Ok(DeleteEntryResponse {
                    deleted: true,
                    paths: deleted_paths,
                    permanent,
                })
            }
        });
    }

    // fs:reveal-entry (open folder or select file in OS file manager)
    {
        let _ = bridge.register_typed(commands::FS_REVEAL_ENTRY, move |req: RevealEntryRequest| {
            async move {
                let path = req.path.clone();
                tokio::task::spawn_blocking(move || super::transfer::reveal(&req))
                    .await
                    .map_err(|err| err.to_string())??;
                Ok(RevealEntryResponse {
                    revealed: true,
                    path,
                })
            }
        });
    }

    // fs:open-entry (launch file with OS default application)
    {
        let _ = bridge.register_typed(commands::FS_OPEN_ENTRY, move |req: OpenEntryRequest| {
            async move {
                let path = req.path.clone();
                tokio::task::spawn_blocking(move || super::transfer::open_entry(&req))
                    .await
                    .map_err(|err| err.to_string())??;
                Ok(OpenEntryResponse {
                    opened: true,
                    path,
                })
            }
        });
    }
}
