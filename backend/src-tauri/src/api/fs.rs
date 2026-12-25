//! Filesystem API handlers for the node-based canvas file explorer.

use std::{
    cmp::Ordering,
    collections::{HashSet, VecDeque},
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
    process::Command,
    time::SystemTime,
};

use axum::{
    Json,
    body::Body,
    extract::{Query, rejection::JsonRejection},
    http::{StatusCode, header},
    response::Response,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;

use super::{
    error::ApiError,
    models::{
        DeleteRequest, DeleteResponse, FsEntry, FsEntryKind, FsListResponse, FsPreviewResponse,
        FsRootsResponse, FsSearchResponse, MkdirRequest, MoveRequest, OpenRequest, OpenResponse,
        RenameRequest, RootEntry, RootKind,
    },
};

const DEFAULT_LIST_LIMIT: usize = 200;
const MAX_LIST_LIMIT: usize = 500;
const MAX_PREVIEW_BYTES: usize = 64 * 1024;
const MAX_RAW_BYTES: u64 = 16 * 1024 * 1024;
const DEFAULT_SEARCH_LIMIT: usize = 40;
const MAX_SEARCH_LIMIT: usize = 100;
const MAX_SEARCH_DEPTH: usize = 5;
const MAX_SEARCH_VISITED: usize = 3000;

const SKIP_SEARCH_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".cache",
    "__pycache__",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    pub path: Option<String>,
    #[serde(default)]
    pub show_hidden: bool,
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathQuery {
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub root: Option<String>,
    pub query: String,
    pub limit: Option<usize>,
    #[serde(default)]
    pub show_hidden: bool,
}

/// `GET /api/fs/roots` — quick-access directories and drives.
pub async fn roots() -> Json<FsRootsResponse> {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();

    if let Some(workspace) = detect_workspace_root() {
        push_root(
            &mut entries,
            &mut seen,
            "workspace",
            "当前工作区",
            workspace,
            RootKind::Workspace,
        );
    }

    if let Some(home) = user_home_dir() {
        let desktop = home.join("Desktop");
        if desktop.is_dir() {
            push_root(&mut entries, &mut seen, "desktop", "桌面", desktop, RootKind::Desktop);
        }
        let documents = home.join("Documents");
        if documents.is_dir() {
            push_root(
                &mut entries,
                &mut seen,
                "documents",
                "文档",
                documents,
                RootKind::Documents,
            );
        }
        let downloads = home.join("Downloads");
        if downloads.is_dir() {
            push_root(
                &mut entries,
                &mut seen,
                "downloads",
                "下载",
                downloads,
                RootKind::Downloads,
            );
        }
        push_root(&mut entries, &mut seen, "home", "主目录", home, RootKind::Home);
    }

    for drive in list_drives() {
        let label = drive_label(&drive);
        let id = format!("drive-{}", label.to_ascii_lowercase().replace([':', '\\', '/'], ""));
        push_root(&mut entries, &mut seen, &id, &label, drive, RootKind::Drive);
    }

    let default_root = entries
        .first()
        .map(|entry| entry.path.clone())
        .unwrap_or_else(|| ".".to_owned());

    Json(FsRootsResponse {
        roots: entries,
        default_root,
    })
}

/// `GET /api/fs/list` — lists direct children of a directory.
pub async fn list_dir(Query(query): Query<ListQuery>) -> Result<Json<FsListResponse>, ApiError> {
    let target = match query.path.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => resolve_existing_dir(raw)?,
        _ => resolve_existing_dir(&default_root_path())?,
    };

    let limit = query
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);

    let response = tokio::task::spawn_blocking(move || read_directory(&target, query.show_hidden, limit))
        .await
        .map_err(|error| ApiError::internal("task_failed", format!("Directory task failed: {error}")))??;

    Ok(Json(response))
}

/// `GET /api/fs/preview` — reads metadata and a safe text/image hint for a file.
pub async fn preview_file(Query(query): Query<PathQuery>) -> Result<Json<FsPreviewResponse>, ApiError> {
    let target = resolve_existing_path(query.path.trim())?;
    let response = tokio::task::spawn_blocking(move || build_preview(&target))
        .await
        .map_err(|error| ApiError::internal("task_failed", format!("Preview task failed: {error}")))??;

    Ok(Json(response))
}

