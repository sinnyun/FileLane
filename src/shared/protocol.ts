import type {
  ArchiveEntry,
  AssetOnlineStatus,
  AssetSourceRoot,
  AssetStorageMode,
  AssetThumbState,
  CanvasItem,
  CanvasRelation,
  DriveEntry,
  FolderRule,
  FsChangeEvent,
  HostInfo,
  IndexedEntrySummary,
  IntelligenceSnapshot,
  PluginsConfigFile,
  Point2D,
  ProjectIntelligenceConfig,
  PublicArchiveEntry,
  PublicArchiveFileMeta,
  PublicArchiveKind,
  PublicArchiveStoreFile,
  QuickAccessEntry,
  Size2D,
  SmartFolder,
  TemplateSlotDescriptor,
  ThumbReadyItem,
  ThumbTaskDescriptor,
  Viewport,
  VirtualFolder,
  WorkspaceDocument,
} from './domain';

import type { ExtensionCatalog, ExtensionRecord, ExtensionToolResult, ExtensionInspectorGroup, ExtensionBackgroundJob, ExtensionBackgroundConfig, TemplateScanSelection } from './extensionHost';

export const IPC_COMMANDS = {
  HOST_GET_INFO: 'host:get-info',
  HOST_GET_ADMIN_MODE: 'host:get-admin-mode',
  HOST_SET_ADMIN_MODE: 'host:set-admin-mode',
  HOST_FILE_IDENTITIES: 'host:file-identities',
  HOST_OPEN_WORKSPACE: 'host:open-workspace',
  HOST_SAVE_WORKSPACE: 'host:save-workspace',
  HOST_READ_PLUGINS_CONFIG: 'host:read-plugins-config',
  HOST_WRITE_PLUGINS_CONFIG: 'host:write-plugins-config',
  HOST_SET_BACKEND_PLUGIN: 'host:set-backend-plugin',
  HOST_SYSTEM_QUICKLOOK: 'host:system-quicklook',
  HOST_OPEN_QUICKLOOK: 'host:open-quicklook',
  HOST_GET_QUICKLOOK: 'host:get-quicklook',
  HOST_CLOSE_QUICKLOOK: 'host:close-quicklook',
  HOST_PICK_DIRECTORY: 'host:pick-directory',
  HOST_LIST_QUICK_ACCESS: 'host:list-quick-access',
  FS_SCAN_DIRECTORY: 'fs:scan-directory',
  FS_CANCEL_SCAN: 'fs:cancel-scan',
  FS_WINDOWS_SEARCH: 'fs:windows-search',
  FS_QUERY_INDEX: 'fs:query-index',
  FS_LIST_CHILDREN: 'fs:list-children',
  FS_LIST_DRIVES: 'fs:list-drives',
  FS_WATCH_DIRECTORY: 'fs:watch-directory',
  FS_UNWATCH_DIRECTORY: 'fs:unwatch-directory',
  FS_DROP_KINDS: 'fs:drop-kinds',
  FS_DRAG: 'fs:drag',
  FS_TOOLS: 'fs:tools',
  FS_COPY_ENTRY: 'fs:copy-entry',
  FS_MOVE_ENTRY: 'fs:move-entry',
  FS_RENAME_ENTRY: 'fs:rename-entry',
  FS_CREATE_DIR: 'fs:create-dir',
  FS_DELETE_ENTRY: 'fs:delete-entry',
  FS_REMOVE_EMPTY_DIR: 'fs:remove-empty-dir',
  FS_REVEAL_ENTRY: 'fs:reveal-entry',
  FS_OPEN_ENTRY: 'fs:open-entry',
  FS_CLIPBOARD_SET: 'fs:clipboard-set',
  FS_CLIPBOARD_GET: 'fs:clipboard-get',
  FS_CLIPBOARD_HAS_FILES: 'fs:clipboard-has-files',
  SHELL_BUILD_MENU: 'shell:build-menu',
  SHELL_FILL_DEFERRED: 'shell:fill-deferred',
  SHELL_INVOKE_MENU: 'shell:invoke-menu',
  SHELL_RELEASE_MENU: 'shell:release-menu',
  SHELL_SHOW_NATIVE_MENU: 'shell:show-native-menu',
  SHELL_LIST_OPEN_WITH: 'shell:list-open-with',
  SHELL_INVOKE_OPEN_WITH: 'shell:invoke-open-with',
  SHELL_INVOKE_VERB: 'shell:invoke-verb',
  THUMB_SET_PRIORITY_VIEWPORT: 'thumb:set-priority-viewport',
  THUMB_REQUEST_BATCH: 'thumb:request-batch',
  THUMB_CACHE: 'thumb:cache',
  THUMB_SET_PROJECT_ROOT: 'thumb:set-project-root',
  ARCHIVE_LIST_ENTRIES: 'archive:list-entries',
  INTEL_ANALYZE_PROJECT: 'intel:analyze-project',
  INTEL_GET_SNAPSHOT: 'intel:get-snapshot',
  INTEL_SET_CONFIG: 'intel:set-config',
  INTEL_GET_DEFAULT_RULES: 'intel:get-default-rules',
  INTEL_SET_DEFAULT_RULES: 'intel:set-default-rules',
  LIBRARY_SCAN: 'library:scan',
  LIBRARY_EXTRACT: 'library:extract',
  LIBRARY_ARCHIVE: 'library:archive',
  LIBRARY_DRAG: 'library:drag',
  LIBRARY_EAGLE: 'library:eagle',
  LIBRARY_TOOLS: 'library:tools',
  LIBRARY_PROGRESS: 'library:progress',
  LIBRARY_PROGRESS_SNAPSHOT: 'library:progress-snapshot',
  TRACEDRAW_TOOLS: 'tracedraw:tools',
  TRACEDRAW_PING: 'tracedraw:ping',
  TRACEDRAW_INSPECT: 'tracedraw:inspect',
  TRACEDRAW_RUN_SCRIPT: 'tracedraw:run-script',
  TRACEDRAW_EXPORT: 'tracedraw:export',
  TRACEDRAW_PREVIEW_LAYOUT: 'tracedraw:preview-layout',
  TRACEDRAW_BATCH_GENERATE: 'tracedraw:batch-generate',
  PUBLIC_ARCHIVE_LOAD: 'public-archive:load',
  PUBLIC_ARCHIVE_SET_DIRECTORY: 'public-archive:set-directory',
  PUBLIC_ARCHIVE_IMPORT: 'public-archive:import',
  PUBLIC_ARCHIVE_SAVE: 'public-archive:save',
  PUBLIC_ARCHIVE_INSPECT_FILE: 'public-archive:inspect-file',
  PUBLIC_ARCHIVE_PICK_FILE: 'public-archive:pick-file',
  ASSET_VAULT_LIST: 'asset-vault:list',
  ASSET_VAULT_CREATE_OR_OPEN: 'asset-vault:create-or-open',
  ASSET_VAULT_SWITCH: 'asset-vault:switch',
  ASSET_VAULT_REMOVE_FROM_LIST: 'asset-vault:remove-from-list',
  ASSET_VAULT_ADD_SOURCE: 'asset-vault:add-source',
  ASSET_VAULT_REMOVE_SOURCE: 'asset-vault:remove-source',
  ASSET_VAULT_RESCAN_SOURCE: 'asset-vault:rescan-source',
  ASSET_VAULT_QUERY_LAYOUT: 'asset-vault:query-layout',
  ASSET_VAULT_FETCH_WINDOW: 'asset-vault:fetch-window',
  ASSET_VAULT_GET_FACETS: 'asset-vault:get-facets',
  ASSET_VAULT_BATCH_MUTATE: 'asset-vault:batch-mutate',
  ASSET_VAULT_MANAGE_FOLDERS: 'asset-vault:manage-folders',
  ASSET_VAULT_MANAGE_SMART_FOLDERS: 'asset-vault:manage-smart-folders',
  ASSET_VAULT_RELINK_MISSING: 'asset-vault:relink-missing',
  ASSET_VAULT_IMPORT_MANAGED: 'asset-vault:import-managed',
  ASSET_VAULT_IMPORT_EAGLE_PACK: 'asset-vault:import-eagle-pack',
  ASSET_VAULT_INDEX_EAGLE_LIBRARY: 'asset-vault:index-eagle-library',
  ASSET_VAULT_RELINK_EAGLE_LIBRARY: 'asset-vault:relink-eagle-library',
  ASSET_VAULT_DELETE_FILES: 'asset-vault:delete-files',
  ASSET_VAULT_MANAGE_TAG_GROUPS: 'asset-vault:manage-tag-groups',
  ASSET_VAULT_FIND_DUPLICATES: 'asset-vault:find-duplicates',
  ASSET_VAULT_MERGE_DUPLICATES: 'asset-vault:merge-duplicates',
  ASSET_VAULT_BATCH_RENAME: 'asset-vault:batch-rename',
  ASSET_VAULT_IMPORT_CLIPBOARD_IMAGE: 'asset-vault:import-clipboard-image',
  ASSET_VAULT_EMPTY_TRASH: 'asset-vault:empty-trash',
  ASSET_VAULT_AI_GET_CONFIG: 'asset-vault:ai-get-config',
  ASSET_VAULT_AI_SET_CONFIG: 'asset-vault:ai-set-config',
  ASSET_VAULT_AI_PROBE_LMSTUDIO: 'asset-vault:ai-probe-lmstudio',
  ASSET_VAULT_AI_START_INDEX: 'asset-vault:ai-start-index',
  ASSET_VAULT_AI_CONTROL: 'asset-vault:ai-control',
  ASSET_VAULT_AI_STATUS: 'asset-vault:ai-status',
  ASSET_VAULT_AI_GET_ENTRY: 'asset-vault:ai-get-entry',
  ASSET_VAULT_AI_TOOLS: 'asset-vault:ai-tools',
  ASSET_VAULT_AI_SELF_TEST: 'asset-vault:ai-self-test',
  ASSET_VAULT_AI_REVIEW: 'asset-vault:ai-review',
  ASSET_VAULT_AI_ROLLBACK: 'asset-vault:ai-rollback',
  ASSET_VAULT_AI_FOLDERS: 'asset-vault:ai-folders',
  REVIEW_EXPORT_PDF: 'review:export-pdf',
  ORDER_INSPECT_FILE: 'order:inspect-file',
  ORDER_EXECUTE_PACK: 'order:execute-pack',
  ORDER_MCP_CONFIG: 'order:mcp-config',
  APPS_MANAGE: 'apps:manage',
  EXTENSION_HOST_LIST: 'extension-host:list',
  EXTENSION_HOST_CATALOG: 'extension-host:catalog',
  EXTENSION_HOST_INSTALL_REMOTE: 'extension-host:install-remote',
  EXTENSION_HOST_INSTALL: 'extension-host:install',
  EXTENSION_HOST_SET_ENABLED: 'extension-host:set-enabled',
  EXTENSION_HOST_UNINSTALL: 'extension-host:uninstall',
  EXTENSION_HOST_RENDER_PREVIEW: 'extension-host:render-preview',
  EXTENSION_HOST_LOAD_MODEL: 'extension-host:load-model',
  EXTENSION_HOST_RUN_TOOL: 'extension-host:run-tool',
  EXTENSION_HOST_INSPECT: 'extension-host:inspect',
  EXTENSION_HOST_LIST_BACKGROUND: 'extension-host:list-background',
  EXTENSION_HOST_CONFIGURE_BACKGROUND: 'extension-host:configure-background',
  EXTENSION_HOST_RUN_BACKGROUND: 'extension-host:run-background',
  EXTENSION_HOST_CANCEL_TASK: 'extension-host:cancel-task',
} as const;

