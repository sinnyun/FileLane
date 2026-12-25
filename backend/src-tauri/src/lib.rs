//! FileLane backend: a Tauri desktop shell with an embedded Axum REST API.
//!
//! Two run modes are supported:
//!
//! - **Desktop** ([`run_desktop`]): starts the loopback API, then opens the
//!   Tauri window. In development the window loads Vite; in release it loads
//!   the built React assets from `frontend/dist`.
//! - **Headless** ([`run_headless`]): runs only the REST API. Useful for
//!   frontend-only development in a browser, CI and API testing.

pub mod api;
pub mod config;
pub mod server;
pub mod state;

use std::{
    error::Error,
    io,
    net::{SocketAddr, TcpListener as StdTcpListener},
};

use tauri::{Manager, RunEvent};
use tokio::{net::TcpListener, sync::watch};
use tracing_subscriber::EnvFilter;

use crate::{
    api::router,
    config::Config,
    server::{serve, serve_until},
    state::AppState,
};

/// Managed Tauri state used to stop the API task when the desktop app exits.
struct ServerShutdown(watch::Sender<bool>);

/// Initialise tracing once. Honours `RUST_LOG`; defaults to `info`.
pub fn init_tracing() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,filelane_backend_lib=debug"));

    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .try_init();
}

/// Run only the REST API until interrupted. No Tauri window is created.
pub fn run_headless() -> Result<(), Box<dyn Error>> {
    init_tracing();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;

    runtime.block_on(async {
        let config = Config::from_env()?;
        let listener = bind_with_context(config.bind_addr).await?;
        let local_addr = listener.local_addr()?;
        let app = router(AppState::new(), &config.allowed_origins);

        tracing::info!(address = %format!("http://{local_addr}"), "FileLane API ready (headless mode)");
        serve(listener, app).await?;
        Ok::<(), Box<dyn Error>>(())
    })?;

    Ok(())
}

/// Start the embedded API and run the Tauri desktop application.
pub fn run_desktop() -> Result<(), Box<dyn Error>> {
    init_tracing();

    let config = Config::from_env()?;
    // Bind synchronously so a busy port fails fast, before any window opens.
    let std_listener = StdTcpListener::bind(config.bind_addr).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!(
                "failed to bind API server to http://{}: {error}",
                config.bind_addr
            ),
        )
    })?;
    std_listener.set_nonblocking(true)?;
    let local_addr = std_listener.local_addr()?;
    let api = router(AppState::new(), &config.allowed_origins);
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    let tauri_app = tauri::Builder::default()
        .setup(move |app| {
            tauri::async_runtime::spawn(async move {
                let listener = match TcpListener::from_std(std_listener) {
                    Ok(listener) => listener,
                    Err(error) => {
                        tracing::error!(%error, "failed to attach the API listener to the async runtime");
                        return;
                    }
                };

                let shutdown = async move {
                    let mut rx = shutdown_rx;
                    let _ = rx.changed().await;
                };

                match serve_until(listener, api, shutdown).await {
                    Ok(()) => tracing::info!("API server stopped gracefully"),
                    Err(error) => tracing::error!(%error, "API server stopped with an error"),
                }
            });

            app.manage(ServerShutdown(shutdown_tx));
            Ok(())
        })
        .build(tauri::generate_context!())?;

    tracing::info!(address = %format!("http://{local_addr}"), "FileLane API ready (desktop mode)");

    tauri_app.run(|app_handle, event| {
        if let RunEvent::Exit = event
            && let Some(shutdown) = app_handle.try_state::<ServerShutdown>()
        {
            let _ = shutdown.0.send(true);
        }
    });

    Ok(())
}

async fn bind_with_context(addr: SocketAddr) -> io::Result<TcpListener> {
    server::bind(addr).await.map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("failed to bind API server to http://{addr}: {error}"),
        )
    })
}