/// `GET /api/fs/raw` — streams image files for preview nodes.
pub async fn raw_file(Query(query): Query<PathQuery>) -> Result<Response, ApiError> {
    let target = resolve_existing_path(query.path.trim())?;
    let (bytes, mime) = tokio::task::spawn_blocking(move || read_raw_image(&target))
        .await
        .map_err(|error| ApiError::internal("task_failed", format!("Raw file task failed: {error}")))??;

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "private, max-age=30")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "sandbox")
        .body(Body::from(bytes))
        .map_err(|error| ApiError::internal("response_error", error.to_string()))
}

/// `GET /api/fs/search` — bounded name search beneath a root directory.
pub async fn search_entries(
    Query(query): Query<SearchQuery>,
) -> Result<Json<FsSearchResponse>, ApiError> {
    let needle = query.query.trim();
    if needle.is_empty() {
        return Err(ApiError::unprocessable("empty_query", "Search query must not be empty."));
    }

    let root = match query.root.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => resolve_existing_dir(raw)?,
        _ => resolve_existing_dir(&default_root_path())?,
    };
    let needle_owned = needle.to_owned();
    let needle_lower = needle.to_lowercase();
    let limit = query
        .limit
        .unwrap_or(DEFAULT_SEARCH_LIMIT)
        .clamp(1, MAX_SEARCH_LIMIT);

    let response = tokio::task::spawn_blocking(move || {
        let mut results = Vec::new();
        let mut queue = VecDeque::new();
        queue.push_back((root.clone(), 0usize));
        let mut visited = 0usize;
        let mut truncated = false;

        while let Some((dir, depth)) = queue.pop_front() {
            if visited >= MAX_SEARCH_VISITED || results.len() >= limit {
                truncated = true;
                break;
            }

            let Ok(read_dir) = fs::read_dir(&dir) else {
                continue;
            };

            for item in read_dir.flatten() {
                if visited >= MAX_SEARCH_VISITED || results.len() >= limit {
                    truncated = true;
                    break;
                }
                visited += 1;

                let path = item.path();
                let name = item.file_name().to_string_lossy().into_owned();
                if !query.show_hidden && name.starts_with('.') {
                    continue;
                }

                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !query.show_hidden && is_hidden_entry(&name, &meta) {
                    continue;
                }

                if name.to_lowercase().contains(&needle_lower)
                    && let Ok(entry) = build_entry(&path)
                {
                    results.push(entry);
                }

                if meta.is_dir()
                    && !meta.file_type().is_symlink()
                    && depth < MAX_SEARCH_DEPTH
                    && !SKIP_SEARCH_DIRS.contains(&name.as_str())
                {
                    queue.push_back((path, depth + 1));
                }
            }
        }

        results.sort_by(compare_entries);

        FsSearchResponse {
            root: display_path(&root),
            query: needle_owned,
            results,
            visited,
            truncated,
        }
    })
    .await
    .map_err(|error| ApiError::internal("task_failed", format!("Search task failed: {error}")))?;

    Ok(Json(response))
}

/// `POST /api/fs/mkdir` — creates a new child directory.
pub async fn create_dir(
    payload: Result<Json<MkdirRequest>, JsonRejection>,
) -> Result<Json<FsEntry>, ApiError> {
    let Json(request) = payload
        .map_err(|rejection| ApiError::bad_request("invalid_payload", rejection.body_text()))?;

    let parent = resolve_existing_dir(request.parent_path.trim())?;
    let name = validate_entry_name(&request.name)?;
    let target = parent.join(&name);

    if target.exists() {
        return Err(ApiError::conflict(
            "already_exists",
            format!("An item named {name:?} already exists in this folder."),
        ));
    }

    fs::create_dir(&target).map_err(|error| map_io_error("mkdir_failed", error))?;
    let entry = build_entry(&target).map_err(|error| map_io_error("stat_failed", error))?;
    Ok(Json(entry))
}

