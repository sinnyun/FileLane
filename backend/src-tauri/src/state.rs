//! Shared, read-only application state.

use std::time::Instant;

/// Product name shown to the frontend.
pub const APP_NAME: &str = "FileLane";
/// Stable identifier for this backend service.
pub const SERVICE_NAME: &str = "filelane-backend";
/// Version of the HTTP/JSON contract.
pub const API_VERSION: &str = "v1";
/// Version of the Rust backend crate.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
/// Maximum accepted echo message length, measured in Unicode scalar values.
pub const ECHO_MAX_CHARS: usize = 280;

/// State shared by every request handler.
#[derive(Debug, Clone)]
pub struct AppState {
    started_at: Instant,
}

impl AppState {
    /// Create fresh state, starting the uptime clock now.
    pub fn new() -> Self {
        Self {
            started_at: Instant::now(),
        }
    }

    /// Whole seconds elapsed since the backend started.
    pub fn uptime_seconds(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}
