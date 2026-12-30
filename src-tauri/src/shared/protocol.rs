use serde::{Deserialize, Serialize};

use crate::shared::domain::{
    ArchiveEntry, CanvasItem, FolderRule, FsChangeEvent, IndexedEntrySummary,
    IntelligenceSnapshot, PluginsConfigFile, ProjectIntelligenceConfig, ThumbReadyItem,
    ThumbTaskDescriptor, WorkspaceDocument,
};

pub mod commands {
    pub const HOST_GET_INFO: &str = "host:get-info";
    pub const HOST_GET_ADMIN_MODE: &str = "host:get-admin-mode";
    pub const HOST_SET_ADMIN_MODE: &str = "host:set-admin-mode";
    pub const HOST_FILE_IDENTITIES: &str = "host:file-identities";
    pub const HOST_OPEN_WORKSPACE: &str = "host:open-workspace";
    pub const HOST_SAVE_WORKSPACE: &str = "host:save-workspace";
    pub const HOST_READ_PLUGINS_CONFIG: &str = "host:read-plugins-config";
    pub const HOST_WRITE_PLUGINS_CONFIG: &str = "host:write-plugins-config";
    pub const HOST_SET_BACKEND_PLUGIN: &str = "host:set-backend-plugin";
    pub const HOST_SYSTEM_QUICKLOOK: &str = "host:system-quicklook";
    pub const HOST_OPEN_QUICKLOOK: &str = "host:open-quicklook";
    pub const HOST_GET_QUICKLOOK: &str = "host:get-quicklook";
    pub const HOST_CLOSE_QUICKLOOK: &str = "host:close-quicklook";
    pub const HOST_PICK_DIRECTORY: &str = "host:pick-directory";
    pub const HOST_LIST_QUICK_ACCESS: &str = "host:list-quick-access";
    pub const APPS_MANAGE: &str = "apps:manage";

    pub const FS_SCAN_DIRECTORY: &str = "fs:scan-directory";
    pub const FS_CANCEL_SCAN: &str = "fs:cancel-scan";
    pub const FS_WINDOWS_SEARCH: &str = "fs:windows-search";
    pub const FS_QUERY_INDEX: &str = "fs:query-index";
    pub const FS_LIST_CHILDREN: &str = "fs:list-children";
    pub const FS_LIST_DRIVES: &str = "fs:list-drives";
    pub const FS_WATCH_DIRECTORY: &str = "fs:watch-directory";
    pub const FS_UNWATCH_DIRECTORY: &str = "fs:unwatch-directory";
    pub const FS_DRAG: &str = "fs:drag";
    pub const FS_TOOLS: &str = "fs:tools";
    pub const FS_COPY_ENTRY: &str = "fs:copy-entry";
    pub const FS_MOVE_ENTRY: &str = "fs:move-entry";
    pub const FS_RENAME_ENTRY: &str = "fs:rename-entry";
    pub const FS_CREATE_DIR: &str = "fs:create-dir";
    pub const FS_DELETE_ENTRY: &str = "fs:delete-entry";
    pub const FS_REMOVE_EMPTY_DIR: &str = "fs:remove-empty-dir";
    pub const FS_REVEAL_ENTRY: &str = "fs:reveal-entry";
    pub const FS_OPEN_ENTRY: &str = "fs:open-entry";
    pub const FS_CLIPBOARD_SET: &str = "fs:clipboard-set";
    pub const FS_CLIPBOARD_GET: &str = "fs:clipboard-get";
    pub const FS_CLIPBOARD_HAS_FILES: &str = "fs:clipboard-has-files";

    pub const SHELL_BUILD_MENU: &str = "shell:build-menu";
    pub const SHELL_FILL_DEFERRED: &str = "shell:fill-deferred";
    pub const SHELL_INVOKE_MENU: &str = "shell:invoke-menu";
    pub const SHELL_RELEASE_MENU: &str = "shell:release-menu";
    pub const SHELL_SHOW_NATIVE_MENU: &str = "shell:show-native-menu";
    pub const SHELL_LIST_OPEN_WITH: &str = "shell:list-open-with";
    pub const SHELL_INVOKE_OPEN_WITH: &str = "shell:invoke-open-with";
    pub const SHELL_INVOKE_VERB: &str = "shell:invoke-verb";