/// `POST /api/fs/rename` — renames a file or directory within its parent folder.
pub async fn rename_entry(
    payload: Result<Json<RenameRequest>, JsonRejection>,
) -> Result<Json<FsEntry>, ApiError> {
    let Json(request) = payload
        .map_err(|rejection| ApiError::bad_request("invalid_payload", rejection.body_text()))?;

    let source = resolve_existing_path(request.path.trim())?;
    if source.parent().is_none() {
        return Err(ApiError::unprocessable(
            "cannot_rename_root",
            "Root directories cannot be renamed.",
        ));
    }
    let parent = source.parent().expect("checked non-root above");
    let new_name = validate_entry_name(&request.new_name)?;
    let destination = parent.join(&new_name);

    if destination == source {
        let entry = build_entry(&source).map_err(|error| map_io_error("stat_failed", error))?;
        return Ok(Json(entry));
    }

    if destination.exists() && !same_path_case_insensitive(&source, &destination) {
        return Err(ApiError::conflict(
            "already_exists",
            format!("An item named {new_name:?} already exists in this folder."),
        ));
    }

    fs::rename(&source, &destination).map_err(|error| map_io_error("rename_failed", error))?;
    let entry = build_entry(&destination).map_err(|error| map_io_error("stat_failed", error))?;
    Ok(Json(entry))
}

/// `POST /api/fs/move` — moves a file or directory into another directory.
pub async fn move_entry(
    payload: Result<Json<MoveRequest>, JsonRejection>,
) -> Result<Json<FsEntry>, ApiError> {
    let Json(request) = payload
        .map_err(|rejection| ApiError::bad_request("invalid_payload", rejection.body_text()))?;

    let source = resolve_existing_path(request.source_path.trim())?;
    if source.parent().is_none() {
        return Err(ApiError::unprocessable(
            "cannot_move_root",
            "Root directories cannot be moved.",
        ));
    }
    let target_dir = resolve_existing_dir(request.target_dir.trim())?;

    if target_dir.starts_with(&source) {
        return Err(ApiError::unprocessable(
            "invalid_destination",
            "Cannot move a folder into itself or one of its subfolders.",
        ));
    }

    let Some(file_name) = source.file_name() else {
        return Err(ApiError::bad_request("invalid_path", "Source path has no file name."));
    };
    let destination = target_dir.join(file_name);

    if destination == source {
        let entry = build_entry(&source).map_err(|error| map_io_error("stat_failed", error))?;
        return Ok(Json(entry));
    }

    if destination.exists() {
        return Err(ApiError::conflict(
            "already_exists",
            "An item with the same name already exists in the destination folder.",
        ));
    }

    fs::rename(&source, &destination).map_err(|error| map_io_error("move_failed", error))?;
    let entry = build_entry(&destination).map_err(|error| map_io_error("stat_failed", error))?;
    Ok(Json(entry))
}

/// `POST /api/fs/delete` — removes a file or directory.
pub async fn delete_entry(
    payload: Result<Json<DeleteRequest>, JsonRejection>,
) -> Result<Json<DeleteResponse>, ApiError> {
    let Json(request) = payload
        .map_err(|rejection| ApiError::bad_request("invalid_payload", rejection.body_text()))?;

    let target = resolve_existing_path(request.path.trim())?;
    if target.parent().is_none() {
        return Err(ApiError::unprocessable(
            "cannot_delete_root",
            "Root directories cannot be deleted.",
        ));
    }

    let meta = fs::symlink_metadata(&target).map_err(|error| map_io_error("stat_failed", error))?;
    let removed_path = display_path(&target);

    if meta.is_dir() && !meta.file_type().is_symlink() {
        if request.recursive {
            fs::remove_dir_all(&target).map_err(|error| map_io_error("delete_failed", error))?;
        } else {
            fs::remove_dir(&target).map_err(|error| map_io_error("delete_failed", error))?;
        }
    } else {
        fs::remove_file(&target).map_err(|error| map_io_error("delete_failed", error))?;
    }

    Ok(Json(DeleteResponse {
        deleted: true,
        path: removed_path,
    }))
}

/// `POST /api/fs/open` — opens a file or folder with the operating system default app.
pub async fn open_entry(
    payload: Result<Json<OpenRequest>, JsonRejection>,
) -> Result<Json<OpenResponse>, ApiError> {
    let Json(request) = payload
        .map_err(|rejection| ApiError::bad_request("invalid_payload", rejection.body_text()))?;

    let target = resolve_existing_path(request.path.trim())?;
    let path_str = display_path(&target);

    #[cfg(target_os = "windows")]
    let spawn_result = Command::new("explorer").arg(&path_str).spawn();

    #[cfg(target_os = "macos")]
    let spawn_result = Command::new("open").arg(&path_str).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let spawn_result = Command::new("xdg-open").arg(&path_str).spawn();

    spawn_result.map_err(|error| ApiError::internal("open_failed", error.to_string()))?;

    Ok(Json(OpenResponse {
        opened: true,
        path: path_str,
    }))
}

