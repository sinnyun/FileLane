use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::core::kernel::BackendKernel;
use crate::shared::domain::{
    CanvasItem, HostInfo, WorkspaceDocument,
};
use crate::shared::protocol::{
    ClipboardSetFilesRequest, CloseQuickLookResponse, CreateDirRequest, CreateDirResponse,
    DeleteEntryRequest, DeleteEntryResponse, ListQuickAccessResponse, MoveEntryRequest,
    MoveEntryResponse, OpenEntryRequest, OpenEntryResponse, OpenQuickLookRequest,
    OpenQuickLookResponse, OpenWorkspaceRequest, PickDirectoryRequest, PickDirectoryResponse,
    QuickAccessEntry, QuickLookTargetChangedPayload, RemoveEmptyDirRequest, RemoveEmptyDirResponse,
    RenameEntryRequest, RenameEntryResponse,
    RevealEntryRequest, RevealEntryResponse, SaveWorkspaceRequest, SaveWorkspaceResponse,
    SetBackendPluginRequest, SetBackendPluginResponse, ShellFillDeferredRequest,
    ShellInvokeMenuRequest, ShellInvokeOpenWithRequest, ShellInvokeVerbRequest,
    ShellListOpenWithRequest, ShellMenuTargetRequest, ShellReleaseMenuRequest,
    ShellShowNativeMenuRequest, PluginConfigMutation, WritePluginsConfigResponse, commands,
    events,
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

/// Host abstraction for resolving OS quick-access folders (Desktop, Pictures, Downloads).
pub trait QuickAccessProvider: Send + Sync + 'static {
    fn list_quick_access(&self) -> Vec<QuickAccessEntry>;
}

/// Headless/test no-op quick-access provider.
#[derive(Debug, Default)]
pub struct NoopQuickAccessProvider;

impl QuickAccessProvider for NoopQuickAccessProvider {
    fn list_quick_access(&self) -> Vec<QuickAccessEntry> {
        Vec::new()
    }
}

/// Filter candidate quick-access folders to existing directories while preserving order.
pub fn collect_existing_quick_access(
    candidates: [(&str, &str, Option<PathBuf>); 3],
) -> Vec<QuickAccessEntry> {
    candidates
        .into_iter()
        .filter_map(|(id, label, path)| {
            let dir = path?;
            if dir.is_dir() {
                Some(QuickAccessEntry {
                    id: id.to_string(),
                    label: label.to_string(),
                    path: dir.to_string_lossy().into_owned(),
                })
            } else {
                None
            }
        })
        .collect()
}

/// Tauri desktop implementation resolving known OS folders via `AppHandle::path()`.
pub struct TauriQuickAccessProvider {
    app: AppHandle,
}

