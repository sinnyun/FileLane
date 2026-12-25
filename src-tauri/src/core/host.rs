use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::core::kernel::BackendKernel;
use crate::shared::domain::{CanvasItem, HostInfo, PluginToggleState, PluginsConfigFile, WorkspaceDocument};
use crate::shared::protocol::{
    CloseQuickLookResponse, MoveEntryRequest, MoveEntryResponse, OpenQuickLookRequest,
    OpenQuickLookResponse, OpenWorkspaceRequest, PickDirectoryRequest, PickDirectoryResponse,
    QuickLookTargetChangedPayload, SaveWorkspaceRequest, SaveWorkspaceResponse,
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

    // host:open-quicklook
    {
        let ql = Arc::clone(&quicklook);
        let events_bus = Arc::clone(kernel.events());
        let _ = bridge.register_typed(
            commands::HOST_OPEN_QUICKLOOK,
            move |req: OpenQuickLookRequest| {
                let ql = Arc::clone(&ql);
                let events_bus = Arc::clone(&events_bus);
                async move {
                    let item_clone = req.item.clone();
                    let window_label = ql.open(req.item)?;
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
        let _ = bridge.register_typed(commands::HOST_CLOSE_QUICKLOOK, move |_: ()| {
            let ql = Arc::clone(&ql);
            let events_bus = Arc::clone(&events_bus);
            async move {
                let closed = ql.close()?;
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

    // fs:move-entry (real local file/folder move into another directory)
    {
        let _ = bridge.register_typed(
            commands::FS_MOVE_ENTRY,
            move |req: MoveEntryRequest| async move {
                let src = PathBuf::from(&req.source_path);
                let target_dir = PathBuf::from(&req.target_dir);
                if !src.exists() {
                    return Err(format!("Source path does not exist: {}", req.source_path));
                }
                let file_name = match req.entry_name.filter(|n| !n.trim().is_empty()) {
                    Some(name) => name,
                    None => src
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .ok_or_else(|| format!("Invalid source file name: {}", req.source_path))?,
                };
                tokio::fs::create_dir_all(&target_dir)
                    .await
                    .map_err(|err| format!("Failed to create target directory '{}': {err}", req.target_dir))?;
                let dest = target_dir.join(&file_name);
                if src == dest {
                    return Ok(MoveEntryResponse {
                        moved: true,
                        old_path: req.source_path,
                        new_path: dest.to_string_lossy().into_owned(),
                        simulated: false,
                    });
                }
                if let Err(_rename_err) = tokio::fs::rename(&src, &dest).await {
                    // Fallback for cross-volume moves on Windows/Linux.
                    tokio::fs::copy(&src, &dest).await.map_err(|err| {
                        format!("Failed to move '{}' to '{}': {err}", src.display(), dest.display())
                    })?;
                    let _ = tokio::fs::remove_file(&src).await;
                }
                Ok(MoveEntryResponse {
                    moved: true,
                    old_path: req.source_path,
                    new_path: dest.to_string_lossy().into_owned(),
                    simulated: false,
                })
            },
        );
    }
}