fn read_directory(target: &Path, show_hidden: bool, limit: usize) -> Result<FsListResponse, ApiError> {
    let read_dir = fs::read_dir(target).map_err(|error| map_io_error("list_failed", error))?;
    let mut entries = Vec::new();
    let mut hidden_count = 0usize;

    for item in read_dir {
        let Ok(item) = item else {
            continue;
        };
        let path = item.path();
        let Ok(entry) = build_entry(&path) else {
            continue;
        };
        if entry.is_hidden {
            hidden_count += 1;
            if !show_hidden {
                continue;
            }
        }
        entries.push(entry);
    }

    entries.sort_by(compare_entries);
    let total_count = entries.len();
    let truncated = total_count > limit;
    if truncated {
        entries.truncate(limit);
    }

    let path_string = display_path(target);
    let name = folder_display_name(target, &path_string);
    let parent = target.parent().map(display_path);

    Ok(FsListResponse {
        path: path_string,
        name,
        parent,
        entries,
        total_count,
        hidden_count,
        truncated,
    })
}

fn build_preview(target: &Path) -> Result<FsPreviewResponse, ApiError> {
    let meta = fs::metadata(target).map_err(|error| map_io_error("stat_failed", error))?;
    if meta.is_dir() {
        return Err(ApiError::unprocessable(
            "path_is_directory",
            "Directories cannot be previewed as files.",
        ));
    }

    let path_str = display_path(target);
    let name = target
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path_str.clone());
    let extension = extract_extension(target);
    let mime_hint = guess_mime(extension.as_deref()).to_owned();
    let is_image = is_image_extension(extension.as_deref());
    let size = meta.len();
    let modified_at = system_time_to_iso(meta.modified());
    let created_at = system_time_to_iso(meta.created());
    let is_readonly = meta.permissions().readonly();

    if is_image {
        return Ok(FsPreviewResponse {
            path: path_str,
            name,
            size,
            extension,
            mime_hint,
            modified_at,
            created_at,
            is_readonly,
            is_image: true,
            is_binary: false,
            truncated: size > MAX_RAW_BYTES,
            line_count: None,
            content: None,
        });
    }

    let mut file = File::open(target).map_err(|error| map_io_error("open_failed", error))?;
    let mut buffer = Vec::with_capacity(MAX_PREVIEW_BYTES.min(size as usize));
    file.by_ref()
        .take((MAX_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut buffer)
        .map_err(|error| map_io_error("read_failed", error))?;

    let truncated = buffer.len() > MAX_PREVIEW_BYTES;
    if truncated {
        buffer.truncate(MAX_PREVIEW_BYTES);
    }

    let probe_len = buffer.len().min(8192);
    if buffer[..probe_len].contains(&0) {
        return Ok(FsPreviewResponse {
            path: path_str,
            name,
            size,
            extension,
            mime_hint,
            modified_at,
            created_at,
            is_readonly,
            is_image: false,
            is_binary: true,
            truncated,
            line_count: None,
            content: None,
        });
    }

    // If we truncated mid-codepoint, trim up to 3 trailing bytes so valid UTF-8 previews cleanly.
    let text = match std::str::from_utf8(&buffer) {
        Ok(valid) => Some(valid.to_owned()),
        Err(error) if truncated && error.error_len().is_none() => {
            let valid_up_to = error.valid_up_to();
            std::str::from_utf8(&buffer[..valid_up_to])
                .ok()
                .map(str::to_owned)
        }
        Err(_) => None,
    };

    match text {
        Some(content) => {
            let line_count = Some(content.lines().count());
            Ok(FsPreviewResponse {
                path: path_str,
                name,
                size,
                extension,
                mime_hint,
                modified_at,
                created_at,
                is_readonly,
                is_image: false,
                is_binary: false,
                truncated,
                line_count,
                content: Some(content),
            })
        }
        None => Ok(FsPreviewResponse {
            path: path_str,
            name,
            size,
            extension,
            mime_hint,
            modified_at,
            created_at,
            is_readonly,
            is_image: false,
            is_binary: true,
            truncated,
            line_count: None,
            content: None,
        }),
    }
}

