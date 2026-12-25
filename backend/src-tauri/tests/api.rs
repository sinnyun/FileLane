//! Integration tests that exercise the real HTTP server, JSON contract and CORS.

use std::time::Duration;

use filelane_backend_lib::{api::router, config::Config, state::AppState};
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use tokio::net::TcpListener;

struct TestServer {
    base_url: String,
    client: Client,
}

impl TestServer {
    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }
}

async fn spawn_server() -> TestServer {
    let config = Config::new(0);
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("test listener should bind");
    let addr = listener
        .local_addr()
        .expect("listener should have an address");
    let app = router(AppState::new(), &config.allowed_origins);

    tokio::spawn(async move {
        axum::serve(listener, app)
            .await
            .expect("test API server should run");
    });

    TestServer {
        base_url: format!("http://{addr}"),
        client: Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .expect("test HTTP client should build"),
    }
}

#[tokio::test]
async fn health_reports_service_metadata() {
    let server = spawn_server().await;

    let response = server
        .client
        .get(server.url("/api/health"))
        .send()
        .await
        .expect("health request should succeed");

    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.starts_with("application/json"))
    );

    let body: Value = response.json().await.expect("health body should be JSON");
    assert_eq!(body["status"], "ok");
    assert_eq!(body["service"], "filelane-backend");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(body["apiVersion"], "v1");
    assert!(body["uptimeSeconds"].is_u64());
}

#[tokio::test]
async fn system_reports_runtime_and_platform() {
    let server = spawn_server().await;

    let response = server
        .client
        .get(server.url("/api/system"))
        .send()
        .await
        .expect("system request should succeed");

    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = response.json().await.expect("system body should be JSON");

    assert_eq!(body["appName"], "FileLane");
    assert_eq!(body["appVersion"], env!("CARGO_PKG_VERSION"));
    assert_eq!(body["service"], "filelane-backend");
    assert_eq!(body["apiVersion"], "v1");
    assert_eq!(body["tauriVersion"], tauri::VERSION);
    assert_eq!(body["os"], std::env::consts::OS);
    assert_eq!(body["osFamily"], std::env::consts::FAMILY);
    assert_eq!(body["arch"], std::env::consts::ARCH);
    assert_eq!(
        body["pid"].as_u64(),
        Some(u64::from(std::process::id())),
        "pid should match the running test process"
    );
    assert!(body["uptimeSeconds"].is_u64());
}

#[tokio::test]
async fn echo_round_trips_unicode_message() {
    let server = spawn_server().await;
    let message = "你好，FileLane 🚀";

    let response = server
        .client
        .post(server.url("/api/echo"))
        .json(&json!({ "message": format!("  {message}  ") }))
        .send()
        .await
        .expect("echo request should succeed");

    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = response.json().await.expect("echo body should be JSON");

    assert_eq!(body["echo"], message);
    assert_eq!(body["length"], message.chars().count());
    let received_at = body["receivedAt"]
        .as_str()
        .expect("receivedAt should be a string");
    assert!(
        received_at.ends_with('Z'),
        "timestamp should be UTC: {received_at}"
    );
}

#[tokio::test]
async fn echo_enforces_message_validation_rules() {
    let server = spawn_server().await;
    let endpoint = server.url("/api/echo");

    for message in ["", "   \n\t "] {
        let response = server
            .client
            .post(&endpoint)
            .json(&json!({ "message": message }))
            .send()
            .await
            .expect("empty echo request should complete");
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body: Value = response.json().await.expect("error body should be JSON");
        assert_eq!(body["error"]["code"], "empty_message");
        assert!(body["error"]["message"].is_string());
    }

    let too_long = "a".repeat(281);
    let response = server
        .client
        .post(&endpoint)
        .json(&json!({ "message": too_long }))
        .send()
        .await
        .expect("oversized echo request should complete");
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value = response.json().await.expect("error body should be JSON");
    assert_eq!(body["error"]["code"], "message_too_long");

    let longest_valid = "好".repeat(280);
    let response = server
        .client
        .post(&endpoint)
        .json(&json!({ "message": longest_valid }))
        .send()
        .await
        .expect("maximum-length echo request should complete");
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = response.json().await.expect("echo body should be JSON");
    assert_eq!(body["length"], 280);
}

