//! Request handlers for the public API.

use axum::{
    Json,
    extract::{OriginalUri, State, rejection::JsonRejection},
    http::Method,
};
use chrono::{SecondsFormat, Utc};

use super::{
    error::ApiError,
    models::{EchoRequest, EchoResponse, HealthResponse, SystemInfoResponse},
};
use crate::state::{API_VERSION, APP_NAME, APP_VERSION, AppState, ECHO_MAX_CHARS, SERVICE_NAME};

/// `GET /api/health` — liveness, version and uptime.
pub async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: SERVICE_NAME,
        version: APP_VERSION,
        api_version: API_VERSION,
        uptime_seconds: state.uptime_seconds(),
    })
}

/// `GET /api/system` — runtime, platform and Tauri details.
pub async fn system_info(State(state): State<AppState>) -> Json<SystemInfoResponse> {
    Json(SystemInfoResponse {
        app_name: APP_NAME,
        app_version: APP_VERSION,
        service: SERVICE_NAME,
        api_version: API_VERSION,
        tauri_version: tauri::VERSION,
        os: std::env::consts::OS,
        os_family: std::env::consts::FAMILY,
        arch: std::env::consts::ARCH,
        pid: std::process::id(),
        uptime_seconds: state.uptime_seconds(),
    })
}

/// `POST /api/echo` — validates a message and sends it back with metadata.
pub async fn echo(
    payload: Result<Json<EchoRequest>, JsonRejection>,
) -> Result<Json<EchoResponse>, ApiError> {
    let Json(request) = payload
        .map_err(|rejection| ApiError::bad_request("invalid_payload", rejection.body_text()))?;

    let message = request.message.trim();
    if message.is_empty() {
        return Err(ApiError::unprocessable(
            "empty_message",
            "Message must not be empty.",
        ));
    }

    let length = message.chars().count();
    if length > ECHO_MAX_CHARS {
        return Err(ApiError::unprocessable(
            "message_too_long",
            format!("Message must be at most {ECHO_MAX_CHARS} characters, got {length}."),
        ));
    }

    Ok(Json(EchoResponse {
        echo: message.to_owned(),
        length,
        received_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
    }))
}

/// Fallback for routes that do not exist.
pub async fn not_found(method: Method, OriginalUri(uri): OriginalUri) -> ApiError {
    ApiError::not_found(method.as_str(), uri.path())
}

/// Fallback for routes called with an unsupported HTTP method.
pub async fn method_not_allowed(method: Method, OriginalUri(uri): OriginalUri) -> ApiError {
    ApiError::method_not_allowed(method.as_str(), uri.path())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn echo_trims_and_counts_unicode_scalar_values() {
        let Json(response) = echo(Ok(Json(EchoRequest {
            message: "  你好，FileLane  ".to_owned(),
        })))
        .await
        .expect("valid echo request should succeed");

        assert_eq!(response.echo, "你好，FileLane");
        assert_eq!(response.length, "你好，FileLane".chars().count());
        assert!(response.received_at.ends_with('Z'));
    }
}