fn read_raw_image(target: &Path) -> Result<(Vec<u8>, &'static str), ApiError> {
    let meta = fs::metadata(target).map_err(|error| map_io_error("stat_failed", error))?;
    if meta.is_dir() {
        return Err(ApiError::unprocessable("path_is_directory", "Path is a directory."));
    }
    let ext = extract_extension(target);
    if !is_image_extension(ext.as_deref()) {
        return Err(ApiError::unprocessable(
            "unsupported_media_type",
            "Only image files are served via /api/fs/raw.",
        ));
    }
    if meta.len() > MAX_RAW_BYTES {
        return Err(ApiError::unprocessable(
            "file_too_large",
            "Image exceeds the 16 MB inline preview limit.",
        ));
    }

    let bytes = fs::read(target).map_err(|error| map_io_error("read_failed", error))?;
    Ok((bytes, guess_mime(ext.as_deref())))
}

fn build_entry(path: &Path) -> io::Result<FsEntry> {
    let symlink_meta = fs::symlink_metadata(path)?;
    let is_symlink = symlink_meta.file_type().is_symlink();
    let effective_meta = if is_symlink {
        fs::metadata(path).unwrap_or_else(|_| symlink_meta.clone())
    } else {
        symlink_meta.clone()
    };

    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| display_path(path));
    let is_dir = effective_meta.is_dir();
    let kind = if is_dir {
        FsEntryKind::Dir
    } else if is_symlink {
        FsEntryKind::Symlink
    } else {
        FsEntryKind::File
    };
    let extension = if is_dir { None } else { extract_extension(path) };
    let has_children = if is_dir {
        Some(fs::read_dir(path).ok().and_then(|mut it| it.next()).is_some())
    } else {
        None
    };

    Ok(FsEntry {
        path: display_path(path),
        is_hidden: is_hidden_entry(&name, &symlink_meta),
        is_readonly: effective_meta.permissions().readonly(),
        size: if is_dir { None } else { Some(effective_meta.len()) },
        extension,
        modified_at: system_time_to_iso(effective_meta.modified()),
        has_children,
        kind,
        name,
    })
}

fn compare_entries(left: &FsEntry, right: &FsEntry) -> Ordering {
    let left_is_dir = left.kind == FsEntryKind::Dir;
    let right_is_dir = right.kind == FsEntryKind::Dir;
    match (left_is_dir, right_is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => left
            .name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.name.cmp(&right.name)),
    }
}

fn resolve_existing_path(raw: &str) -> Result<PathBuf, ApiError> {
    if raw.is_empty() {
        return Err(ApiError::bad_request("invalid_path", "Path must not be empty."));
    }
    if raw.contains('\0') {
        return Err(ApiError::bad_request("invalid_path", "Path contains invalid characters."));
    }

    let path = PathBuf::from(raw);
    if !path.exists() {
        return Err(ApiError::missing(
            "path_not_found",
            format!("Path does not exist: {raw}"),
        ));
    }

    fs::canonicalize(&path).map_err(|error| map_io_error("invalid_path", error))
}

fn resolve_existing_dir(raw: &str) -> Result<PathBuf, ApiError> {
    let path = resolve_existing_path(raw)?;
    if !path.is_dir() {
        return Err(ApiError::unprocessable(
            "not_a_directory",
            format!("Path is not a directory: {}", display_path(&path)),
        ));
    }
    Ok(path)
}

fn validate_entry_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(ApiError::unprocessable("invalid_name", "Name must not be empty."));
    }
    if name == "." || name == ".." {
        return Err(ApiError::unprocessable(
            "invalid_name",
            "Name cannot be '.' or '..'.",
        ));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(ApiError::unprocessable(
            "invalid_name",
            "Name cannot contain path separators.",
        ));
    }
    #[cfg(windows)]
    {
        if name
            .chars()
            .any(|ch| matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        {
            return Err(ApiError::unprocessable(
                "invalid_name",
                "Name contains characters forbidden on Windows.",
            ));
        }
        if name.ends_with('.') || name.ends_with(' ') {
            return Err(ApiError::unprocessable(
                "invalid_name",
                "Name cannot end with a dot or space on Windows.",
            ));
        }
    }
    Ok(name.to_owned())
}