#[tokio::test]
async fn echo_rejects_malformed_payloads_with_json_errors() {
    let server = spawn_server().await;
    let endpoint = server.url("/api/echo");

    let response = server
        .client
        .post(&endpoint)
        .header("content-type", "application/json")
        .body("{ not valid json")
        .send()
        .await
        .expect("malformed request should complete");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body: Value = response.json().await.expect("error body should be JSON");
    assert_eq!(body["error"]["code"], "invalid_payload");
    assert!(body["error"]["message"].is_string());

    let response = server
        .client
        .post(&endpoint)
        .json(&json!({ "unexpected": true }))
        .send()
        .await
        .expect("unknown-field request should complete");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body: Value = response.json().await.expect("error body should be JSON");
    assert_eq!(body["error"]["code"], "invalid_payload");
}

#[tokio::test]
async fn unknown_routes_and_methods_return_json_errors() {
    let server = spawn_server().await;

    let response = server
        .client
        .get(server.url("/api/does-not-exist"))
        .send()
        .await
        .expect("unknown-route request should complete");
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body: Value = response.json().await.expect("error body should be JSON");
    assert_eq!(body["error"]["code"], "not_found");

    let response = server
        .client
        .delete(server.url("/api/echo"))
        .send()
        .await
        .expect("wrong-method request should complete");
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    let body: Value = response.json().await.expect("error body should be JSON");
    assert_eq!(body["error"]["code"], "method_not_allowed");
}

#[tokio::test]
async fn cors_allows_known_frontend_origins_only() {
    let server = spawn_server().await;

    for origin in [
        "http://localhost:5173",
        "http://tauri.localhost",
        "tauri://localhost",
    ] {
        let response = server
            .client
            .get(server.url("/api/health"))
            .header("Origin", origin)
            .send()
            .await
            .expect("CORS health request should complete");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get("access-control-allow-origin")
                .and_then(|value| value.to_str().ok()),
            Some(origin),
            "allowed origin {origin} should be echoed back"
        );
    }

    let response = server
        .client
        .request(reqwest::Method::OPTIONS, server.url("/api/echo"))
        .header("Origin", "http://tauri.localhost")
        .header("Access-Control-Request-Method", "POST")
        .header("Access-Control-Request-Headers", "content-type")
        .send()
        .await
        .expect("CORS preflight request should complete");
    assert!(
        response.status().is_success(),
        "preflight should succeed, got {}",
        response.status()
    );
    assert_eq!(
        response
            .headers()
            .get("access-control-allow-origin")
            .and_then(|value| value.to_str().ok()),
        Some("http://tauri.localhost")
    );
    assert!(
        response
            .headers()
            .get("access-control-allow-methods")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("POST"))
    );
    assert!(
        response
            .headers()
            .get("access-control-allow-headers")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.to_ascii_lowercase().contains("content-type"))
    );

    let response = server
        .client
        .get(server.url("/api/health"))
        .header("Origin", "https://evil.example")
        .send()
        .await
        .expect("disallowed-origin request should complete");
    assert!(
        response
            .headers()
            .get("access-control-allow-origin")
            .is_none(),
        "unknown origins must not receive CORS headers"
    );
}

#[test]
fn config_defaults_to_loopback_and_known_origins() {
    let config = Config::new(0);

    assert!(config.bind_addr.ip().is_loopback());
    assert_eq!(config.bind_addr.port(), 0);
    assert_eq!(config.allowed_origins.len(), 7);
    assert!(
        config
            .allowed_origins
            .iter()
            .any(|origin| origin == "tauri://localhost")
    );
}

#[tokio::test]
async fn fs_roots_returns_default_root() {
    let server = spawn_server().await;

    let response = server
        .client
        .get(server.url("/api/fs/roots"))
        .send()
        .await
        .expect("roots request should succeed");

    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = response.json().await.expect("roots body should be JSON");
    assert!(body["defaultRoot"].is_string());
    assert!(body["roots"].as_array().is_some_and(|list| !list.is_empty()));
}

