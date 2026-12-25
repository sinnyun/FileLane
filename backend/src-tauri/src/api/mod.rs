//! HTTP/JSON API exposed by the Tauri backend.
//!
//! The frontend depends only on this module's wire contract, never on Tauri
//! commands or IPC. See `models` for request and response shapes.

pub mod error;
pub mod fs;
pub mod handlers;
pub mod models;

use std::time::Duration;

use axum::{
    Router,
    http::{HeaderValue, Method, header},
    routing::{get, post},
};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    trace::TraceLayer,
};

use crate::state::AppState;

/// Build the complete API router.
///
/// `allowed_origins` must contain at least one valid origin header value.
pub fn router(state: AppState, allowed_origins: &[HeaderValue]) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed_origins.to_vec()))
        .allow_methods([Method::GET, Method::POST])
        .allow_headers([header::ACCEPT, header::CONTENT_TYPE])
        .max_age(Duration::from_secs(600));

    Router::new()
        .route("/api/health", get(handlers::health))
        .route("/api/system", get(handlers::system_info))
        .route("/api/echo", post(handlers::echo))
        .route("/api/fs/roots", get(fs::roots))
        .route("/api/fs/list", get(fs::list_dir))
        .route("/api/fs/preview", get(fs::preview_file))
        .route("/api/fs/raw", get(fs::raw_file))
        .route("/api/fs/search", get(fs::search_entries))
        .route("/api/fs/mkdir", post(fs::create_dir))
        .route("/api/fs/rename", post(fs::rename_entry))
        .route("/api/fs/move", post(fs::move_entry))
        .route("/api/fs/delete", post(fs::delete_entry))
        .route("/api/fs/open", post(fs::open_entry))
        .fallback(handlers::not_found)
        .method_not_allowed_fallback(handlers::method_not_allowed)
        .with_state(state)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
}