fn map_io_error(code: &'static str, error: io::Error) -> ApiError {
    match error.kind() {
        io::ErrorKind::NotFound => ApiError::missing("path_not_found", error.to_string()),
        io::ErrorKind::PermissionDenied => ApiError::forbidden("permission_denied", error.to_string()),
        io::ErrorKind::AlreadyExists => ApiError::conflict("already_exists", error.to_string()),
        _ => ApiError::internal(code, error.to_string()),
    }
}

fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{stripped}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_owned()
    } else {
        raw.into_owned()
    }
}

fn folder_display_name(path: &Path, full_path: &str) -> String {
    match path.file_name() {
        Some(name) if !name.is_empty() => name.to_string_lossy().into_owned(),
        _ => full_path.to_owned(),
    }
}

fn extract_extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
}

fn system_time_to_iso(time: io::Result<SystemTime>) -> Option<String> {
    let Ok(time) = time else {
        return None;
    };
    let dt: DateTime<Utc> = time.into();
    Some(dt.to_rfc3339_opts(SecondsFormat::Millis, true))
}

fn is_hidden_entry(name: &str, metadata: &fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
            return true;
        }
    }
    let _ = metadata;
    false
}

fn same_path_case_insensitive(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        display_path(left).eq_ignore_ascii_case(&display_path(right))
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn push_root(
    roots: &mut Vec<RootEntry>,
    seen: &mut HashSet<String>,
    id: &str,
    label: &str,
    path: PathBuf,
    kind: RootKind,
) {
    let canonical = fs::canonicalize(&path).unwrap_or(path);
    let rendered = display_path(&canonical);
    let key = if cfg!(windows) {
        rendered.to_lowercase()
    } else {
        rendered.clone()
    };
    if seen.insert(key) {
        roots.push(RootEntry {
            id: id.to_owned(),
            label: label.to_owned(),
            path: rendered,
            kind,
        });
    }
}

fn detect_workspace_root() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    // If launched from `backend/src-tauri`, climb back to the repo root when recognizable.
    if cwd.ends_with(Path::new("backend").join("src-tauri"))
        && let Some(grandparent) = cwd.parent().and_then(Path::parent)
        && grandparent.join("package.json").is_file()
    {
        return Some(grandparent.to_path_buf());
    }
    Some(cwd)
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn default_root_path() -> String {
    detect_workspace_root()
        .or_else(user_home_dir)
        .map(|path| display_path(&path))
        .unwrap_or_else(|| ".".to_owned())
}

fn list_drives() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        unsafe extern "system" {
            fn GetLogicalDrives() -> u32;
        }
        // SAFETY: `GetLogicalDrives` takes no arguments and returns a bitmask of drive letters.
        let mask = unsafe { GetLogicalDrives() };
        let mut drives = Vec::new();
        for index in 0..26u8 {
            if mask & (1u32 << index) != 0 {
                let letter = (b'A' + index) as char;
                drives.push(PathBuf::from(format!("{letter}:\\")));
            }
        }
        drives
    }
    #[cfg(not(windows))]
    {
        vec![PathBuf::from("/")]
    }
}

fn drive_label(path: &Path) -> String {
    #[cfg(windows)]
    {
        for component in path.components() {
            if let Component::Prefix(prefix) = component {
                let label = prefix.as_os_str().to_string_lossy();
                return format!("磁盘 {label}");
            }
        }
        display_path(path)
    }
    #[cfg(not(windows))]
    {
        let _ = Component::RootDir;
        display_path(path)
    }
}

fn is_image_extension(ext: Option<&str>) -> bool {
    matches!(
        ext,
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "ico" | "bmp" | "avif")
    )
}

fn guess_mime(ext: Option<&str>) -> &'static str {
    match ext {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("bmp") => "image/bmp",
        Some("avif") => "image/avif",
        Some("json") => "application/json",
        Some("md" | "markdown") => "text/markdown",
        Some("html" | "htm") => "text/html",
        Some("css") => "text/css",
        Some("js" | "mjs" | "cjs") => "text/javascript",
        Some("ts" | "mts" | "cts" | "tsx" | "jsx") => "text/typescript",
        Some("rs") => "text/x-rust",
        Some("toml") => "text/x-toml",
        Some("yaml" | "yml") => "text/yaml",
        Some("xml") => "application/xml",
        Some("txt" | "log" | "env") => "text/plain",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}