export const IPC_EVENTS = {
  FS_CHUNK_READY: 'fs:chunk-ready',
  FS_SCAN_COMPLETE: 'fs:scan-complete',
  FS_ITEMS_CHANGED: 'fs:items-changed',
  THUMB_BATCH_READY: 'thumb:batch-ready',
  QUICKLOOK_TARGET_CHANGED: 'quicklook:target-changed',
  INTEL_SNAPSHOT_READY: 'intel:snapshot-ready',
  LIBRARY_PROGRESS: 'library:progress',
  TRACEDRAW_PROGRESS: 'tracedraw:progress',
  REVIEW_PROGRESS: 'review:progress',
  ORDER_PROGRESS: 'order:progress',
  APPS_PROGRESS: 'apps:progress',
  ASSET_VAULT_SCAN_PROGRESS: 'asset-vault:scan-progress',
  ASSET_VAULT_ENTRIES_CHANGED: 'asset-vault:entries-changed',
  ASSET_VAULT_VAULT_SWITCHED: 'asset-vault:vault-switched',
  ASSET_VAULT_AI_PROGRESS: 'asset-vault:ai-progress',
} as const;

export type IpcCommandName = (typeof IPC_COMMANDS)[keyof typeof IPC_COMMANDS];
export type IpcEventName = (typeof IPC_EVENTS)[keyof typeof IPC_EVENTS];

export interface EmptyRequest {}

export interface AdminModeStatus {
  supported: boolean;
  enabled: boolean;
  currentElevated: boolean;
  startupError?: string;
  unavailableReason?: string;
}