    pub const THUMB_SET_PRIORITY_VIEWPORT: &str = "thumb:set-priority-viewport";
    pub const THUMB_REQUEST_BATCH: &str = "thumb:request-batch";
    pub const THUMB_CACHE: &str = "thumb:cache";
    pub const THUMB_SET_PROJECT_ROOT: &str = "thumb:set-project-root";

    pub const ARCHIVE_LIST_ENTRIES: &str = "archive:list-entries";

    pub const INTEL_ANALYZE_PROJECT: &str = "intel:analyze-project";
    pub const INTEL_GET_SNAPSHOT: &str = "intel:get-snapshot";
    pub const INTEL_SET_CONFIG: &str = "intel:set-config";
    pub const INTEL_GET_DEFAULT_RULES: &str = "intel:get-default-rules";
    pub const INTEL_SET_DEFAULT_RULES: &str = "intel:set-default-rules";

    pub const LIBRARY_SCAN: &str = "library:scan";
    pub const LIBRARY_EXTRACT: &str = "library:extract";
    pub const LIBRARY_ARCHIVE: &str = "library:archive";
    pub const LIBRARY_DRAG: &str = "library:drag";
    pub const LIBRARY_EAGLE: &str = "library:eagle";
    pub const LIBRARY_TOOLS: &str = "library:tools";
    pub const LIBRARY_PROGRESS: &str = "library:progress";
    pub const LIBRARY_PROGRESS_SNAPSHOT: &str = "library:progress-snapshot";

    pub const TRACEDRAW_TOOLS: &str = "tracedraw:tools";
    pub const TRACEDRAW_PING: &str = "tracedraw:ping";
    pub const TRACEDRAW_INSPECT: &str = "tracedraw:inspect";
    pub const TRACEDRAW_RUN_SCRIPT: &str = "tracedraw:run-script";
    pub const TRACEDRAW_EXPORT: &str = "tracedraw:export";
    pub const TRACEDRAW_PREVIEW_LAYOUT: &str = "tracedraw:preview-layout";
    pub const TRACEDRAW_BATCH_GENERATE: &str = "tracedraw:batch-generate";

    pub const PUBLIC_ARCHIVE_LOAD: &str = "public-archive:load";
    pub const PUBLIC_ARCHIVE_SET_DIRECTORY: &str = "public-archive:set-directory";
    pub const PUBLIC_ARCHIVE_IMPORT: &str = "public-archive:import";
    pub const PUBLIC_ARCHIVE_SAVE: &str = "public-archive:save";
    pub const PUBLIC_ARCHIVE_INSPECT_FILE: &str = "public-archive:inspect-file";
    pub const PUBLIC_ARCHIVE_PICK_FILE: &str = "public-archive:pick-file";

    pub const REVIEW_EXPORT_PDF: &str = "review:export-pdf";

    pub const ORDER_INSPECT_FILE: &str = "order:inspect-file";
    pub const ORDER_EXECUTE_PACK: &str = "order:execute-pack";
    pub const ORDER_MCP_CONFIG: &str = "order:mcp-config";
}

pub mod events {
    pub const IPC_PUSH: &str = "ipc:push";