fn pct_encode(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[tokio::test]
async fn fs_lifecycle_mkdir_list_preview_rename_move_search_delete() {
    let server = spawn_server().await;
    let unique = format!(
        "filelane-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time")
            .as_nanos()
    );
    let temp_root = std::env::temp_dir().join(unique);
    std::fs::create_dir_all(&temp_root).expect("create temp root");
    let root_str = temp_root.to_string_lossy().into_owned();

    // Create subfolder A and subfolder B
    let mkdir_a = server
        .client
        .post(server.url("/api/fs/mkdir"))
        .json(&json!({ "parentPath": root_str, "name": "alpha" }))
        .send()
        .await
        .expect("mkdir alpha");
    assert_eq!(mkdir_a.status(), StatusCode::OK);
    let alpha_path = mkdir_a.json::<Value>().await.expect("json")["path"]
        .as_str()
        .expect("path")
        .to_owned();

    let mkdir_b = server
        .client
        .post(server.url("/api/fs/mkdir"))
        .json(&json!({ "parentPath": root_str, "name": "beta" }))
        .send()
        .await
        .expect("mkdir beta");
    assert_eq!(mkdir_b.status(), StatusCode::OK);
    let beta_path = mkdir_b.json::<Value>().await.expect("json")["path"]
        .as_str()
        .expect("path")
        .to_owned();

    // Reject invalid folder name with separator
    let bad_mkdir = server
        .client
        .post(server.url("/api/fs/mkdir"))
        .json(&json!({ "parentPath": root_str, "name": "../escape" }))
        .send()
        .await
        .expect("bad mkdir");
    assert_eq!(bad_mkdir.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Write a sample UTF-8 file inside alpha
    let sample_file = std::path::PathBuf::from(&alpha_path).join("hello.md");
    std::fs::write(&sample_file, "# Hello FileLane\nCanvas explorer!\n").expect("write file");
    let sample_path = sample_file.to_string_lossy().into_owned();

    // List root
    let list = server
        .client
        .get(server.url(&format!("/api/fs/list?path={}", pct_encode(&root_str))))
        .send()
        .await
        .expect("list root");
    assert_eq!(list.status(), StatusCode::OK);
    let list_body: Value = list.json().await.expect("list json");
    let names: Vec<&str> = list_body["entries"]
        .as_array()
        .expect("entries")
        .iter()
        .filter_map(|e| e["name"].as_str())
        .collect();
    assert_eq!(names, vec!["alpha", "beta"]);

    // Preview text file
    let preview = server
        .client
        .get(server.url(&format!("/api/fs/preview?path={}", pct_encode(&sample_path))))
        .send()
        .await
        .expect("preview");
    assert_eq!(preview.status(), StatusCode::OK);
    let preview_body: Value = preview.json().await.expect("preview json");
    assert_eq!(preview_body["isBinary"], false);
    assert_eq!(preview_body["isImage"], false);
    assert_eq!(preview_body["lineCount"], 2);
    assert!(
        preview_body["content"]
            .as_str()
            .is_some_and(|text| text.contains("Canvas explorer!"))
    );

    // Search
    let search = server
        .client
        .get(server.url(&format!(
            "/api/fs/search?root={}&query=hello",
            pct_encode(&root_str)
        )))
        .send()
        .await
        .expect("search");
    assert_eq!(search.status(), StatusCode::OK);
    let search_body: Value = search.json().await.expect("search json");
    assert_eq!(search_body["results"].as_array().expect("results").len(), 1);

    // Rename file
    let rename = server
        .client
        .post(server.url("/api/fs/rename"))
        .json(&json!({ "path": sample_path, "newName": "renamed.md" }))
        .send()
        .await
        .expect("rename");
    assert_eq!(rename.status(), StatusCode::OK);
    let renamed_path = rename.json::<Value>().await.expect("json")["path"]
        .as_str()
        .expect("path")
        .to_owned();

    // Prevent moving alpha into itself
    let bad_move = server
        .client
        .post(server.url("/api/fs/move"))
        .json(&json!({ "sourcePath": alpha_path, "targetDir": alpha_path }))
        .send()
        .await
        .expect("bad move");
    assert_eq!(bad_move.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Move renamed file into beta
    let moved = server
        .client
        .post(server.url("/api/fs/move"))
        .json(&json!({ "sourcePath": renamed_path, "targetDir": beta_path }))
        .send()
        .await
        .expect("move");
    assert_eq!(moved.status(), StatusCode::OK);
    let moved_path = moved.json::<Value>().await.expect("json")["path"]
        .as_str()
        .expect("path")
        .to_owned();

    // Delete moved file
    let delete = server
        .client
        .post(server.url("/api/fs/delete"))
        .json(&json!({ "path": moved_path }))
        .send()
        .await
        .expect("delete");
    assert_eq!(delete.status(), StatusCode::OK);

    let _ = std::fs::remove_dir_all(&temp_root);
}
