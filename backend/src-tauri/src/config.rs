//! Runtime configuration for the embedded FileLane API server.

use std::{
    env::VarError,
    fmt,
    net::{Ipv4Addr, SocketAddr},
};

use axum::http::HeaderValue;

/// Default loopback port. The production frontend and the Tauri CSP are built
/// against this value, so override it only together with those two settings.
pub const DEFAULT_API_PORT: u16 = 47_821;

/// Environment variable that overrides [`DEFAULT_API_PORT`].
pub const API_PORT_ENV: &str = "FILELANE_API_PORT";

/// Origins allowed to call the loopback API from a browser or webview.
///
/// - `5173`: Vite dev server (browser and `tauri dev`)
/// - `4173`: Vite preview server
/// - `tauri.localhost`: packaged Tauri webview on Windows
/// - `tauri://localhost`: packaged Tauri webview on macOS and Linux
pub const DEFAULT_ALLOWED_ORIGINS: &[&str] = &[
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
];

/// Invalid backend configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError(String);

impl fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

/// Validated configuration for the API server.
#[derive(Debug, Clone)]
pub struct Config {
    /// Loopback port the API listens on. `0` asks the OS for a free port,
    /// which is convenient in tests.
    pub port: u16,
    /// Address the API binds to. Always loopback.
    pub bind_addr: SocketAddr,
    /// Browser origins that receive CORS headers.
    pub allowed_origins: Vec<HeaderValue>,
}

impl Config {
    /// Build a configuration for the given port, using the default origins.
    pub fn new(port: u16) -> Self {
        let allowed_origins = DEFAULT_ALLOWED_ORIGINS
            .iter()
            .map(|origin| {
                HeaderValue::from_str(origin).expect("default CORS origins must be valid headers")
            })
            .collect();

        Self {
            port,
            bind_addr: SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            allowed_origins,
        }
    }

    /// Read the configuration from the environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        let port = match std::env::var(API_PORT_ENV) {
            Ok(raw) => {
                let port = raw.trim().parse::<u16>().map_err(|_| {
                    ConfigError(format!(
                        "{API_PORT_ENV} must be a TCP port between 1 and 65535, got {raw:?}"
                    ))
                })?;
                if port == 0 {
                    return Err(ConfigError(format!(
                        "{API_PORT_ENV} must be between 1 and 65535, got 0"
                    )));
                }
                port
            }
            Err(VarError::NotPresent) => DEFAULT_API_PORT,
            Err(VarError::NotUnicode(_)) => {
                return Err(ConfigError(format!(
                    "{API_PORT_ENV} contains invalid UTF-8"
                )));
            }
        };

        Ok(Self::new(port))
    }
}

impl Default for Config {
    fn default() -> Self {
        Self::new(DEFAULT_API_PORT)
    }
}
