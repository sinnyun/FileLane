//! Wire contract between the Rust backend and the React frontend.
//!
//! Every struct serializes with camelCase keys so the JSON maps directly to
//! the TypeScript interfaces in `frontend/src/api/types.ts`.

use serde::{Deserialize, Serialize};

/// Response of `GET /api/health`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    /// Always `"ok"` while the server can answer.
    pub status: &'static str,
    /// Stable backend service identifier.
    pub service: &'static str,
    /// Backend crate version.
    pub version: &'static str,
    /// Version of the HTTP/JSON contract.
    pub api_version: &'static str,
    /// Seconds since the API server started.
    pub uptime_seconds: u64,
}

/// Response of `GET /api/system`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfoResponse {
    /// Product name.
    pub app_name: &'static str,
    /// Backend application version.
    pub app_version: &'static str,
    /// Stable backend service identifier.
    pub service: &'static str,
    /// Version of the HTTP/JSON contract.
    pub api_version: &'static str,
    /// Version of the Tauri runtime linked into this binary.
    pub tauri_version: &'static str,
    /// Operating system identifier, for example `"windows"`.
    pub os: &'static str,
    /// Operating system family: `"windows"`, `"unix"` or `"wasm"`.
    pub os_family: &'static str,
    /// Target CPU architecture, for example `"x86_64"`.
    pub arch: &'static str,
    /// Process identifier of the backend.
    pub pid: u32,
    /// Seconds since the API server started.
    pub uptime_seconds: u64,
}

/// Request body of `POST /api/echo`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EchoRequest {
    /// Message to echo back. Whitespace is trimmed; 1–280 characters after trimming.
    pub message: String,
}

/// Response of `POST /api/echo`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EchoResponse {
    /// The trimmed message.
    pub echo: String,
    /// Length of `echo` in Unicode scalar values.
    pub length: usize,
    /// UTC timestamp in RFC 3339 format.
    pub received_at: String,
}

/// Kind of quick-access filesystem root.
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RootKind {
    Workspace,
    Home,
    Desktop,
    Documents,
    Downloads,
    Drive,
}

/// A quick-access root entry returned by `GET /api/fs/roots`.
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RootEntry {
    pub id: String,
    pub label: String,
    pub path: String,
    pub kind: RootKind,
}

/// Response of `GET /api/fs/roots`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsRootsResponse {
    pub roots: Vec<RootEntry>,
    pub default_root: String,
}

/// Kind of filesystem entry.
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FsEntryKind {
    Dir,
    File,
    Symlink,
}

/// Metadata for a single file or directory.
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub kind: FsEntryKind,
    pub size: Option<u64>,
    pub extension: Option<String>,
    pub modified_at: Option<String>,
    pub is_hidden: bool,
    pub is_readonly: bool,
    pub has_children: Option<bool>,
}

/// Response of `GET /api/fs/list`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsListResponse {
    pub path: String,
    pub name: String,
    pub parent: Option<String>,
    pub entries: Vec<FsEntry>,
    pub total_count: usize,
    pub hidden_count: usize,
    pub truncated: bool,
}

/// Response of `GET /api/fs/preview`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsPreviewResponse {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub extension: Option<String>,
    pub mime_hint: String,
    pub modified_at: Option<String>,
    pub created_at: Option<String>,
    pub is_readonly: bool,
    pub is_image: bool,
    pub is_binary: bool,
    pub truncated: bool,
    pub line_count: Option<usize>,
    pub content: Option<String>,
}

/// Response of `GET /api/fs/search`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsSearchResponse {
    pub root: String,
    pub query: String,
    pub results: Vec<FsEntry>,
    pub visited: usize,
    pub truncated: bool,
}

/// Request body of `POST /api/fs/mkdir`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MkdirRequest {
    pub parent_path: String,
    pub name: String,
}

/// Request body of `POST /api/fs/rename`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenameRequest {
    pub path: String,
    pub new_name: String,
}

/// Request body of `POST /api/fs/move`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveRequest {
    pub source_path: String,
    pub target_dir: String,
}

/// Request body of `POST /api/fs/delete`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteRequest {
    pub path: String,
    #[serde(default)]
    pub recursive: bool,
}

/// Response of `POST /api/fs/delete`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResponse {
    pub deleted: bool,
    pub path: String,
}

/// Request body of `POST /api/fs/open`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenRequest {
    pub path: String,
}

/// Response of `POST /api/fs/open`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResponse {
    pub opened: bool,
    pub path: String,
}