export interface IpcCommandMap {
  [IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL]: {
    request: { id: string; capabilityId?: string; paths: string[]; requestId?: string };
    response: ExtensionToolResult;
  };
  [IPC_COMMANDS.EXTENSION_HOST_INSPECT]: {
    request: { path: string; requestId?: string };
    response: { groups: ExtensionInspectorGroup[] };
  };
  [IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND]: {
    request: EmptyRequest;
    response: { jobs: ExtensionBackgroundJob[] };
  };
  [IPC_COMMANDS.EXTENSION_HOST_CONFIGURE_BACKGROUND]: {
    request: ExtensionBackgroundConfig & { id: string; capabilityId?: string };
    response: ExtensionBackgroundJob;
  };
  [IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND]: {
    request: { id: string; capabilityId?: string; requestId?: string };
    response: ExtensionBackgroundJob;
  };
  [IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK]: {
    request: { requestId: string };
    response: { cancelled: boolean };
  };
  [IPC_COMMANDS.EXTENSION_HOST_LIST]: {
    request: EmptyRequest;
    response: { extensions: ExtensionRecord[]; indexNotice?: string | null; indexReadOnly?: boolean };
  };
  [IPC_COMMANDS.EXTENSION_HOST_CATALOG]: {
    request: { force?: boolean };
    response: ExtensionCatalog;
  };
  [IPC_COMMANDS.EXTENSION_HOST_INSTALL_REMOTE]: {
    request: { id: string; version: string; sha256: string };
    response: ExtensionRecord;
  };
  [IPC_COMMANDS.EXTENSION_HOST_INSTALL]: {
    request: { path: string };
    response: ExtensionRecord;
  };
  [IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED]: {
    request: { id: string; enabled: boolean };
    response: ExtensionRecord;
  };
  [IPC_COMMANDS.EXTENSION_HOST_UNINSTALL]: {
    request: { id: string };
    response: { removed: boolean };
  };
  [IPC_COMMANDS.EXTENSION_HOST_LOAD_MODEL]: {
    request: { path: string; requestId?: string };
    /** A validated opaque mesh cache token, not a filesystem path. */
    response: { path: string | null };
  };
  [IPC_COMMANDS.EXTENSION_HOST_RENDER_PREVIEW]: {
    request: { path: string; maxSize?: number };
    response: { path: string | null };
  };
  [IPC_COMMANDS.HOST_GET_ADMIN_MODE]: { request: EmptyRequest | void; response: AdminModeStatus };
  [IPC_COMMANDS.HOST_SET_ADMIN_MODE]: { request: { enabled: boolean }; response: AdminModeStatus };
  [IPC_COMMANDS.HOST_GET_INFO]: {
    request: EmptyRequest | void;
    response: HostInfo;
  };
  [IPC_COMMANDS.HOST_FILE_IDENTITIES]: {
    request: {paths: string[]};
    response: (string|null)[];
  };
  [IPC_COMMANDS.HOST_OPEN_WORKSPACE]: {
    request: { path: string };
    response: WorkspaceDocument;
  };
  [IPC_COMMANDS.HOST_SAVE_WORKSPACE]: {
    request: { path: string; document: WorkspaceDocument; expected?: {v1:string|null;v2:string|null} };
    response: { saved: boolean; path: string };
  };
  [IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG]: {
    request: EmptyRequest | void;
    response: PluginsConfigFile;
  };
  [IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG]: {
    request: { frontendToggle: { pluginId: string; enabled: boolean } } | { config: PluginsConfigFile };
    response: { saved: boolean };
  };
  [IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN]: {
    request: { pluginId: string; enabled: boolean };
    response: { pluginId: string; enabled: boolean; active: boolean };
  };
  [IPC_COMMANDS.HOST_SYSTEM_QUICKLOOK]: { request: { path: string }; response: { sent: boolean } };
  [IPC_COMMANDS.HOST_OPEN_QUICKLOOK]: {
    request: { item: CanvasItem };
    response: { opened: boolean; windowLabel: string };
  };
  [IPC_COMMANDS.HOST_GET_QUICKLOOK]: {
    request: EmptyRequest;
    response: { item: CanvasItem | null };
  };
  [IPC_COMMANDS.HOST_CLOSE_QUICKLOOK]: {
    request: EmptyRequest;
    response: { closed: boolean };
  };
  [IPC_COMMANDS.HOST_PICK_DIRECTORY]: {
    request: { title?: string };
    response: { path: string | null };
  };
  [IPC_COMMANDS.HOST_LIST_QUICK_ACCESS]: {
    request: EmptyRequest | void;
    response: {
      entries: QuickAccessEntry[];
    };
  };
  [IPC_COMMANDS.FS_SCAN_DIRECTORY]: {
    request: { rootPath: string; excludedDirs?: string[]; initialWindowLimit?: number; maxChunkSize?: number };
    response: { taskId: string; rootPath: string };
  };
  [IPC_COMMANDS.FS_CANCEL_SCAN]: {
    request: { taskId: string };
    response: { cancelled: boolean; taskId: string };
  };
  [IPC_COMMANDS.FS_WINDOWS_SEARCH]: {
    request: { query: string; rootPath: string; limit?: number; includeHidden?: boolean };
    response: {
      entries: IndexedEntrySummary[];
      hasMore: boolean;
      fallback: boolean;
      elapsedMs: number;
    };
  };
  [IPC_COMMANDS.FS_QUERY_INDEX]: {
    request: { query: string; rootPath?: string; limit?: number; offset?: number };
    response: {
      entries: IndexedEntrySummary[];
      totalIndexed: number;
      matched: number;
      elapsedMs: number;
    };
  };
  [IPC_COMMANDS.FS_LIST_CHILDREN]: {
    request: {
      parentPath: string;
      offset?: number;
      limit?: number;
      includeHidden?: boolean;
      readFromDisk?: boolean;
    };
    response: {
      parentPath: string;
      entries: IndexedEntrySummary[];
      totalCount: number;
      directFolderCount: number;
      directFileCount: number;
      totalRecursiveCount: number;
    };
  };
  [IPC_COMMANDS.FS_LIST_DRIVES]: {
    request: EmptyRequest | void;
    response: {
      drives: DriveEntry[];
    };
  };
  [IPC_COMMANDS.FS_WATCH_DIRECTORY]: {
    request: { rootPath: string; recursive?: boolean };
    response: { watching: boolean; rootPath: string };
  };
  [IPC_COMMANDS.FS_UNWATCH_DIRECTORY]: {
    request: { rootPath?: string; recursive?: boolean };
    response: { watching: boolean };
  };
  [IPC_COMMANDS.FS_DROP_KINDS]: {
    request: { paths: string[] };
    response: ('file' | 'folder' | null)[];
  };
  [IPC_COMMANDS.FS_DRAG]: {
    request: { paths: string[] };
    response: boolean;
  };
  [IPC_COMMANDS.FS_TOOLS]: {
    request: FileToolRequest;
    response: FileToolResult;
  };
  [IPC_COMMANDS.FS_COPY_ENTRY]: {
    request: { sourcePath: string; targetDir: string; targetRoot?: string };
    response: { newPath: string };
  };
  [IPC_COMMANDS.FS_MOVE_ENTRY]: {
    request: { sourcePath: string; targetDir: string; entryName?: string };
    response: { moved: boolean; oldPath: string; newPath: string; simulated: boolean };
  };
  [IPC_COMMANDS.FS_RENAME_ENTRY]: {
    request: { sourcePath: string; newName: string };
    response: { renamed: boolean; oldPath: string; newPath: string };
  };
  [IPC_COMMANDS.FS_CREATE_DIR]: {
    request: { parentPath: string; name: string };
    response: { created: boolean; path: string };
  };
  [IPC_COMMANDS.FS_DELETE_ENTRY]: {
    request: { paths: string[]; permanent?: boolean };
    response: { deleted: boolean; paths: string[]; permanent: boolean };
  };
  [IPC_COMMANDS.FS_REMOVE_EMPTY_DIR]: {
    request: { path: string };
    response: { removed: boolean; path: string };
  };
  [IPC_COMMANDS.FS_REVEAL_ENTRY]: {
    request: { path: string };
    response: { revealed: boolean; path: string };
  };
  [IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT]: {
    request: { generation: number; items: ThumbTaskDescriptor[] };
    response: { accepted: number; generation: number };
  };
  [IPC_COMMANDS.THUMB_REQUEST_BATCH]: {
    request: { generation?: number; items: ThumbTaskDescriptor[]; silent?: boolean };
    response: { queued: number };
  };
  [IPC_COMMANDS.THUMB_CACHE]: {
    request: { action: 'stats' | 'clear' };
    response: { files: number; bytes: number; removed: number; failed: number };
  };
  [IPC_COMMANDS.THUMB_SET_PROJECT_ROOT]: {
    request: { rootPath: string | null };
    response: { rootPath: string | null; cacheDir: string | null };
  };
  [IPC_COMMANDS.ARCHIVE_LIST_ENTRIES]: {
    request: { archivePath: string; imagesOnly?: boolean };
    response: { archivePath: string; entries: ArchiveEntry[]; totalEntries: number };
  };
  [IPC_COMMANDS.FS_OPEN_ENTRY]: {
    request: { path: string };
    response: { opened: boolean; path: string };
  };
  [IPC_COMMANDS.FS_CLIPBOARD_SET]: {
    request: { paths: string[]; mode: 'copy' | 'cut' };
    response: { supported: boolean; ok: boolean };
  };
  [IPC_COMMANDS.FS_CLIPBOARD_GET]: {
    request: EmptyRequest | void;
    response: { supported: boolean; mode: 'copy' | 'cut' | null; paths: string[] };
  };
  [IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES]: {
    request: EmptyRequest | void;
    response: { supported: boolean; hasFiles: boolean; sequence: number };
  };
  [IPC_COMMANDS.SHELL_BUILD_MENU]: {
    request: ShellMenuTargetRequest;
    response: ShellBuildMenuResponse;
  };
  [IPC_COMMANDS.SHELL_FILL_DEFERRED]: {
    request: { sessionId: number };
    response: { submenus: ShellDeferredSubmenu[] };
  };
  [IPC_COMMANDS.SHELL_INVOKE_MENU]: {
    request: { sessionId: number; itemId: number; screenX?: number; screenY?: number };
    response: ShellMenuInvokeResponse;
  };
  [IPC_COMMANDS.SHELL_RELEASE_MENU]: {
    request: { sessionId: number };
    response: { released: boolean };
  };
  [IPC_COMMANDS.SHELL_SHOW_NATIVE_MENU]: {
    request: ShellMenuTargetRequest & { screenX: number; screenY: number };
    response: ShellShowNativeMenuResponse;
  };
  [IPC_COMMANDS.SHELL_LIST_OPEN_WITH]: {
    request: { paths: string[] };
    response: ShellListOpenWithResponse;
  };
  [IPC_COMMANDS.SHELL_INVOKE_OPEN_WITH]: {
    request: { ext: string; handlerId: string; paths: string[] };
    response: { invoked: boolean };
  };
  [IPC_COMMANDS.SHELL_INVOKE_VERB]: {
    request: ShellMenuTargetRequest & { verb: string; screenX?: number; screenY?: number };
    response: { invoked: boolean };
  };
  [IPC_COMMANDS.INTEL_ANALYZE_PROJECT]: {
    request: { rootPath: string; config?: ProjectIntelligenceConfig };
    response: IntelligenceSnapshot;
  };
  [IPC_COMMANDS.INTEL_GET_SNAPSHOT]: {
    request: { rootPath: string };
    response: IntelligenceSnapshot | null;
  };
  [IPC_COMMANDS.INTEL_SET_CONFIG]: {
    request: { rootPath: string; config: ProjectIntelligenceConfig };
    response: IntelligenceSnapshot;
  };
  [IPC_COMMANDS.INTEL_GET_DEFAULT_RULES]: {
    request: EmptyRequest | void;
    response: FolderRule[];
  };
  [IPC_COMMANDS.INTEL_SET_DEFAULT_RULES]: {
    request: { rules: FolderRule[] };
    response: FolderRule[];
  };
  [IPC_COMMANDS.LIBRARY_SCAN]: {
    request: { path: string; root: boolean };
    response: unknown;
  };
  [IPC_COMMANDS.LIBRARY_EXTRACT]: {
    request: { endpoint: string; model: string; key: string; prompt: string; sample: string };
    response: string;
  };
  [IPC_COMMANDS.LIBRARY_ARCHIVE]: {
    request: Record<string, unknown>;
    response: unknown;
  };
  [IPC_COMMANDS.LIBRARY_DRAG]: {
    request: { root: string; rel: string } | { root: string; rels: string[]; offline: boolean; folderFiles?: string[] };
    response: boolean;
  };
  [IPC_COMMANDS.LIBRARY_EAGLE]: {
    request: { action: string; root: string; rel?: string };
    response: { current: string; cache: string };
  };
  [IPC_COMMANDS.LIBRARY_TOOLS]: {
    request: Record<string, unknown>;
    response: unknown;
  };
  [IPC_COMMANDS.LIBRARY_PROGRESS]: {
    request: EmptyRequest | void;
    response: string;
  };
  [IPC_COMMANDS.LIBRARY_PROGRESS_SNAPSHOT]: {
    request: { taskId?: string } | EmptyRequest | void;
    response: unknown;
  };
  [IPC_COMMANDS.TRACEDRAW_TOOLS]: {
    request: TraceDrawToolsRequest;
    response: TraceDrawToolsSnapshot;
  };
  [IPC_COMMANDS.TRACEDRAW_PING]: {
    request: EmptyRequest | void;
    response: TraceDrawPingResponse;
  };
  [IPC_COMMANDS.TRACEDRAW_INSPECT]: {
    request: { path: string };
    response: TraceDrawInspectResult;
  };
  [IPC_COMMANDS.TRACEDRAW_RUN_SCRIPT]: {
    request: {
      path?: string | null;
      script?: string;
      templateId?: string;
      params?: Record<string, unknown>;
    };
    response: unknown;
  };
  [IPC_COMMANDS.TRACEDRAW_EXPORT]: {
    request: {
      path: string;
      outputPath: string;
      format?: string;
      pageIndex?: number;
      dpi?: number;
    };
    response: unknown;
  };
  [IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT]: {
    request: Pick<TraceDrawBatchGenerateRequest, 'rows' | 'grid'>;
    response: string;
  };
  [IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE]: {
    request: TraceDrawBatchGenerateRequest;
    response: TraceDrawBatchGenerateResponse;
  };
  [IPC_COMMANDS.PUBLIC_ARCHIVE_LOAD]: {
    request: EmptyRequest | void;
    response: { filePath: string; store: PublicArchiveStoreFile };
  };
  [IPC_COMMANDS.PUBLIC_ARCHIVE_SAVE]: {
    request: { store: PublicArchiveStoreFile; expectedUpdatedAt?: string };
    response: { saved: boolean; filePath: string; store: PublicArchiveStoreFile };
  };
  [IPC_COMMANDS.PUBLIC_ARCHIVE_SET_DIRECTORY]: {
    request: { directory: string };
    response: { filePath: string; store: PublicArchiveStoreFile };
  };
  [IPC_COMMANDS.PUBLIC_ARCHIVE_IMPORT]: {
    request: { directory: string; paths?: string[]; group: string; tags: string[]; batchId: string; timestamp: string };
    response: { store: PublicArchiveStoreFile; count: number };
  };
  [IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE]: {
    request: { path: string; scanTemplate?: boolean; templateScanner?: TemplateScanSelection };
    response: {
      path: string;
      exists: boolean;
      fileMeta?: PublicArchiveFileMeta;
      templateSlots?: TemplateSlotDescriptor[];
      scanWarning?: string;
    };
  };
  [IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE]: {
    request: { kind?: PublicArchiveKind | 'eaglepack' | 'extensionzip' | 'extensioninput' };
    response: { cancelled: boolean; path: string | null };
  };
  [IPC_COMMANDS.ASSET_VAULT_LIST]: {
    request: EmptyRequest | void;
    response: { activeVaultId: string | null; vaults: AssetVaultInfo[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_CREATE_OR_OPEN]: {
    request: { directory: string; name?: string };
    response: { vault: AssetVaultInfo; vaults: AssetVaultInfo[]; migratedLegacy: boolean };
  };
  [IPC_COMMANDS.ASSET_VAULT_SWITCH]: {
    request: { vaultId: string };
    response: { vault: AssetVaultInfo; vaults: AssetVaultInfo[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_REMOVE_FROM_LIST]: {
    request: { vaultId: string };
    response: { activeVaultId: string | null; vaults: AssetVaultInfo[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_ADD_SOURCE]: {
    request: {
      mode?: AssetStorageMode;
      kind?: 'watch_folder' | 'pinned';
      path: string;
      name?: string;
      watchEnabled?: boolean;
      tags?: string[];
      category?: string;
      folderIds?: string[];
    };
    response: { source: AssetSourceRoot; taskId: string };
  };
  [IPC_COMMANDS.ASSET_VAULT_REMOVE_SOURCE]: {
    request: { vaultId: string; sourceId: string; removeEntries?: boolean };
    response: { removed: boolean; removedEntries: number };
  };
  [IPC_COMMANDS.ASSET_VAULT_RESCAN_SOURCE]: {
    request: { sourceId?: string };
    response: { taskId: string };
  };
  [IPC_COMMANDS.ASSET_VAULT_QUERY_LAYOUT]: {
    request: { query: AssetVaultQuery };
    response: { vaultId: string; totalCount: number; items: AssetLayoutItem[]; elapsedMs: number; searchNotice?: string; diagnostics?: AssetSearchDiagnostics; parsedFilters?: AssetParsedFilter[]; matchReasons?: Record<string, string[]> };
  };
  [IPC_COMMANDS.ASSET_VAULT_FETCH_WINDOW]: {
    request: { ids: string[] };
    response: { vaultId: string; entries: PublicArchiveEntry[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_GET_FACETS]: {
    request: EmptyRequest | void;
    response: AssetVaultFacets;
  };
  [IPC_COMMANDS.ASSET_VAULT_BATCH_MUTATE]: {
    request: AssetBatchMutation;
    response: { updated: number; removed: number };
  };
  [IPC_COMMANDS.ASSET_VAULT_MANAGE_FOLDERS]: {
    request: ManageFoldersRequest;
    response: { folders: VirtualFolder[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_MANAGE_SMART_FOLDERS]: {
    request: ManageSmartFoldersRequest;
    response: { smartFolders: SmartFolder[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_RELINK_MISSING]: {
    request: { searchDirs?: string[] };
    response: { checked: number; relinked: number; offlineUpdated: number };
  };
  [IPC_COMMANDS.ASSET_VAULT_IMPORT_EAGLE_PACK]: {
    request: EagleVaultImportRequest;
    response: EagleVaultImportResult;
  };
  [IPC_COMMANDS.ASSET_VAULT_INDEX_EAGLE_LIBRARY]: {
    request: EagleVaultImportRequest;
    response: EagleVaultImportResult;
  };
  [IPC_COMMANDS.ASSET_VAULT_RELINK_EAGLE_LIBRARY]: {
    request: { vaultId: string; sourceId: string; path: string };
    response: EagleVaultImportResult;
  };
  [IPC_COMMANDS.ASSET_VAULT_IMPORT_MANAGED]: {
    request: { paths?: string[]; group?: string; tags?: string[]; folderIds?: string[]; link?: boolean; vaultId?: string };
    response: { count: number; entries: PublicArchiveEntry[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_DELETE_FILES]: {
    request: { ids: string[]; permanent?: boolean };
    response: { deleted: number; failed: Array<{ id: string; error: string }> };
  };
  [IPC_COMMANDS.ASSET_VAULT_MANAGE_TAG_GROUPS]: {
    request: ManageTagGroupsRequest;
    response: { tagGroups: import('./domain').TagGroup[]; affected: number };
  };
  [IPC_COMMANDS.ASSET_VAULT_FIND_DUPLICATES]: {
    request: EmptyRequest;
    response: { groups: DuplicateGroup[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_MERGE_DUPLICATES]: {
    request: MergeDuplicatesRequest;
    response: { merged: number; removed: number };
  };
  [IPC_COMMANDS.ASSET_VAULT_BATCH_RENAME]: {
    request: BatchRenameRequest;
    response: { items: BatchRenameResultItem[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_IMPORT_CLIPBOARD_IMAGE]: {
    request: ImportClipboardImageRequest;
    response: { entry: PublicArchiveEntry };
  };
  [IPC_COMMANDS.ASSET_VAULT_EMPTY_TRASH]: {
    request: EmptyRequest;
    response: { removed: number };
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_GET_CONFIG]: {
    request: EmptyRequest | void;
    response: AssetAiConfig;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_SET_CONFIG]: {
    request: AssetAiConfig;
    response: AssetAiConfig;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_PROBE_LMSTUDIO]: {
    request: { endpoint?: string; apiKey?: string; autoStart?: boolean };
    response: AssetAiProbeResponse;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_START_INDEX]: {
    request: AssetAiStartIndexRequest;
    response: AssetAiStatusSnapshot;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_CONTROL]: {
    request: AssetAiControlRequest;
    response: AssetAiStatusSnapshot;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_STATUS]: {
    request: {vaultId?: string | null} | void;
    response: AssetAiStatusSnapshot;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_GET_ENTRY]: {
    request: { vaultId?:string|null; entryId: string };
    response: { detail: AssetAiEntryDetail | null; stages?: AssetAiStage[] };
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_SELF_TEST]: {
    request: AssetAiSelfTestRequest;
    response: AssetAiSelfTestReport;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_TOOLS]: {
    request: {vaultId: string; action: 'read'|'save'|'preview'|'compare'; policy?: AssetAiPolicy; ids?: string[]; models?: string[]; query?: string};
    response: AssetAiToolsResult;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_REVIEW]: {
    request: AssetAiReviewOptions & {vaultId:string;action:'list'|'accept'|'reject'|'edit';ids?:number[];entryId?:string};
    response: AssetAiReviewResponse;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_FOLDERS]: {
    request: AssetAiFolderMaintenanceRequest;
    response: AssetAiFolderMaintenancePreview;
  };
  [IPC_COMMANDS.ASSET_VAULT_AI_ROLLBACK]: {
    request: AssetAiRollbackRequest;
    response: { removed: number };
  };
  [IPC_COMMANDS.REVIEW_EXPORT_PDF]: {
    request: ReviewExportPdfRequest;
    response: ReviewExportPdfResponse;
  };
  [IPC_COMMANDS.ORDER_INSPECT_FILE]: {
    request: { path: string };
    response: OrderInspectFileResponse;
  };
  [IPC_COMMANDS.ORDER_EXECUTE_PACK]: {
    request: OrderPackRequest;
    response: OrderPackResponse;
  };
  [IPC_COMMANDS.ORDER_MCP_CONFIG]: {
    request: EmptyRequest | void;
    response: OrderMcpConfigResponse;
  };
  [IPC_COMMANDS.APPS_MANAGE]: {
    request: ManagedAppsRequest;
    response: ManagedAppsSnapshot;
  };
}

export interface IpcEventMap {
  [IPC_EVENTS.FS_CHUNK_READY]: {
    taskId: string;
    rootPath: string;
    entries: IndexedEntrySummary[];
    totalIndexed: number;
    windowTruncated: boolean;
  };
  [IPC_EVENTS.FS_SCAN_COMPLETE]: {
    taskId: string;
    rootPath: string;
    totalIndexed: number;
    emittedCount: number;
    elapsedMs: number;
    cancelled: boolean;
  };
  [IPC_EVENTS.FS_ITEMS_CHANGED]: {
    rootPath: string;
    changes: FsChangeEvent[];
    rescanRequired: boolean;
  };
  [IPC_EVENTS.THUMB_BATCH_READY]: {
    generation: number;
    items: ThumbReadyItem[];
  };
  [IPC_EVENTS.QUICKLOOK_TARGET_CHANGED]: {
    item: CanvasItem | null;
  };
  [IPC_EVENTS.INTEL_SNAPSHOT_READY]: {
    rootPath: string;
    snapshot: IntelligenceSnapshot;
  };
  [IPC_EVENTS.LIBRARY_PROGRESS]: {
    message: string;
    snapshot: unknown;
  };
  [IPC_EVENTS.TRACEDRAW_PROGRESS]: {
    message: string;
  };
  [IPC_EVENTS.REVIEW_PROGRESS]: {
    message: string;
  };
  [IPC_EVENTS.ORDER_PROGRESS]: {
    message: string;
  };
  [IPC_EVENTS.APPS_PROGRESS]: {
    appId: string;
    message: string;
  };
  [IPC_EVENTS.ASSET_VAULT_SCAN_PROGRESS]: AssetVaultScanProgressPayload;
  [IPC_EVENTS.ASSET_VAULT_ENTRIES_CHANGED]: AssetVaultEntriesChangedPayload;
  [IPC_EVENTS.ASSET_VAULT_VAULT_SWITCHED]: AssetVaultSwitchedPayload;
  [IPC_EVENTS.ASSET_VAULT_AI_PROGRESS]: AssetAiProgressPayload;
}

export interface IpcPushEnvelope {
  event: keyof IpcEventMap;
  payload: unknown;
}

export interface TypedIpcPushEnvelope<K extends keyof IpcEventMap = keyof IpcEventMap> {
  event: K;
  payload: IpcEventMap[K];
}

export interface FrontendEventMap {
  'archive:collect': { paths: string[]; group?: string; tag?: string };
  'canvas:items-added': { items: CanvasItem[] };
  'canvas:items-updated': { items: CanvasItem[] };
  'canvas:items-removed': { ids: string[] };
  'canvas:relations-changed': { relations: CanvasRelation[] };
  'canvas:selection-changed': { selectedIds: string[] };
  'canvas:drag-positions': { positions: Array<{ id: string; position: Point2D }> };
  'viewport:changed': { viewport: Viewport };
  'workspace:switched': { workspaceId: string };
  'nav:open-browse': { path: string; newTab?: boolean };
  'nav:open-project': { path: string };
  'intent:move-items': { moves: Array<{ id: string; position: Point2D }> };
  'intent:resize-items': { resizes: Array<{ id: string; size: Size2D; position?: Point2D }> };
  'intent:connect-items': {
    sourceId: string;
    targetId: string;
    kind?: CanvasRelation['kind'];
    sourceHandle?: string | null;
    targetHandle?: string | null;
  };
  'intent:select-items': { ids: string[]; additive?: boolean };
  'intent:remove-items': { ids: string[] };
  'intent:expand-archive': { itemId: string; archivePath: string };
  'intent:add-items': { items: CanvasItem[]; relations?: CanvasRelation[]; select?: boolean };
  'intent:update-items': { patches: Array<{ id: string } & Partial<CanvasItem>> };
  'intent:set-relations': { relations: CanvasRelation[] };
  'intent:remove-relations': { ids: string[] };
  'intent:reparent-items': {
    reparents: Array<{ id: string; parentGroupId: string | null; position: Point2D }>;
  };
  'intent:insert-on-relation': { relationId: string; item: CanvasItem };
  'intent:duplicate-items': { ids: string[]; offset?: Point2D };
  'intent:fit-view': { padding?: number; nodeIds?: string[] };
  'intent:open-subfolder': { parentFolderId: string; subFolder: CanvasItem; path?: CanvasItem[] };
  'intent:collapse-subfolder': { subFolderId: string };
  'intent:toggle-folder-collapse': { itemId: string };
  'intent:set-folder-collapse': { itemId: string; collapsed: boolean };
  'lineage:changed': {
    selectedIds: string[];
    ancestorIds: string[];
    descendantIds: string[];
    upstreamRelationIds: string[];
    downstreamRelationIds: string[];
    nodes: Array<{ id: string; role: string; opacity: number }>;
    relations: Array<{ id: string; role: 'upstream' | 'downstream' | 'dimmed' }>;
  };
  'folder-container:changed': { collapsedIds: string[]; changedId: string | null };
  'canvas:history-changed': {
    canUndo: boolean;
    canRedo: boolean;
    pastCount: number;
    futureCount: number;
  };
  'canvas:connection-rejected': { sourceId: string; targetId: string; reason: string };
}

export type ShellMenuTargetKind = 'items' | 'one' | 'background';

export type ShellMenuOutcome =
  | 'dismissed'
  | 'rename'
  | 'invoked'
  | 'openLocation'
  | 'newFolder'
  | 'newFile';

export interface ShellMenuTargetRequest {
  targetKind: ShellMenuTargetKind;
  paths: string[];
  dir?: string | null;
  extended?: boolean;
}

export interface ShellMenuItem {
  id: number;
  label: string;
  hint: string | null;
  mnemonic: string | null;
  verb: string;
  iconDataUrl: string | null;
  iconMonochrome: boolean;
  enabled: boolean;
  checked: boolean;
  separator: boolean;
  children: ShellMenuItem[];
  deferred: number | null;
}

export interface ShellBuildMenuResponse {
  supported: boolean;
  sessionId: number | null;
  items: ShellMenuItem[];
  reason?: string | null;
}

export interface ShellDeferredSubmenu {
  deferredId: number;
  items: ShellMenuItem[];
}

export interface ShellMenuInvokeResponse {
  outcome: ShellMenuOutcome;
  verb?: string | null;
  path?: string | null;
}

export interface ShellShowNativeMenuResponse extends ShellMenuInvokeResponse {
  supported: boolean;
}

export interface ShellOpenWithApp {
  name: string;
  id: string;
  iconDataUrl: string | null;
  iconMonochrome: boolean;
}

export interface ShellListOpenWithResponse {
  supported: boolean;
  ext: string | null;
  apps: ShellOpenWithApp[];
}

export type FrontendEventName = keyof FrontendEventMap;

export interface FileToolRequest {
  op: 'status'|'cancel'|'sequence'|'complete'|'details'|'size'|'locks'|'hash'|'preview'|'ocr'|'compare'|'duplicates'|'usage'|'everything'|'bin'|'restore'|'interrupted'|'resume'|'discard'|'rename'|'applyRename'|'organize'|'applyOrganize'|'transfer'|'branchFile'|'createFile'|'zip'|'unzip'|'openTerminal';
  job?: string; paths?: readonly string[]; target?: string; mode?: string; query?: string;
  hidden?: boolean; replace?: string; key?: string; expected?: string[];
}
export interface DiskChange { from: string; to: string }
export interface FileToolResult {
  text?: string; newPath?: string; paths?: string[]; changes?: DiskChange[]; changed?: boolean;
  rows?: {label:string; value:string; key?:string; time?:number; path?:string; rect?:number[]}[];
  done?:number; total?:number; sequence?:number; conflict?:boolean; canReplace?:boolean;
  canMerge?:boolean; isDir?:boolean; srcSize?:number; dstSize?:number; srcMtime?:number; dstMtime?:number;
}

export type TraceDrawToolSource = 'custom' | 'managed' | 'system' | 'none';

export interface TraceDrawToolStatus {
  installed: boolean;
  source: TraceDrawToolSource;
  path: string | null;
  version: string | null;
  managedPath: string | null;
  customPath: string | null;
  homepage: string;
}

export interface TraceDrawToolsSnapshot {
  tracedraw: TraceDrawToolStatus;
  settings: {
    mirrorPrefix: string;
    customTracedrawPath: string | null;
  };
  message?: string;
  cancelled?: boolean;
  openedUrl?: string;
}

export interface TraceDrawToolsRequest {
  action:
    | 'status'
    | 'install'
    | 'pickCustomPath'
    | 'setCustomPath'
    | 'clearCustomPath'
    | 'saveSettings'
    | 'reveal'
    | 'openHomepage';
  mirrorPrefix?: string;
  customTracedrawPath?: string;
}

export interface TraceDrawMcpToolInfo {
  name: string;
  description?: string;
}

export interface TraceDrawPingResponse {
  ok: boolean;
  path: string;
  version: string | null;
  protocolVersion: string | null;
  tools: TraceDrawMcpToolInfo[];
}

export interface TraceDrawInspectResult {
  path: string;
  raw: unknown;
}

export interface TraceDrawBatchGenerateRow {
  id: string;
  enabled: boolean;
  outputFormat: 'cdr' | 'psd' | 'tracedraw';
  saveToProject?: boolean;
  layout?: 'blank' | 'material' | 'poster' | 'text' | 'archive';
  templatePath?: string | null;
  outputName: string;
  targetSubdir: string;
  values: Record<string, string | number | boolean>;
  widthMm?: number;
  heightMm?: number;
  dpi?: number;
  fitToA3?: boolean;
  groupName?: string;
  paletteColors?: string[];
  exportPreview?: boolean;
}

export interface TraceDrawBatchGenerateRequest {
  /** Explicit existing destination for a headless template grid without a project. */
  standaloneOutputDir?: string;
  /** Optional explicit filename for one combined grid (.tdraw). */
  batchFileName?: string;
  grid?: { columns: number; gapX: number; gapY: number; margin: number };
  projectRoot: string;
  createDirs: string[];
  rows: TraceDrawBatchGenerateRow[];
}

export interface TraceDrawBatchGenerateRowResult {
  rowId: string;
  ok: boolean;
  outputPath: string | null;
  previewPath: string | null;
  error: string | null;
}

export interface TraceDrawBatchGenerateResponse {
  createdDirs: string[];
  results: TraceDrawBatchGenerateRowResult[];
  succeeded: number;
  failed: number;
}

export interface ReviewExportPdfRequest {
  outputDir: string;
  baseName: string;
  pages: Array<{ path: string; title?: string }>;
  orientation: 'landscape' | 'portrait';
  maxSizeMb?: number;
  autoVersion?: boolean;
}

export interface ReviewExportPdfResponse {
  outputPath: string;
  pageCount: number;
  sizeBytes: number;
  usedDpi: number;
  usedQuality: number;
  version: number;
  warnings: string[];
}

export interface OrderInspectFileResponse {
  path: string;
  ext: string;
  exists: boolean;
  widthPx?: number | null;
  heightPx?: number | null;
  dpiX?: number | null;
  dpiY?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  pageCount?: number | null;
  warning?: string | null;
}

export interface OrderPackRowInput {
  id: string;
  enabled: boolean;
  name: string;
  widthMm?: number | null;
  heightMm?: number | null;
  quantity: number;
  unit: string;
  material: string;
  note: string;
  productionFiles: string[];
  previewScreenshots: string[];
  convertToCurves: boolean;
  autoAnnotate: boolean;
}

export interface OrderPackRequest {
  projectRoot: string;
  outputSubdir: string;
  batchName: string;
  recipient: string;
  createZip: boolean;
  rows: OrderPackRowInput[];
}

export interface OrderPackResponse {
  batchDir: string;
  manifestPath: string;
  zipPath: string | null;
  copiedFiles: number;
  warnings: string[];
}

export interface OrderMcpConfigResponse {
  executablePath: string;
  headlessConfigJson: string;
  windowBridgeHint: string;
}

export type AppCategory = 'builtin' | 'system' | 'dev' | 'productivity' | 'custom';

export type AppDownloadSource =
  | {
      kind: 'githubRelease';
      owner: string;
      repo: string;
      assetPatterns: string[];
      includePrerelease: boolean;
      releaseTag?: string | null;
    }
  | {
      kind: 'directUrl';
      downloadUrl: string;
      fileName?: string | null;
    }
  | {
      kind: 'manualPage';
      downloadPageUrl: string;
    };

export type AppInstallKind =
  | 'auto'
  | 'portableExe'
  | 'portableZip'
  | 'installerExe'
  | 'installerMsi'
  | 'manual';

export type AppIntegrationKind = 'none' | 'zpaq' | 'winfsp' | 'tracedraw' | 'lmstudio';

export interface ManagedAppSpec {
  id: string;
  name: string;
  category: AppCategory;
  description: string;
  homepageUrl: string;
  builtin?: boolean;
  integrationKind?: AppIntegrationKind;
  source: AppDownloadSource;
  installKind?: AppInstallKind;
  executableName?: string | null;
  systemPaths?: string[];
  launchArgs?: string[];
  notes?: string | null;
}

export interface ManagedReleaseAsset {
  id: number;
  name: string;
  size: number;
  digest?: string | null;
  recommended: boolean;
}
export interface ManagedReleaseSelection {
  appId: string;
  tag: string;
  assets: ManagedReleaseAsset[];
}
export interface ManagedDownloadedAsset {
  name: string;
  tag: string;
  size: number;
  kind: AppInstallKind;
  path: string;
  digest?: string | null;
}
export interface ManagedAppStatus {
  spec: ManagedAppSpec;
  installed: boolean;
  source: 'custom' | 'managed' | 'system' | 'localfolio' | 'none';
  path: string | null;
  managedDir: string;
  customPath: string | null;
  installedVersion: string | null;
  latestVersion: string | null;
  latestReleaseUrl: string | null;
  downloaded?: ManagedDownloadedAsset | null;
  hasUpdate: boolean;
  launchable: boolean;
  /** A normal close request only for directly managed GUI instances of this session. */
  closeOnExit: boolean;
  /** Backend-owned lifecycle classification, separate from the catalog category. */
  lifecycleKind: 'collaborative' | 'independent' | 'internal';
  closeOnExitSupported: boolean;
  minimumVersion: string | null;
  versionOk: boolean;
  error: string | null;
}

export interface ManagedAppsSettings {
  storageDir: string;
  defaultStorageDir: string;
  mirrorPrefix: string;
}

export interface ManagedAppsSnapshot {
  apps: ManagedAppStatus[];
  settings: ManagedAppsSettings;
  message?: string;
  cancelled?: boolean;
  openedUrl?: string;
  resolvedApp?: ManagedAppSpec;
  releaseSelection?: ManagedReleaseSelection;
}

export interface ManagedAppsRequest {
  action:
    | 'status'
    | 'saveSettings'
    | 'pickStorageDir'
    | 'openStorageDir'
    | 'checkUpdate'
    | 'checkAllUpdates'
    | 'listReleaseAssets'
    | 'downloadReleaseAsset'
    | 'installDownloaded'
    | 'revealDownload'
    | 'install'
    | 'launch'
    | 'setCloseOnExit'
    | 'pickCustomPath'
    | 'setCustomPath'
    | 'clearCustomPath'
    | 'uninstall'
    | 'clearAppData'
    | 'openInstalledApps'
    | 'reveal'
    | 'openHomepage'
    | 'upsertCustomApp'
    | 'removeCustomApp'
    | 'resolveGithubUrl'
    | 'addFromGithubUrl';
  appId?: string;
  closeOnExit?: boolean;
  mirrorPrefix?: string;
  storageDir?: string;
  customPath?: string;
  githubUrl?: string;
  releaseTag?: string;
  assetId?: number;
  app?: ManagedAppSpec;
}

// ── Unified Asset Vault DTOs ─────────────────────────────────────────

export interface AssetVaultInfo {
  id: string;
  name: string;
  dir: string;
  active: boolean;
  entryCount: number;
  exists: boolean;
}

export interface AssetLayoutItem {
  id: string;
  aspectRatio: number;
  thumbState: AssetThumbState;
  isDir: boolean;
  ext: string;
  kind: PublicArchiveKind;
  storageMode: AssetStorageMode;
  status: AssetOnlineStatus;
  thumbKey?: string | null;
  thumbProviderVer?: string | null;
  rev: string;
}

export interface EagleVaultImportRequest {
  vaultId: string;
  path: string;
  folderId?: string | null;
}

export interface EagleVaultImportResult {
  sourceId: string | null;
  imported: number;
  existing: number;
  missing: number;
  folders: number;
}

export interface AssetParsedFilter {
  kind: 'aspect' | 'color' | 'format' | 'size';
  label: string;
  ranges: [number, number][];
}

export interface AssetVaultQuery {
  query?: string;
  sourceId?: string | null;
  folderId?: string | null;
  smartFolderId?: string | null;
  collection?: string | null;
  category?: string | null;
  tags?: string[];
  tagMode?: 'and' | 'or';
  excludeTags?: string[];
  ext?: string | null;
  kind?: PublicArchiveKind | null;
  storageMode?: AssetStorageMode | null;
  status?: AssetOnlineStatus | null;
  minRating?: number | null;
  colorHex?: string | null;
  colorTolerance?: number | null;
  aspectFilter?: 'any' | 'landscape' | 'portrait' | 'square' | null;
  sortBy?: 'updatedAt' | 'createdAt' | 'title' | 'sizeBytes' | 'rating' | 'color' | null;
  sortDir?: 'asc' | 'desc' | null;
  unclassified?: boolean | null;
  untagged?: boolean | null;
  trashed?: boolean | null;
  includeSubfolders?: boolean | null;
  mediaCategory?: string | null;
  minWidthPx?: number | null;
  maxWidthPx?: number | null;
  minHeightPx?: number | null;
  maxHeightPx?: number | null;
  minSizeBytes?: number | null;
  maxSizeBytes?: number | null;
  dateField?: 'createdAt' | 'updatedAt' | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  sourceDomain?: string | null;
  hasNote?: boolean | null;
  similarToEntryId?: string | null;
  similarMaxDistance?: number | null;
  searchMode?: 'keyword' | 'hybrid' | 'semantic' | null;
  aiStatus?:
    | 'indexed'
    | 'unindexed'
    | 'l1_only'
    | 'l2_ready'
    | 'failed'
    | 'image_ready'
    | 'text_ready'
    | 'ocr_ready'
    | 'review'
    | 'stale'
    | null;
  imageSimilarToEntryId?: string | null;
  similarityFacet?: AssetSimilarityFacet | null;
  confirmedOnly?: boolean;
  styleSimilarToEntryId?: string | null;
  referenceImageBase64?: string | null;
  aiAttribute?: string | null;
  semanticSimilarToEntryId?: string | null;
}

export interface AssetAiReviewOptions {
  kind?: 'tag'|'category'|'folder';
  minConfidence?: number;
  offset?: number;
  limit?: number;
  editedValue?: string;
}
export interface AssetAiSuggestion {
  /** Only present for an unedited suggestion with an explicit model-reported score. */
  modelConfidence?: number|null;
  currentTags?: string[];
  currentCategory?: string;
  currentFolderLabels?: string[];
  thumbState?: AssetLayoutItem['thumbState'];
  thumbRevision?: string|null;
  id: number;
  entryId: string;
  title: string;
  kind: string;
  value: string;
  label: string;
  confidence: number;
}
export interface AssetAiReviewResponse {
  tagChoices?: string[];
  folderChoices?: {id:string;label:string}[];
  items: AssetAiSuggestion[];
  total: number;
}
export type AssetSimilarityFacet = 'style'|'subject'|'composition'|'materials'|'palette';
export interface AssetSearchDiagnostics {
  scope: number; weak: number; filtered: number; vector: number; aligned: number; lexical: number; candidates: number; reranked: boolean;
}
export interface AssetAiPolicy {
  groups: {name: string; description: string; limit: number; minimum: number; terms: string[]}[];
  categories: string[];
  excluded: string[];
  useExamples: boolean;
}
export interface AssetAiToolRow {
  title?: string; tags?: string[]; category?: string; examples?: string[];
  model?: string; hits?: [string,number][]; elapsed?: number; error?: string; ranking?: string[];
}
export type AssetAiSelfTestMode = 'baseline' | 'model';
export interface AssetAiSelfTestRequest {
  vaultId: string;
  mode: AssetAiSelfTestMode;
}
export interface AssetAiSelfTestCase {
  id: string;
  group: string;
  title: string;
  status: 'pass' | 'fail' | 'skip';
  elapsedMs: number;
  expected: string;
  actual: string;
  detail?: string;
}
export interface AssetAiSelfTestReport {
  suiteVersion: string;
  mode: AssetAiSelfTestMode;
  startedAt: string;
  elapsedMs: number;
  cases: AssetAiSelfTestCase[];
  metrics?: Record<string, number | string | null>;
}
export interface AssetAiToolsResult {
  policy?: AssetAiPolicy; captions?: number; sparse?: number; aligned?: number;
  missing?: number; members?: [string,string][]; rows?: AssetAiToolRow[];
  history?: {title:string;kind:string;action:string;value:string;original:string;createdAt:string}[];
}
export interface AssetAiConfig {
  rerankModel: string;
  compactText: boolean;
  imageModel: string;
  imageTextSearch: boolean;
  /** Existing installations continue to send data URL strings unless explicitly changed. */
  imageEmbeddingProtocol?: 'data-url' | 'openai-content';
  /** Model-specific prefix applied to text-to-image queries only. */
  imageQueryPrefix?: string;
  imageEndpoint: string;
  imageApiKey: string;
  autoIndex: boolean;
  autoIndexVaultId?: string | null;
  resourceMode: 'eco' | 'balanced' | 'fast' | 'idle';
  organizeMode: 'search' | 'review' | 'auto';
  deepFavorites: boolean;
  ocrDetail: boolean;
  endpoint: string;
  apiKey: string;
  lightVisionModel: string;
  fullVisionModel: string;
  embeddingModel: string;
  concurrency: number;
  autoStartLmStudio: boolean;
  autoWriteTags: boolean;
  autoWriteCategory: boolean;
  autoWriteFolders: boolean;
  allowNewTags: boolean;
  minConfidence: number;
  maxTagsPerEntry: number;
  lightThumbSize: number;
  fullThumbSize: number;
}

export type AssetAiIndexMode =
  | 'light'
  | 'full'
  | 'both'
  | 'reembed'
  | 'image'
  | 'incremental'
  | 'retry'
  | 'resume'
  | 'ocr'
  | 'favorites'
  | 'cleanup';

export interface AssetAiStartIndexRequest {
  vaultId?: string | null;
  mode: AssetAiIndexMode;
  entryIds?: string[];
  force?: boolean;
}

export interface AssetAiControlRequest {
  vaultId?: string | null;
  runId?: string | null;
  action: 'pause' | 'resume' | 'cancel';
}

/** Folder maintenance is never a whole-vault implicit action. The execution
 * token binds the exact preview to the vault, selection and cleanup options. */
export interface AssetAiFolderMaintenanceScope {
  vaultId: string;
  folderIds: string[];
  sourceIds: string[];
  includeSubfolders: boolean;
  removeAutomatic: boolean;
}

export type AssetAiFolderMaintenanceRequest = AssetAiFolderMaintenanceScope & (
  { action: 'preview'; token?: never } |
  { action: 'clear' | 'rebuild'; token: string }
);

export interface AssetAiFolderMaintenancePreview {
  matched: number;
  affected: number;
  suggestions: number;
  automatic: number;
  folderLinks: number;
  outsideFolders: number;
  token: string;
}

export interface AssetAiRollbackRequest {
  vaultId?: string | null;
  runId?: string;
  source?: 'ai_l1' | 'ai_l2' | 'all';
}

export interface AssetAiProbeResponse {
  lmstudioInstalled: boolean;
  exePath?: string | null;
  cliPath?: string | null;
  serverReachable: boolean;
  models: string[];
  visionCandidates: string[];
  embeddingCandidates: string[];
  imageEmbeddingCandidates?: string[];
  error?: string | null;
}

export interface AssetAiCounts {
  imageReady?: number;
  ocrReady?: number;
  stale?: number;
  embeddingFailed?: number;
  imageFailed?: number;
  pendingSuggestions?: number;
  previousReady?: number;
  totalEntries: number;
  l1Ready: number;
  l2Ready: number;
  embeddingReady: number;
  failed: number;
  unindexed: number;
}

export interface AssetAiRunSummary {
  runId: string;
  source: string;
  createdAt: string;
  count: number;
}

export interface AssetAiStatusSnapshot {
  vaultId?: string | null;
  resumable?: boolean;
  message?: string | null;
  running: boolean;
  paused: boolean;
  mode?: string | null;
  runId?: string | null;
  processed: number;
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  currentEntryTitle?: string | null;
  counts: AssetAiCounts;
  recentRuns: AssetAiRunSummary[];
}

export interface AssetAiProvenanceItem {
  kind: string;
  value: string;
  source: string;
  confidence: number;
  runId: string;
}

export interface AssetAiStage {
  stage: 'l1' | 'l2' | 'image' | 'text' | 'ocr';
  status: 'ready' | 'stale' | 'failed' | 'skipped';
  error?: string | null;
}
export interface AssetAiEntryDetail {
  entryId: string;
  l1Status?: string | null;
  l2Status?: string | null;
  l1Model?: string | null;
  l2Model?: string | null;
  caption?: string | null;
  ocrText?: string | null;
  structured: Record<string, unknown>;
  hasEmbedding: boolean;
  errorMsg?: string | null;
  updatedAt?: string | null;
  provenance: AssetAiProvenanceItem[];
}

export interface AssetAiProgressPayload {
  vaultId: string;
  runId: string;
  mode: string;
  phase: 'running' | 'paused' | 'done' | 'cancelled' | 'error';
  processed: number;
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  currentEntryTitle?: string | null;
  message?: string | null;
}

export interface AssetFacetCount {
  key: string;
  label?: string;
  count: number;
}

export interface AssetVaultFacets {
  vaultId: string;
  vaultName: string;
  vaultDir: string;
  totalCount: number;
  totalBytes: number;
  sources: Array<AssetSourceRoot & { count: number }>;
  virtualFolders: Array<VirtualFolder & { count: number }>;
  smartFolders: SmartFolder[];
  collections: AssetFacetCount[];
  categories: AssetFacetCount[];
  tags: AssetFacetCount[];
  exts: AssetFacetCount[];
  kinds: AssetFacetCount[];
  statuses: AssetFacetCount[];
  storageModes: AssetFacetCount[];
  unclassifiedCount: number;
  untaggedCount: number;
  trashedCount: number;
  tagGroups: import('./domain').TagGroup[];
  sourceDomains: AssetFacetCount[];
}

export interface AssetBatchMutation {
  ids: string[];
  addTags?: string[];
  removeTags?: string[];
  addFolderIds?: string[];
  removeFolderIds?: string[];
  setFolderIds?: string[];
  category?: string;
  rating?: number;
  note?: string;
  sourceUrl?: string;
  collection?: string;
  title?: string;
  trash?: boolean;
  restore?: boolean;
  annotations?: import('./domain').AssetAnnotation[];
  addUsageProject?: { name: string; rootPath: string };
  removeFromVault?: boolean;
}

export interface ManageFoldersRequest {
  action: 'create' | 'rename' | 'move' | 'update' | 'delete';
  id?: string;
  name?: string;
  parentId?: string | null;
  order?: number;
  color?: string | null;
  icon?: string | null;
  autoTags?: string[];
}

export interface ManageSmartFoldersRequest {
  action: 'upsert' | 'delete';
  id?: string;
  name?: string;
  filter?: Record<string, unknown>;
}

export interface AssetVaultScanProgressPayload {
  vaultId: string;
  taskId: string;
  sourceId: string;
  phase: 'scanning' | 'hashing' | 'extracting' | 'done' | 'error';
  processed: number;
  total?: number | null;
  message?: string | null;
}

export interface AssetVaultEntriesChangedPayload {
  vaultId: string;
  reason: 'scan' | 'mutate' | 'import' | 'thumb' | 'heal' | 'watch' | 'folders';
  ids?: string[];
}

export interface AssetVaultSwitchedPayload {
  vaultId: string;
  vaultName: string;
  vaultDir: string;
}

export interface ManageTagGroupsRequest {
  action:
    | 'create'
    | 'update'
    | 'delete'
    | 'assign'
    | 'unassign'
    | 'merge_tags'
    | 'prune_unused'
    | 'rename_tag'
    | 'delete_tag'
    | 'set_group';
  id?: string;
  name?: string;
  color?: string | null;
  order?: number;
  tags?: string[];
  targetTag?: string;
}

export interface DuplicateGroup {
  key: string;
  sizeBytes: number;
  fastHash: string;
  entries: import('./domain').PublicArchiveEntry[];
}

export interface MergeDuplicatesRequest {
  keeperId: string;
  removeIds: string[];
  trashRemoved?: boolean;
}

export interface BatchRenameRequest {
  ids: string[];
  template: string;
  startIndex?: number;
  padWidth?: number;
  renameManagedFiles?: boolean;
}

export interface BatchRenameResultItem {
  id: string;
  oldTitle: string;
  newTitle: string;
  newPath?: string | null;
  error?: string | null;
}

export interface ImportClipboardImageRequest {
  dataBase64: string;
  mimeType?: string;
  title?: string;
  group?: string;
  tags?: string[];
  folderIds?: string[];
}