    pub const FS_CHUNK_READY: &str = "fs:chunk-ready";
    pub const FS_SCAN_COMPLETE: &str = "fs:scan-complete";
    pub const FS_ITEMS_CHANGED: &str = "fs:items-changed";
    pub const THUMB_BATCH_READY: &str = "thumb:batch-ready";
    pub const QUICKLOOK_TARGET_CHANGED: &str = "quicklook:target-changed";
    pub const INTEL_SNAPSHOT_READY: &str = "intel:snapshot-ready";
    pub const LIBRARY_PROGRESS: &str = "library:progress";
    pub const TRACEDRAW_PROGRESS: &str = "tracedraw:progress";
    pub const REVIEW_PROGRESS: &str = "review:progress";
    pub const ORDER_PROGRESS: &str = "order:progress";
    pub const APPS_PROGRESS: &str = "apps:progress";
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcPushEnvelope {
    pub event: String,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWorkspaceRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceVersions {
    pub v1: Option<String>,
    pub v2: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkspaceRequest {
    #[serde(default)]
    pub expected: Option<WorkspaceVersions>,
    pub path: String,
    pub document: WorkspaceDocument,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkspaceResponse {
    pub saved: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WritePluginsConfigRequest {
    pub config: PluginsConfigFile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WritePluginsConfigResponse {
    pub saved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetBackendPluginRequest {
    pub plugin_id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetBackendPluginResponse {
    pub plugin_id: String,
    pub enabled: bool,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenQuickLookRequest {
    pub item: CanvasItem,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenQuickLookResponse {
    pub opened: bool,
    pub window_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseQuickLookResponse {
    pub closed: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickDirectoryRequest {
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickDirectoryResponse {
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveEntryRequest {
    pub source_path: String,
    pub target_dir: String,
    /// For project-scoped archive copies only; normal file operations omit this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_root: Option<String>,
    pub entry_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveEntryResponse {
    pub moved: bool,
    pub old_path: String,
    pub new_path: String,
    pub simulated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDirectoryRequest {
    #[serde(default)]
    pub excluded_dirs: Vec<String>,
    pub root_path: String,
    pub initial_window_limit: Option<usize>,
    pub max_chunk_size: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDirectoryResponse {
    pub task_id: String,
    pub root_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelScanRequest {
    pub task_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelScanResponse {
    pub cancelled: bool,
    pub task_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsSearchRequest {
    pub root_path: String,
    pub query: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsSearchResponse {
    pub entries: Vec<IndexedEntrySummary>,
    pub has_more: bool,
    pub fallback: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryIndexRequest {
    pub query: String,
    pub root_path: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryIndexResponse {
    pub entries: Vec<IndexedEntrySummary>,
    pub total_indexed: usize,
    pub matched: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListChildrenRequest {
    pub parent_path: String,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
    pub include_hidden: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListChildrenResponse {
    pub parent_path: String,
    pub entries: Vec<IndexedEntrySummary>,
    pub total_count: usize,
    pub direct_folder_count: usize,
    pub direct_file_count: usize,
    pub total_recursive_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAccessEntry {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuickAccessResponse {
    pub entries: Vec<QuickAccessEntry>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DriveCategory {
    #[default]
    Local,
    Network,
    Virtual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveEntry {
    pub name: String,
    pub path: String,
    pub label: String,
    #[serde(default)]
    pub kind: DriveCategory,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fs: Option<String>,
    #[serde(default)]
    pub removable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDrivesResponse {
    pub drives: Vec<DriveEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchDirectoryRequest {
    pub root_path: String,
    pub recursive: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchDirectoryResponse {
    pub watching: bool,
    pub root_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnwatchDirectoryRequest {
    pub root_path: Option<String>,
    pub recursive: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameEntryRequest {
    pub source_path: String,
    pub new_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameEntryResponse {
    pub renamed: bool,
    pub old_path: String,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDirRequest {
    pub parent_path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDirResponse {
    pub created: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteEntryRequest {
    pub paths: Vec<String>,
    #[serde(default)]
    pub permanent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteEntryResponse {
    pub deleted: bool,
    pub paths: Vec<String>,
    pub permanent: bool,
}

/// Deliberately separate from the recursive delete command: older hosts must
/// reject it, never silently reinterpret an empty-only cleanup as deletion.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveEmptyDirRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveEmptyDirResponse {
    pub removed: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealEntryRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealEntryResponse {
    pub revealed: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenEntryRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenEntryResponse {
    pub opened: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnwatchDirectoryResponse {
    pub watching: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPriorityViewportRequest {
    pub generation: u64,
    pub items: Vec<ThumbTaskDescriptor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPriorityViewportResponse {
    pub accepted: usize,
    pub generation: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestThumbBatchRequest {
    pub generation: Option<u64>,
    pub items: Vec<ThumbTaskDescriptor>,
    #[serde(default)]
    pub silent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestThumbBatchResponse {
    pub queued: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetThumbProjectRootRequest {
    pub root_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetThumbProjectRootResponse {
    pub root_path: Option<String>,
    pub cache_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListArchiveEntriesRequest {
    pub archive_path: String,
    pub images_only: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListArchiveEntriesResponse {
    pub archive_path: String,
    pub entries: Vec<ArchiveEntry>,
    pub total_entries: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsChunkReadyPayload {
    pub task_id: String,
    pub root_path: String,
    pub entries: Vec<IndexedEntrySummary>,
    pub total_indexed: usize,
    pub window_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsScanCompletePayload {
    pub task_id: String,
    pub root_path: String,
    pub total_indexed: usize,
    pub emitted_count: usize,
    pub elapsed_ms: u64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsItemsChangedPayload {
    pub root_path: String,
    pub changes: Vec<FsChangeEvent>,
    pub rescan_required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbBatchReadyPayload {
    pub generation: u64,
    pub items: Vec<ThumbReadyItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLookTargetChangedPayload {
    pub item: Option<CanvasItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeProjectRequest {
    pub root_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<ProjectIntelligenceConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetSnapshotRequest {
    pub root_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetIntelligenceConfigRequest {
    pub root_path: String,
    pub config: ProjectIntelligenceConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultFolderRulesRequest {
    pub rules: Vec<FolderRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntelSnapshotReadyPayload {
    pub root_path: String,
    pub snapshot: IntelligenceSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScanRequest {
    pub path: String,
    pub root: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryExtractRequest {
    pub endpoint: String,
    pub model: String,
    pub key: String,
    pub prompt: String,
    pub sample: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryDragRequest {
    pub root: String,
    #[serde(default)]
    pub rel: Option<String>,
    #[serde(default)]
    pub rels: Vec<String>,
    #[serde(default)]
    pub folder_files: Vec<String>,
    #[serde(default)]
    pub offline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEagleRequest {
    pub action: String,
    pub root: String,
    #[serde(default)]
    pub rel: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryProgressSnapshotRequest {
    #[serde(default)]
    pub task_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClipboardMode {
    Copy,
    Cut,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSetFilesRequest {
    #[serde(default)]
    pub paths: Vec<String>,
    pub mode: ClipboardMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSetFilesResponse {
    pub supported: bool,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardGetFilesResponse {
    pub supported: bool,
    pub mode: Option<ClipboardMode>,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHasFilesResponse {
    pub supported: bool,
    pub has_files: bool,
    pub sequence: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShellMenuTargetKind {
    Items,
    One,
    Background,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShellMenuOutcome {
    Dismissed,
    Rename,
    Invoked,
    OpenLocation,
    NewFolder,
    NewFile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuTargetRequest {
    pub target_kind: ShellMenuTargetKind,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub dir: Option<String>,
    #[serde(default)]
    pub extended: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuItemDto {
    pub id: u32,
    pub label: String,
    pub hint: Option<String>,
    pub mnemonic: Option<String>,
    pub verb: String,
    pub icon_data_url: Option<String>,
    pub icon_monochrome: bool,
    pub enabled: bool,
    pub checked: bool,
    pub separator: bool,
    pub children: Vec<ShellMenuItemDto>,
    pub deferred: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellBuildMenuResponse {
    pub supported: bool,
    pub session_id: Option<u64>,
    pub items: Vec<ShellMenuItemDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellFillDeferredRequest {
    pub session_id: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellDeferredSubmenuDto {
    pub deferred_id: u8,
    pub items: Vec<ShellMenuItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellFillDeferredResponse {
    pub submenus: Vec<ShellDeferredSubmenuDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInvokeMenuRequest {
    pub session_id: u64,
    pub item_id: u32,
    #[serde(default)]
    pub screen_x: Option<i32>,
    #[serde(default)]
    pub screen_y: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuInvokeResponse {
    pub outcome: ShellMenuOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verb: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellReleaseMenuRequest {
    pub session_id: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellReleaseMenuResponse {
    pub released: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellShowNativeMenuRequest {
    pub target_kind: ShellMenuTargetKind,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub dir: Option<String>,
    pub screen_x: i32,
    pub screen_y: i32,
    #[serde(default)]
    pub extended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellShowNativeMenuResponse {
    pub supported: bool,
    pub outcome: ShellMenuOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verb: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellListOpenWithRequest {
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellOpenWithAppDto {
    pub name: String,
    pub id: String,
    pub icon_data_url: Option<String>,
    pub icon_monochrome: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellListOpenWithResponse {
    pub supported: bool,
    pub ext: Option<String>,
    pub apps: Vec<ShellOpenWithAppDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInvokeOpenWithRequest {
    pub ext: String,
    pub handler_id: String,
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInvokeVerbRequest {
    pub target_kind: ShellMenuTargetKind,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub dir: Option<String>,
    pub verb: String,
    #[serde(default)]
    pub screen_x: Option<i32>,
    #[serde(default)]
    pub screen_y: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInvokeSimpleResponse {
    pub invoked: bool,
}
