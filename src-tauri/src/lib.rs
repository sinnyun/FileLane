pub mod core;
pub mod shared;

#[cfg(any(
    feature = "plugin-fs-indexer",
    feature = "plugin-fs-watcher",
    feature = "plugin-thumb-generator",
    feature = "plugin-archive-vfs",
    feature = "plugin-project-intelligence",
    feature = "plugin-project-library",
    feature = "plugin-tracedraw-bridge",
    feature = "plugin-review-pdf",
    feature = "plugin-order-pack",
    feature = "plugin-asset-vault",
    feature = "plugin-extension-host"
))]
pub mod plugins;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};

use crate::core::{
    BackendKernel, EventSink, NoopQuickAccessProvider, NoopQuickLookController,
    TauriQuickAccessProvider, TauriQuickLookController, register_host_commands,
};
use crate::shared::protocol::{IpcPushEnvelope, events};

struct TauriEventSink {
    app: AppHandle,
}

impl EventSink for TauriEventSink {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        let envelope = IpcPushEnvelope {
            event: event.to_string(),
            payload,
        };
        if let Err(err) = self.app.emit(events::IPC_PUSH, envelope) {
            tracing::warn!(event = %event, error = %err, "failed to emit ipc:push event");
        }
    }
}

/// Register built-in backend plugin factories gated by Cargo features.
pub fn register_builtin_plugins(kernel: &BackendKernel) {
    let _ = kernel;

    #[cfg(feature = "plugin-fs-indexer")]
    kernel.register_plugin_factory(
        "fs_indexer",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::fs_indexer::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-fs-watcher")]
    kernel.register_plugin_factory(
        "fs_watcher",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::fs_watcher::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-archive-vfs")]
    kernel.register_plugin_factory(
        "archive_vfs",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::archive_vfs::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-thumb-generator")]
    kernel.register_plugin_factory(
        "thumb_generator",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::thumb_generator::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-project-intelligence")]
    kernel.register_plugin_factory(
        "project_intelligence",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::project_intelligence::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-project-library")]
    kernel.register_plugin_factory(
        "project_library",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::project_library::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-tracedraw-bridge")]
    kernel.register_plugin_factory(
        "tracedraw_bridge",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::tracedraw_bridge::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-review-pdf")]
    kernel.register_plugin_factory(
        "review_pdf",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::review_pdf::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-order-pack")]
    kernel.register_plugin_factory(
        "order_pack",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::order_pack::spawn(&ctx).await })
        }),
    );

    #[cfg(feature = "plugin-asset-vault")]
    kernel.register_plugin_factory(
        "asset_vault",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::asset_vault::spawn(&ctx).await })
        }),
    );
    #[cfg(feature = "plugin-extension-host")]
    kernel.register_plugin_factory(
        "extension_host",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move { crate::plugins::extension_host::spawn(&ctx).await })
        }),
    );
}

/// Build a headless backend kernel without launching a Tauri window.
/// Used by integration tests and CLI harnesses.
pub async fn build_headless_kernel(
    cache_dir: PathBuf,
    config_dir: PathBuf,
) -> Result<Arc<BackendKernel>, String> {
    let kernel = Arc::new(BackendKernel::new(cache_dir, config_dir)?);
    register_builtin_plugins(&kernel);
    register_host_commands(
        Arc::clone(&kernel),
        Arc::new(NoopQuickLookController),
        Arc::new(NoopQuickAccessProvider),
    );
    kernel.boot_configured_plugins().await?;
    Ok(kernel)
}

/// Single dynamic Tauri IPC entrypoint routed through the `cordis-rs`
/// [`BridgeRegistry`]. Executes asynchronously without blocking the UI loop.
#[tauri::command]
async fn ipc_invoke(
    state: tauri::State<'_, Arc<BackendKernel>>,
    command: String,
    payload: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    state
        .bridge()
        .invoke(&command, payload.unwrap_or(serde_json::Value::Null))
        .await
}

fn init_tracing() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();
}