impl TauriQuickAccessProvider {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl QuickAccessProvider for TauriQuickAccessProvider {
    fn list_quick_access(&self) -> Vec<QuickAccessEntry> {
        let resolver = self.app.path();
        collect_existing_quick_access([
            ("desktop", "桌面", resolver.desktop_dir().ok()),
            ("pictures", "图片", resolver.picture_dir().ok()),
            ("downloads", "下载", resolver.download_dir().ok()),
        ])
    }
}

/// Register all host-level IPC commands on the kernel's [`BridgeRegistry`].
/// These commands live for the entire lifetime of the kernel.
pub fn register_host_commands(
    kernel: Arc<BackendKernel>,
    quicklook: Arc<dyn QuickLookController>,
    quick_access: Arc<dyn QuickAccessProvider>,
) {
    let bridge = Arc::clone(kernel.bridge());
    #[cfg(windows)]
    super::file_tools::register(&kernel);

    let _ = bridge.register_typed(commands::FS_DROP_KINDS, super::file_drag::drop_kinds);
    let _ = bridge.register_typed(commands::FS_DRAG, super::file_drag::start);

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
                    registered_backend_plugins: k.registered_plugin_ids(),
                })
            }
        });
    }

    #[derive(serde::Deserialize)]
    struct FileIdentityRequest {
        paths: Vec<String>,
    }
    let _ = bridge.register_typed(
        commands::HOST_FILE_IDENTITIES,
        |req: FileIdentityRequest| async move {
            tokio::task::spawn_blocking(move || {
                req.paths
                    .into_iter()
                    .map(|path| {
                        let meta = match std::fs::metadata(&path) {
                            Ok(m) if m.is_file() => m,
                            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                                return Some(String::new());
                            }
                            _ => return None,
                        };
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::MetadataExt;
                            Some(format!("{}:{}", meta.dev(), meta.ino()))
                        }
                        #[cfg(windows)]
                        {
                            use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
                            use windows_sys::Win32::Storage::FileSystem::{
                                FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx,
                            };
                            let _ = meta;
                            let Ok(file) = std::fs::OpenOptions::new().access_mode(0).open(&path)
                            else {
                                return Some(String::new());
                            };
                            let mut info = std::mem::MaybeUninit::<FILE_ID_INFO>::uninit();
                            // SAFETY: the borrowed handle remains live and the buffer is exactly FILE_ID_INFO.
                            let ok = unsafe {
                                GetFileInformationByHandleEx(
                                    file.as_raw_handle(),
                                    FileIdInfo,
                                    info.as_mut_ptr().cast(),
                                    std::mem::size_of::<FILE_ID_INFO>() as u32,
                                )
                            };
                            if ok == 0 {
                                return Some(String::new());
                            }
                            // SAFETY: the successful call initialized the entire output structure.
                            let info = unsafe { info.assume_init() };
                            Some(format!(
                                "{:x}:{:032x}",
                                info.VolumeSerialNumber,
                                u128::from_le_bytes(info.FileId.Identifier)
                            ))
                        }
                        #[cfg(not(any(unix, windows)))]
                        {
                            Some(
                                meta.created()
                                    .ok()
                                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                    .map(|d| d.as_nanos().to_string())
                                    .unwrap_or_default(),
                            )
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .await
            .map_err(|e| e.to_string())
        },
    );

    // host:open-workspace
    {
        let _ = bridge.register_typed(
            commands::HOST_OPEN_WORKSPACE,
            move |req: OpenWorkspaceRequest| async move {
                let raw = tokio::fs::read_to_string(&req.path).await.map_err(|err| {
                    if err.kind() == std::io::ErrorKind::NotFound {
                        return "WORKSPACE_NOT_FOUND".to_string();
                    }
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
                // Serialize cooperating writers across windows and application processes.
                let version_guard = req.expected.as_ref().map(|expected| {
                    let base = if req.document.version == 2 {
                        req.path.strip_suffix(".v2").ok_or("Invalid v2 workspace path")?
                    } else {
                        &req.path
                    };
                    Ok::<_, &str>((base, expected))
                }).transpose()?;
                let _guard = if let Some((base, expected)) = version_guard {
                    let lock = std::fs::OpenOptions::new()
                        .create(true)
                        .truncate(false)
                        .read(true)
                        .write(true)
                        .open(format!("{base}.lock"))
                        .map_err(|e| e.to_string())?;
                    lock.try_lock().map_err(|_| "WORKSPACE_CONFLICT")?;
                    super::workspace_publish::check_versions(base, expected).await?;
                    Some(lock)
                } else {
                    None
                };
                let encoded = serde_json::to_string_pretty(&req.document)
                    .map_err(|err| format!("Failed to serialize workspace document: {err}"))?;
                let mut tmp = path.as_os_str().to_owned();
                static NEXT_TMP: std::sync::atomic::AtomicU64 =
                    std::sync::atomic::AtomicU64::new(0);
                tmp.push(format!(
                    ".{}.{}.tmp",
                    std::process::id(),
                    NEXT_TMP.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                ));
                let tmp = PathBuf::from(tmp);
                let result = async {
                    tokio::fs::write(&tmp, &encoded)
                        .await
                        .map_err(|e| e.to_string())?;
                    let bytes = tokio::fs::read(&tmp).await.map_err(|e| e.to_string())?;
                    let _: WorkspaceDocument =
                        serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                    if bytes != encoded.as_bytes() {
                        return Err("Workspace verification failed".to_string());
                    }
                    super::workspace_publish::publish(&tmp, &path, version_guard).await
                }
                .await;
                if let Err(error) = result {
                    let _ = tokio::fs::remove_file(&tmp).await;
                    return Err(format!(
                        "Failed to save workspace '{}': {error}",
                        path.display()
                    ));
                }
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
                    .map_err(|err| format!("Failed to read plugins config task: {err}"))?
            }
        });
    }

    // host:write-plugins-config
    {
        let k = Arc::clone(&kernel);
        let _ = bridge.register_typed(
            commands::HOST_WRITE_PLUGINS_CONFIG,
            move |req: PluginConfigMutation| {
                let k = Arc::clone(&k);
                async move {
                    tokio::task::spawn_blocking(move || match req {
                        PluginConfigMutation::Frontend { frontend_toggle: req } =>
                            k.patch_plugin_toggle(true, &req.plugin_id, req.enabled),
                        PluginConfigMutation::Replace(req) => k.write_plugins_config(&req.config),
                    })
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
                    // The same per-ID lifecycle gate covers both runtime and preference:
                    // later commands for this ID cannot persist/revert out of order.
                    let mut transition = k.lock_plugin(&req.plugin_id).await?;
                    let prior = transition.is_enabled();
                    let changed = transition.set_enabled(req.enabled).await?;
                    let plugin_id = req.plugin_id.clone();
                    let enabled = req.enabled;
                    let k_cfg = Arc::clone(&k);
                    let saved = tokio::task::spawn_blocking(move || {
                        k_cfg.patch_plugin_toggle(false, &plugin_id, enabled)
                    })
                    .await
                    .map_err(|err| format!("Failed to persist plugin toggle: {err}"))
                    .and_then(|result| result);
                    if let Err(err) = saved {
                        if changed {
                            transition.set_enabled(prior).await.map_err(|restore|
                                format!("{err}; runtime rollback also failed: {restore}"))?;
                        }
                        return Err(err);
                    }
                    let active = transition.is_enabled();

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

    // System QuickLook, separate from the explicit embedded/internal viewer.
    let _ = bridge.register_typed(commands::HOST_SYSTEM_QUICKLOOK, super::system_quicklook::preview);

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
        let _ = bridge.register_typed(
            commands::HOST_CLOSE_QUICKLOOK,
            move |_: serde_json::Value| {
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
            },
        );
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

    // host:list-quick-access (OS known folders: Desktop, Pictures, Downloads)
    {
        let qa = Arc::clone(&quick_access);
        let _ = bridge.register_typed(
            commands::HOST_LIST_QUICK_ACCESS,
            move |_: serde_json::Value| {
                let qa = Arc::clone(&qa);
                async move {
                    let entries = tokio::task::spawn_blocking(move || qa.list_quick_access())
                        .await
                        .map_err(|err| format!("Failed to resolve quick-access folders: {err}"))?;
                    Ok(ListQuickAccessResponse { entries })
                }
            },
        );
    }

    for (command, copy) in [
        (commands::FS_MOVE_ENTRY, false),
        (commands::FS_COPY_ENTRY, true),
    ] {
        let host = Arc::clone(&kernel);
        let _ = bridge.register_typed(command, move |req: MoveEntryRequest| {
            let host = Arc::clone(&host);
            async move {
                let old_path = req.source_path.clone();
                let new_path =
                    tokio::task::spawn_blocking(move || super::transfer::run(&host, &req, copy))
                        .await
                        .map_err(|err| err.to_string())??;
                if copy {
                    Ok(serde_json::json!({ "newPath": new_path }))
                } else {
                    serde_json::to_value(MoveEntryResponse {
                        moved: true,
                        old_path,
                        new_path,
                        simulated: false,
                    })
                    .map_err(|err| err.to_string())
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
                let new_path =
                    tokio::task::spawn_blocking(move || super::transfer::rename(&host, &req))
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
                let path =
                    tokio::task::spawn_blocking(move || super::transfer::create_dir(&host, &req))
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
                let deleted_paths =
                    tokio::task::spawn_blocking(move || super::transfer::delete(&host, &req))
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

    // fs:remove-empty-dir: atomically removes only a real, verified empty directory.
    {
        let host = Arc::clone(&kernel);
        let _ = bridge.register_typed(commands::FS_REMOVE_EMPTY_DIR, move |req: RemoveEmptyDirRequest| {
            let host = Arc::clone(&host);
            async move {
                let path = tokio::task::spawn_blocking(move || super::transfer::remove_empty_dir(&host, &req.path))
                    .await.map_err(|err| err.to_string())??;
                Ok(RemoveEmptyDirResponse { removed: true, path })
            }
        });
    }

    // fs:reveal-entry (open folder or select file in OS file manager)
    {
        let _ = bridge.register_typed(
            commands::FS_REVEAL_ENTRY,
            move |req: RevealEntryRequest| async move {
                let path = req.path.clone();
                tokio::task::spawn_blocking(move || super::transfer::reveal(&req))
                    .await
                    .map_err(|err| err.to_string())??;
                Ok(RevealEntryResponse {
                    revealed: true,
                    path,
                })
            },
        );
    }

    // fs:open-entry (launch file with OS default application)
    {
        let _ = bridge.register_typed(
            commands::FS_OPEN_ENTRY,
            move |req: OpenEntryRequest| async move {
                let path = req.path.clone();
                tokio::task::spawn_blocking(move || super::transfer::open_entry(&req))
                    .await
                    .map_err(|err| err.to_string())??;
                Ok(OpenEntryResponse { opened: true, path })
            },
        );
    }

    // shell:build-menu (build Windows native IContextMenu session on STA thread)
    {
        let _ = bridge.register_typed(
            commands::SHELL_BUILD_MENU,
            move |req: ShellMenuTargetRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::build_menu(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:fill-deferred (populate deferred native shell submenus)
    {
        let _ = bridge.register_typed(
            commands::SHELL_FILL_DEFERRED,
            move |req: ShellFillDeferredRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::fill_deferred(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:invoke-menu (execute a native shell item in an open session)
    {
        let _ = bridge.register_typed(
            commands::SHELL_INVOKE_MENU,
            move |req: ShellInvokeMenuRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::invoke_menu(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:release-menu (release a live native shell menu session)
    {
        let _ = bridge.register_typed(
            commands::SHELL_RELEASE_MENU,
            move |req: ShellReleaseMenuRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::release_menu(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:show-native-menu (open Win32 classic TrackPopupMenuEx directly)
    {
        let _ = bridge.register_typed(
            commands::SHELL_SHOW_NATIVE_MENU,
            move |req: ShellShowNativeMenuRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::show_native_menu(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:list-open-with (enumerate IAssocHandler apps on background thread)
    {
        let _ = bridge.register_typed(
            commands::SHELL_LIST_OPEN_WITH,
            move |req: ShellListOpenWithRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::list_open_with(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:invoke-open-with (open files using chosen IAssocHandler)
    {
        let _ = bridge.register_typed(
            commands::SHELL_INVOKE_OPEN_WITH,
            move |req: ShellInvokeOpenWithRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::invoke_open_with(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // fs:clipboard-set (Explorer-compatible Windows CF_HDROP clipboard via rf-win)
    {
        let _ = bridge.register_typed(
            commands::FS_CLIPBOARD_SET,
            move |req: ClipboardSetFilesRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::clipboard_set_files(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // fs:clipboard-get (read files + copy/cut mode from Windows system clipboard)
    {
        let _ = bridge.register_typed(
            commands::FS_CLIPBOARD_GET,
            move |_: serde_json::Value| async move {
                tokio::task::spawn_blocking(super::shell_menu::clipboard_get_files)
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // fs:clipboard-has-files (fast non-blocking check for paste availability)
    {
        let _ = bridge.register_typed(
            commands::FS_CLIPBOARD_HAS_FILES,
            move |_: serde_json::Value| async move {
                tokio::task::spawn_blocking(super::shell_menu::clipboard_has_files)
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // shell:invoke-verb (execute canonical shell verb such as properties or runas)
    {
        let _ = bridge.register_typed(
            commands::SHELL_INVOKE_VERB,
            move |req: ShellInvokeVerbRequest| async move {
                tokio::task::spawn_blocking(move || super::shell_menu::invoke_verb(req))
                    .await
                    .map_err(|err| err.to_string())?
            },
        );
    }

    // public-archive:load
    {
        let paths = Arc::clone(kernel.paths());
        let ctx = kernel.ctx().clone();
        let _ = bridge.register_typed(
            commands::PUBLIC_ARCHIVE_LOAD,
            move |_: serde_json::Value| {
                let config_dir = paths.config_dir.clone();
                let ctx = ctx.clone();
                async move {
                    let (file_path, store) = tokio::task::spawn_blocking(move || {
                        if let Ok(vault_bridge) =
                            ctx.try_service::<super::services::PublicArchiveVaultBridgeService>()
                        {
                            return vault_bridge.0.load_store();
                        }
                        super::public_archive::load_store(&config_dir)
                    })
                    .await
                    .map_err(|err| err.to_string())??;
                    Ok::<serde_json::Value, String>(serde_json::json!({
                        "filePath": file_path,
                        "store": store,
                    }))
                }
            },
        );
    }

    {
        let paths = Arc::clone(kernel.paths());
        let ctx = kernel.ctx().clone();
        let _ = bridge.register_typed(
            commands::PUBLIC_ARCHIVE_SET_DIRECTORY,
            move |req: super::public_archive::SetDirectoryRequest| {
                let config_dir = paths.config_dir.clone();
                let ctx = ctx.clone();
                async move {
                    let (file_path, store) = tokio::task::spawn_blocking(move || {
                        if let Ok(vault_bridge) =
                            ctx.try_service::<super::services::PublicArchiveVaultBridgeService>()
                        {
                            return vault_bridge.0.set_directory(&req.directory);
                        }
                        super::public_archive::set_directory(&config_dir, &req.directory)
                    })
                    .await
                    .map_err(|err| err.to_string())??;
                    Ok::<_, String>(serde_json::json!({ "filePath": file_path, "store": store }))
                }
            },
        );
    }

    {
        let paths = Arc::clone(kernel.paths());
        let ctx = kernel.ctx().clone();
        let _ = bridge.register_typed(
            commands::PUBLIC_ARCHIVE_IMPORT,
            move |req: super::public_archive::ImportRequest| {
                let config_dir = paths.config_dir.clone();
                let ctx = ctx.clone();
                async move {
                    tokio::task::spawn_blocking(move || {
                        if let Ok(vault_bridge) =
                            ctx.try_service::<super::services::PublicArchiveVaultBridgeService>()
                        {
                            return vault_bridge.0.import_files(req);
                        }
                        super::public_archive::import_files(&config_dir, req)
                    })
                    .await
                    .map_err(|err| err.to_string())?
                }
            },
        );
    }

    // public-archive:save
    {
        let paths = Arc::clone(kernel.paths());
        let ctx = kernel.ctx().clone();
        let _ = bridge.register_typed(
            commands::PUBLIC_ARCHIVE_SAVE,
            move |req: super::public_archive::SavePublicArchiveRequest| {
                let config_dir = paths.config_dir.clone();
                let ctx = ctx.clone();
                async move {
                    let store = req
                        .store
                        .ok_or_else(|| "缺少资产库数据 store".to_string())?;
                    let (saved_path, saved_store) = tokio::task::spawn_blocking(move || {
                        if let Ok(vault_bridge) =
                            ctx.try_service::<super::services::PublicArchiveVaultBridgeService>()
                        {
                            return vault_bridge
                                .0
                                .save_store_checked(&store, req.expected_updated_at.as_deref());
                        }
                        super::public_archive::save_store_checked(
                            &config_dir,
                            &store,
                            req.expected_updated_at.as_deref(),
                        )
                    })
                    .await
                    .map_err(|err| err.to_string())??;
                    Ok::<serde_json::Value, String>(serde_json::json!({
                        "saved": true,
                        "filePath": saved_path,
                        "store": saved_store,
                    }))
                }
            },
        );
    }

    // public-archive:inspect-file
    {
        let ctx = kernel.ctx().clone();
        let _ = bridge.register_typed(
            commands::PUBLIC_ARCHIVE_INSPECT_FILE,
            move |req: super::public_archive::InspectPublicArchiveFileRequest| {
                let ctx = ctx.clone();
                async move {
                    if req.path.trim().is_empty() {
                        return Err("缺少文件路径".to_string());
                    }
                    let tracedraw = ctx.try_service::<super::services::TraceDrawService>().ok();
                    let scanner = if req.scan_template && req.template_scanner.is_some() {
                        ctx.try_service::<super::services::TemplateScanService>().ok()
                    } else {
                        None
                    };
                    Ok::<serde_json::Value, String>(
                        super::public_archive::inspect_file_with_scanner(
                            &req.path, req.scan_template, tracedraw, scanner, req.template_scanner,
                        ).await,
                    )
                }
            },
        );
    }

    // public-archive:pick-file
    {
        let _ = bridge.register_typed(
            commands::PUBLIC_ARCHIVE_PICK_FILE,
            move |req: super::public_archive::PickPublicArchiveFileRequest| async move {
                tokio::task::spawn_blocking(move || {
                    super::public_archive::pick_file(req.kind.as_deref())
                })
                .await
                .map_err(|err| err.to_string())
            },
        );
    }

    // apps:manage
    {
        let events = kernel.events().clone();
        let _ = bridge.register_typed(
            commands::APPS_MANAGE,
            move |req: super::managed_apps::ManagedAppsRequest| {
                let events = events.clone();
                async move { super::managed_apps::handle_apps_manage(&events, req).await }
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::collect_existing_quick_access;

    #[test]
    fn collect_existing_quick_access_preserves_order_and_filters_missing() {
        let root = tempfile::tempdir().expect("create tempdir");
        let desktop = root.path().join("Desktop");
        let downloads = root.path().join("Downloads");
        let missing = root.path().join("Pictures");
        std::fs::create_dir(&desktop).expect("create desktop");
        std::fs::create_dir(&downloads).expect("create downloads");

        let entries = collect_existing_quick_access([
            ("desktop", "桌面", Some(desktop.clone())),
            ("pictures", "图片", Some(missing)),
            ("downloads", "下载", Some(downloads.clone())),
        ]);

        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "desktop");
        assert_eq!(entries[0].label, "桌面");
        assert_eq!(entries[0].path, desktop.to_string_lossy());
        assert_eq!(entries[1].id, "downloads");
        assert_eq!(entries[1].label, "下载");
        assert_eq!(entries[1].path, downloads.to_string_lossy());
    }
}
