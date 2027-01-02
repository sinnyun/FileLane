use serde::{Deserialize, Serialize};

use crate::shared::domain::{
    ArchiveEntry, AssetOnlineStatus, AssetSourceRoot, AssetStorageMode, AssetThumbState,
    CanvasItem, FolderRule, FsChangeEvent, IndexedEntrySummary, IntelligenceSnapshot,
    PluginsConfigFile, ProjectIntelligenceConfig, PublicArchiveEntry, PublicArchiveKind,
    SmartFolder, ThumbReadyItem, ThumbTaskDescriptor, VirtualFolder, WorkspaceDocument,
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
    pub const FS_DROP_KINDS: &str = "fs:drop-kinds";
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

    pub const EXTENSION_HOST_LIST: &str = "extension-host:list";
    pub const EXTENSION_HOST_CATALOG: &str = "extension-host:catalog";
    pub const EXTENSION_HOST_INSTALL_REMOTE: &str = "extension-host:install-remote";
    pub const EXTENSION_HOST_INSTALL: &str = "extension-host:install";
    pub const EXTENSION_HOST_SET_ENABLED: &str = "extension-host:set-enabled";
    pub const EXTENSION_HOST_UNINSTALL: &str = "extension-host:uninstall";
    pub const EXTENSION_HOST_LOAD_MODEL: &str = "extension-host:load-model";
    pub const EXTENSION_HOST_RENDER_PREVIEW: &str = "extension-host:render-preview";
    pub const EXTENSION_HOST_RUN_TOOL: &str = "extension-host:run-tool";
    pub const EXTENSION_HOST_INSPECT: &str = "extension-host:inspect";
    pub const EXTENSION_HOST_LIST_BACKGROUND: &str = "extension-host:list-background";
    pub const EXTENSION_HOST_CONFIGURE_BACKGROUND: &str = "extension-host:configure-background";
    pub const EXTENSION_HOST_RUN_BACKGROUND: &str = "extension-host:run-background";
    pub const EXTENSION_HOST_CANCEL_TASK: &str = "extension-host:cancel-task";
    pub const ASSET_VAULT_LIST: &str = "asset-vault:list";
    pub const ASSET_VAULT_CREATE_OR_OPEN: &str = "asset-vault:create-or-open";
    pub const ASSET_VAULT_SWITCH: &str = "asset-vault:switch";
    pub const ASSET_VAULT_REMOVE_FROM_LIST: &str = "asset-vault:remove-from-list";
    pub const ASSET_VAULT_IMPORT_EAGLE_PACK: &str = "asset-vault:import-eagle-pack";
    pub const ASSET_VAULT_INDEX_EAGLE_LIBRARY: &str = "asset-vault:index-eagle-library";
    pub const ASSET_VAULT_RELINK_EAGLE_LIBRARY: &str = "asset-vault:relink-eagle-library";
    pub const ASSET_VAULT_ADD_SOURCE: &str = "asset-vault:add-source";
    pub const ASSET_VAULT_REMOVE_SOURCE: &str = "asset-vault:remove-source";
    pub const ASSET_VAULT_RESCAN_SOURCE: &str = "asset-vault:rescan-source";
    pub const ASSET_VAULT_QUERY_LAYOUT: &str = "asset-vault:query-layout";
    pub const ASSET_VAULT_FETCH_WINDOW: &str = "asset-vault:fetch-window";
    pub const ASSET_VAULT_GET_FACETS: &str = "asset-vault:get-facets";
    pub const ASSET_VAULT_BATCH_MUTATE: &str = "asset-vault:batch-mutate";
    pub const ASSET_VAULT_MANAGE_FOLDERS: &str = "asset-vault:manage-folders";
    pub const ASSET_VAULT_MANAGE_SMART_FOLDERS: &str = "asset-vault:manage-smart-folders";
    pub const ASSET_VAULT_RELINK_MISSING: &str = "asset-vault:relink-missing";
    pub const ASSET_VAULT_IMPORT_MANAGED: &str = "asset-vault:import-managed";
    pub const ASSET_VAULT_DELETE_FILES: &str = "asset-vault:delete-files";
    pub const ASSET_VAULT_MANAGE_TAG_GROUPS: &str = "asset-vault:manage-tag-groups";
    pub const ASSET_VAULT_FIND_DUPLICATES: &str = "asset-vault:find-duplicates";
    pub const ASSET_VAULT_MERGE_DUPLICATES: &str = "asset-vault:merge-duplicates";
    pub const ASSET_VAULT_BATCH_RENAME: &str = "asset-vault:batch-rename";
    pub const ASSET_VAULT_IMPORT_CLIPBOARD_IMAGE: &str = "asset-vault:import-clipboard-image";
    pub const ASSET_VAULT_EMPTY_TRASH: &str = "asset-vault:empty-trash";
    pub const ASSET_VAULT_AI_GET_CONFIG: &str = "asset-vault:ai-get-config";
    pub const ASSET_VAULT_AI_SET_CONFIG: &str = "asset-vault:ai-set-config";
    pub const ASSET_VAULT_AI_PROBE_LMSTUDIO: &str = "asset-vault:ai-probe-lmstudio";
    pub const ASSET_VAULT_AI_START_INDEX: &str = "asset-vault:ai-start-index";
    pub const ASSET_VAULT_AI_CONTROL: &str = "asset-vault:ai-control";
    pub const ASSET_VAULT_AI_STATUS: &str = "asset-vault:ai-status";
    pub const ASSET_VAULT_AI_GET_ENTRY: &str = "asset-vault:ai-get-entry";
    pub const ASSET_VAULT_AI_FOLDERS: &str = "asset-vault:ai-folders";
    pub const ASSET_VAULT_AI_TOOLS: &str = "asset-vault:ai-tools";
    pub const ASSET_VAULT_AI_SELF_TEST: &str = "asset-vault:ai-self-test";
    pub const ASSET_VAULT_AI_REVIEW: &str = "asset-vault:ai-review";
    pub const ASSET_VAULT_AI_ROLLBACK: &str = "asset-vault:ai-rollback";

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
    pub const ASSET_VAULT_SCAN_PROGRESS: &str = "asset-vault:scan-progress";
    pub const ASSET_VAULT_ENTRIES_CHANGED: &str = "asset-vault:entries-changed";
    pub const ASSET_VAULT_VAULT_SWITCHED: &str = "asset-vault:vault-switched";
    pub const ASSET_VAULT_AI_PROGRESS: &str = "asset-vault:ai-progress";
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
#[serde(untagged)]
pub enum PluginConfigMutation {
    Frontend { #[serde(rename = "frontendToggle")] frontend_toggle: SetBackendPluginRequest },
    Replace(WritePluginsConfigRequest),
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
    pub include_hidden: Option<bool>,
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
    pub read_from_disk: Option<bool>,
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

// ── Unified Asset Vault DTOs ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVaultInfo {
    pub id: String,
    pub name: String,
    pub dir: String,
    pub active: bool,
    pub entry_count: u64,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetLayoutItem {
    pub id: String,
    pub aspect_ratio: f64,
    pub thumb_state: AssetThumbState,
    pub is_dir: bool,
    pub ext: String,
    pub kind: PublicArchiveKind,
    pub storage_mode: AssetStorageMode,
    pub status: AssetOnlineStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_provider_ver: Option<String>,
    pub rev: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultQuery {
    pub query: Option<String>,
    pub source_id: Option<String>,
    pub folder_id: Option<String>,
    pub smart_folder_id: Option<String>,
    pub collection: Option<String>,
    pub category: Option<String>,
    pub tags: Vec<String>,
    pub tag_mode: Option<String>,
    pub exclude_tags: Vec<String>,
    pub ext: Option<String>,
    pub kind: Option<PublicArchiveKind>,
    pub storage_mode: Option<AssetStorageMode>,
    pub status: Option<AssetOnlineStatus>,
    pub min_rating: Option<u8>,
    pub color_hex: Option<String>,
    pub color_tolerance: Option<f32>,
    pub aspect_filter: Option<String>,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub unclassified: Option<bool>,
    pub untagged: Option<bool>,
    pub trashed: Option<bool>,
    pub include_subfolders: Option<bool>,
    pub media_category: Option<String>,
    pub min_width_px: Option<u32>,
    pub max_width_px: Option<u32>,
    pub min_height_px: Option<u32>,
    pub max_height_px: Option<u32>,
    pub min_size_bytes: Option<u64>,
    pub max_size_bytes: Option<u64>,
    pub date_field: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub source_domain: Option<String>,
    pub has_note: Option<bool>,
    pub similar_to_entry_id: Option<String>,
    pub similar_max_distance: Option<u32>,
    pub search_mode: Option<String>,
    pub ai_status: Option<String>,
    pub image_similar_to_entry_id: Option<String>,
    pub similarity_facet: Option<String>,
    pub confirmed_only: Option<bool>,
    pub style_similar_to_entry_id: Option<String>,
    pub reference_image_base64: Option<String>,
    pub ai_attribute: Option<String>,
    pub semantic_similar_to_entry_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetFacetCount {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetSourceFacet {
    #[serde(flatten)]
    pub source: AssetSourceRoot,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVirtualFolderFacet {
    #[serde(flatten)]
    pub folder: VirtualFolder,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVaultFacets {
    pub vault_id: String,
    pub vault_name: String,
    pub vault_dir: String,
    pub total_count: u64,
    pub total_bytes: u64,
    pub sources: Vec<AssetSourceFacet>,
    pub virtual_folders: Vec<AssetVirtualFolderFacet>,
    pub smart_folders: Vec<SmartFolder>,
    pub collections: Vec<AssetFacetCount>,
    pub categories: Vec<AssetFacetCount>,
    pub tags: Vec<AssetFacetCount>,
    pub exts: Vec<AssetFacetCount>,
    pub kinds: Vec<AssetFacetCount>,
    pub statuses: Vec<AssetFacetCount>,
    pub storage_modes: Vec<AssetFacetCount>,
    pub unclassified_count: u64,
    pub untagged_count: u64,
    pub trashed_count: u64,
    pub tag_groups: Vec<crate::shared::domain::TagGroup>,
    pub source_domains: Vec<AssetFacetCount>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultCreateOrOpenRequest {
    pub directory: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultIdRequest {
    pub vault_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultAddSourceRequest {
    pub mode: Option<AssetStorageMode>,
    pub kind: Option<String>,
    pub path: String,
    pub name: Option<String>,
    pub watch_enabled: Option<bool>,
    pub tags: Vec<String>,
    pub category: Option<String>,
    pub folder_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultRemoveSourceRequest {
    pub vault_id: Option<String>,
    pub source_id: String,
    pub remove_entries: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultRescanSourceRequest {
    pub source_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultQueryLayoutRequest {
    pub query: AssetVaultQuery,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultFetchWindowRequest {
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVaultFetchWindowResponse {
    pub vault_id: String,
    pub entries: Vec<PublicArchiveEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetBatchMutation {
    pub ids: Vec<String>,
    pub add_tags: Option<Vec<String>>,
    pub remove_tags: Option<Vec<String>>,
    pub add_folder_ids: Option<Vec<String>>,
    pub remove_folder_ids: Option<Vec<String>>,
    pub set_folder_ids: Option<Vec<String>>,
    pub category: Option<String>,
    pub rating: Option<u8>,
    pub note: Option<String>,
    pub source_url: Option<String>,
    pub collection: Option<String>,
    pub title: Option<String>,
    pub trash: Option<bool>,
    pub restore: Option<bool>,
    pub annotations: Option<Vec<crate::shared::domain::AssetAnnotation>>,
    pub add_usage_project: Option<AssetUsageProjectInput>,
    pub remove_from_vault: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetUsageProjectInput {
    pub name: String,
    pub root_path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManageFoldersRequest {
    pub action: String,
    pub id: Option<String>,
    pub name: Option<String>,
    pub parent_id: Option<String>,
    pub order: Option<i64>,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub auto_tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManageSmartFoldersRequest {
    pub action: String,
    pub id: Option<String>,
    pub name: Option<String>,
    pub filter: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultRelinkRequest {
    pub search_dirs: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultImportManagedRequest {
    pub vault_id: Option<String>,
    pub link: bool,
    pub paths: Option<Vec<String>>,
    pub group: Option<String>,
    pub tags: Vec<String>,
    pub folder_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetVaultDeleteFilesRequest {
    pub ids: Vec<String>,
    pub permanent: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVaultScanProgressPayload {
    pub vault_id: String,
    pub task_id: String,
    pub source_id: String,
    pub phase: String,
    pub processed: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVaultEntriesChangedPayload {
    pub vault_id: String,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVaultSwitchedPayload {
    pub vault_id: String,
    pub vault_name: String,
    pub vault_dir: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManageTagGroupsRequest {
    pub action: String,
    pub id: Option<String>,
    pub name: Option<String>,
    pub color: Option<String>,
    pub order: Option<i64>,
    pub tags: Vec<String>,
    pub target_tag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub key: String,
    pub size_bytes: u64,
    pub fast_hash: String,
    pub entries: Vec<PublicArchiveEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MergeDuplicatesRequest {
    pub keeper_id: String,
    pub remove_ids: Vec<String>,
    pub trash_removed: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BatchRenameRequest {
    pub ids: Vec<String>,
    pub template: String,
    pub start_index: Option<u32>,
    pub pad_width: Option<u32>,
    pub rename_managed_files: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameResultItem {
    pub id: String,
    pub old_title: String,
    pub new_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportClipboardImageRequest {
    pub data_base64: String,
    pub mime_type: Option<String>,
    pub title: Option<String>,
    pub group: Option<String>,
    pub tags: Vec<String>,
    pub folder_ids: Vec<String>,
}

// ── Asset Vault AI Index & Classification DTOs ─────────────────────

/// Image input encoding for the configured embedding service. Legacy servers
/// accept a data URL string; OpenAI-compatible multimodal servers may require
/// an object containing an image_url content part.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum AssetImageEmbeddingProtocol {
    #[default]
    #[serde(rename = "data-url")]
    DataUrl,
    #[serde(rename = "openai-content")]
    OpenaiContent,
}
impl AssetImageEmbeddingProtocol {
    fn is_legacy(&self) -> bool {
        *self == Self::DataUrl
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetAiConfig {
    pub rerank_model:String,
    pub compact_text:bool,
    pub image_model: String,
    #[serde(skip_serializing_if = "AssetImageEmbeddingProtocol::is_legacy")]
    pub image_embedding_protocol: AssetImageEmbeddingProtocol,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub image_query_prefix: String,
    pub image_text_search: bool,
    pub image_endpoint: String,
    pub image_api_key: String,
    pub auto_index: bool,
    pub auto_index_vault_id: Option<String>,
    pub resource_mode: String,
    pub organize_mode: String,
    pub deep_favorites: bool,
    pub ocr_detail: bool,
    pub endpoint: String,
    pub api_key: String,
    pub light_vision_model: String,
    pub full_vision_model: String,
    pub embedding_model: String,
    pub concurrency: u32,
    pub auto_start_lm_studio: bool,
    pub auto_write_tags: bool,
    pub auto_write_category: bool,
    pub auto_write_folders: bool,
    pub allow_new_tags: bool,
    pub min_confidence: f32,
    pub max_tags_per_entry: u32,
    pub light_thumb_size: u32,
    pub full_thumb_size: u32,
}

impl Default for AssetAiConfig {
    fn default() -> Self {
        Self {
            rerank_model:String::new(),
            compact_text:false,
            endpoint: "http://127.0.0.1:1234/v1".to_string(),
            api_key: String::new(),
            image_model: String::new(),
            image_embedding_protocol: AssetImageEmbeddingProtocol::default(),
            image_query_prefix: String::new(),
            image_text_search: false,
            image_endpoint: String::new(),
            image_api_key: String::new(),
            auto_index: false,
            auto_index_vault_id: None,
            resource_mode: "balanced".into(),
            organize_mode: "search".into(),
            deep_favorites: false,
            ocr_detail: false,
            light_vision_model: String::new(),
            full_vision_model: String::new(),
            embedding_model: String::new(),
            concurrency: 2,
            auto_start_lm_studio: true,
            auto_write_tags: true,
            auto_write_category: true,
            auto_write_folders: true,
            allow_new_tags: false,
            min_confidence: 0.65,
            max_tags_per_entry: 8,
            light_thumb_size: 384,
            full_thumb_size: 512,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetAiStartIndexRequest {
    pub vault_id: Option<String>,
    pub mode: String,
    pub entry_ids: Option<Vec<String>>,
    pub force: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetAiControlRequest {
    pub run_id: Option<String>,
    pub vault_id: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetAiGetEntryRequest {
    pub vault_id: Option<String>,
    pub entry_id: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssetAiRollbackRequest {
    pub vault_id: Option<String>,
    pub run_id: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiProbeResponse {
    pub lmstudio_installed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exe_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_path: Option<String>,
    pub server_reachable: bool,
    pub models: Vec<String>,
    pub vision_candidates: Vec<String>,
    pub embedding_candidates: Vec<String>,
    #[serde(default)]
    pub image_embedding_candidates: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiCounts {
    pub image_ready: u64,
    pub ocr_ready: u64,
    pub stale: u64,
    pub embedding_failed: u64,
    pub image_failed: u64,
    pub pending_suggestions: u64,
    pub previous_ready: u64,
    pub total_entries: u64,
    pub l1_ready: u64,
    pub l2_ready: u64,
    pub embedding_ready: u64,
    pub failed: u64,
    pub unindexed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiRunSummary {
    pub run_id: String,
    pub source: String,
    pub created_at: String,
    pub count: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiStatusSnapshot {
    pub vault_id: Option<String>,
    pub resumable: bool,
    pub message: Option<String>,
    pub running: bool,
    pub paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub processed: u64,
    pub total: u64,
    pub succeeded: u64,
    pub failed: u64,
    pub skipped: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_entry_title: Option<String>,
    pub counts: AssetAiCounts,
    pub recent_runs: Vec<AssetAiRunSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiProvenanceItem {
    pub kind: String,
    pub value: String,
    pub source: String,
    pub confidence: f32,
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiEntryDetail {
    pub entry_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub l1_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub l2_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub l1_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub l2_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_text: Option<String>,
    #[serde(default)]
    pub structured: serde_json::Value,
    pub has_embedding: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_msg: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    pub provenance: Vec<AssetAiProvenanceItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAiProgressPayload {
    pub vault_id: String,
    pub run_id: String,
    pub mode: String,
    pub phase: String,
    pub processed: u64,
    pub total: u64,
    pub succeeded: u64,
    pub failed: u64,
    pub skipped: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_entry_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