/// Check whether FileLane was launched as an elevated helper subcommand
/// (e.g. `--elevated-ntfs-lock <manifest.json> <result.json>`) and run it before
/// initializing Tauri/WebView2.
pub fn try_run_elevated_helper() -> Option<i32> {
    // Internal helper arguments are never interpreted as a normal app launch,
    // even when malformed or when the project-library feature is absent.
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).is_some_and(|a| a == "--elevated-ntfs-lock") && args.len() != 4 {
        return Some(2);
    }
    #[cfg(not(all(windows, feature = "plugin-project-library")))]
    if args.get(1).is_some_and(|a| a == "--elevated-ntfs-lock") {
        return Some(2);
    }
    #[cfg(all(windows, feature = "plugin-project-library"))]
    {
        return plugins::project_library::archive::lock::try_run_elevated_cli();
    }
    #[cfg(not(all(windows, feature = "plugin-project-library")))]
    {
        None
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let Some(admin_mode) = core::admin_mode::AdminMode::startup(context.config()) else {
        return;
    };
    init_tracing();

    #[cfg(windows)]
    let _drop_apartment = core::file_drop::initialize();
    let builder = tauri::Builder::default()
        .on_page_load(|_view, _load| {
            #[cfg(windows)]
            if _view.label() == "main" && matches!(_load.event(), tauri::webview::PageLoadEvent::Finished) {
                let app = _view.app_handle().clone();
                let _ = _view.with_webview(move |webview| {
                    if let Some(window) = app.get_webview_window("main")
                        && let Ok(hwnd) = window.hwnd()
                    {
                        let mut pid = 0;
                        let _ = unsafe { webview.controller().CoreWebView2()
                            .and_then(|core| core.BrowserProcessId(&mut pid)) };
                        core::file_drop::watch(hwnd, pid, app);
                    }
                });
            }
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("thumb", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let uri = request.uri().clone();
            tauri::async_runtime::spawn(async move {
                let path = uri.path().trim_start_matches('/');
                let mut parts = path.splitn(2, '/');
                let vault_id = parts.next().unwrap_or_default().to_string();
                let entry_id = parts.next().unwrap_or_default().to_string();
                let width: u32 = uri
                    .query()
                    .and_then(|q| {
                        q.split('&').find_map(|pair| {
                            let (k, v) = pair.split_once('=')?;
                            if k == "w" { v.parse::<u32>().ok() } else { None }
                        })
                    })
                    .unwrap_or(320)
                    .clamp(32, 1024);

                let not_found = || {
                    tauri::http::Response::builder()
                        .status(404)
                        .header("Cache-Control", "no-store")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Vec::new())
                        .unwrap()
                };

                if vault_id.is_empty() || entry_id.is_empty() {
                    responder.respond(not_found());
                    return;
                }

                let resolver = app
                    .try_state::<Arc<BackendKernel>>()
                    .and_then(|k| {
                        k.ctx()
                            .try_service::<core::services::AssetThumbResolverService>()
                            .ok()
                    });
                let Some(resolver) = resolver else {
                    responder.respond(not_found());
                    return;
                };

                let vault_id_dec = percent_encoding::percent_decode_str(&vault_id)
                    .decode_utf8_lossy()
                    .into_owned();
                let entry_id_dec = percent_encoding::percent_decode_str(&entry_id)
                    .decode_utf8_lossy()
                    .into_owned();

                match resolver
                    .0
                    .resolve_thumb_webp(&vault_id_dec, &entry_id_dec, width)
                    .await
                {
                    Ok(bytes) => {
                        let resp = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", "image/webp")
                            .header("Cache-Control", "public, max-age=31536000, immutable")
                            .header("Access-Control-Allow-Origin", "*")
                            .body(bytes)
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(_) => responder.respond(not_found()),
                }
            });
        })
        .register_asynchronous_uri_scheme_protocol("model", |ctx, request, responder| {
            #[cfg(feature = "plugin-extension-host")]
            {
                let app = ctx.app_handle().clone();
                // Wry WebView2 maps each custom scheme to its own http(s)://<scheme>.localhost
                // origin, and forwards the browser's Origin header unchanged.
                // Permit only this app's production origin or its exact configured dev origin.
                let dev_origin = if cfg!(debug_assertions) {
                    app.config().build.dev_url.as_ref().map(|url| url.origin().ascii_serialization())
                } else {
                    None
                };
                let valid_origin = |origin: &str| {
                    matches!(origin, "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost")
                        || dev_origin.as_deref() == Some(origin)
                };
                let origin = request.headers().get("Origin").and_then(|v| v.to_str().ok()).filter(|v| valid_origin(v)).map(str::to_owned);
                let token=request.uri().path().strip_prefix('/').unwrap_or("").to_owned();
                let valid=request.method()==tauri::http::Method::GET && request.uri().query().is_none() && origin.is_some();
                tauri::async_runtime::spawn(async move {
                    let mut response=tauri::http::Response::builder().header("Cache-Control","no-store");
                    if let Some(origin)=origin { response=response.header("Access-Control-Allow-Origin",origin).header("Vary","Origin"); }
                    let bytes=if valid {
                        let cache=app.try_state::<Arc<BackendKernel>>().map(|k| k.paths().cache_dir.clone());
                        if let Some(cache)=cache {
                            tauri::async_runtime::spawn_blocking(move|| crate::plugins::extension_host::serve_cache(&cache,&token))
                                .await.ok().and_then(Result::ok)
                        } else {None}
                    } else {None};
                    let (code,body)=bytes.map_or((404,Vec::new()),|bytes|(200,bytes));
                    responder.respond(response.status(code).header("Content-Type","application/octet-stream")
                        .header("X-Content-Type-Options","nosniff").header("Content-Length",body.len().to_string()).body(body).unwrap());
                });
            }
            #[cfg(not(feature = "plugin-extension-host"))]
            {
                let _=(ctx,request);
                responder.respond(tauri::http::Response::builder().status(404).body(Vec::new()).unwrap());
            }
        })
        .setup(move |app| {
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("filelane-cache"));
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("filelane-config"));

            #[cfg(windows)]
            {
                rf_win::fastcopy::set_journal_dir(config_dir.join("transfers"));
                if let Some(handle) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()) {
                    core::file_tools::set_window(handle.0 as isize);
                    core::file_drag::initialize(handle.0 as isize);
                }
            }
            let kernel = Arc::new(
                BackendKernel::new(cache_dir, config_dir)
                    .map_err(|err| Box::new(std::io::Error::other(err)))?,
            );

            kernel.set_event_sink(Arc::new(TauriEventSink {
                app: app.handle().clone(),
            }));

            register_builtin_plugins(&kernel);
            register_host_commands(
                Arc::clone(&kernel),
                Arc::new(TauriQuickLookController::new(app.handle().clone())),
                Arc::new(TauriQuickAccessProvider::new(app.handle().clone())),
            );

            admin_mode.clone().register(&kernel);
            let boot_kernel = Arc::clone(&kernel);
            tauri::async_runtime::spawn(async move {
                if let Err(err) = boot_kernel.boot_configured_plugins().await {
                    tracing::error!(error = %err, "failed to boot configured backend plugins");
                }
            });

            app.manage(kernel);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![ipc_invoke]);

    let app = match builder.build(context) {
        Ok(app) => app,
        Err(err) => {
            tracing::error!(error = %err, "error while building FileLane Tauri application");
            return;
        }
    };

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            crate::core::managed_apps::close_managed_launches_on_exit();
            crate::core::shell_menu::flush_clipboard_on_exit();
            if let Some(kernel) = app_handle.try_state::<Arc<BackendKernel>>() {
                let k = Arc::clone(kernel.inner());
                tauri::async_runtime::block_on(async move {
                    k.shutdown().await;
                });
            }
            #[cfg(windows)]
            rf_win::look::pdf::end_process_after_use(0);
        }
    });
}
