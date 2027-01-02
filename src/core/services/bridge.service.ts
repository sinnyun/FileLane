import { convertFileSrc, invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Service, type Context, type Events } from 'cordis';
import type { HostInfo, PluginsConfigFile, WorkspaceDocument } from '@shared/domain';
import {
  IPC_COMMANDS,
  IPC_EVENTS,
  type IpcCommandMap,
  type IpcCommandName,
  type IpcEventName,
  type IpcPushEnvelope,
} from '@shared/protocol';

export type MockIpcHandler<K extends IpcCommandName = IpcCommandName> = (
  request: IpcCommandMap[K]['request'],
) => IpcCommandMap[K]['response'] | Promise<IpcCommandMap[K]['response']>;

function createDefaultPluginsConfig(): PluginsConfigFile {
  return {
    version: 1,
    frontend: {},
    backend: {},
  };
}

function createEmptyWorkspace(name: string, rootPath: string | null): WorkspaceDocument {
  return {
    version: 1,
    name,
    rootPath,
    viewport: {
      x: 0,
      y: 0,
      zoom: 1,
      width: 1280,
      height: 720,
      bounds: { minX: 0, minY: 0, maxX: 1280, maxY: 720 },
    },
    items: [],
    relations: [],
    savedAt: new Date().toISOString(),
  };
}

function clonePluginsConfig(config: PluginsConfigFile): PluginsConfigFile {
  return {
    version: config.version,
    frontend: Object.fromEntries(
      Object.entries(config.frontend).map(([id, state]) => [id, { enabled: state.enabled }]),
    ),
    backend: Object.fromEntries(
      Object.entries(config.backend).map(([id, state]) => [id, { enabled: state.enabled }]),
    ),
  };
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const nativePushEvents = new Set<string>(Object.values(IPC_EVENTS));

function isNativePushEvent(value: unknown): value is IpcEventName {
  return typeof value === 'string' && nativePushEvents.has(value);
}

export class BridgeService extends Service {
  private pushListenerGeneration = 0;
  // Cordis returns a different contextual Proxy on successive service reads.
  // A primitive token identifies the actual bridge/native transport across them.
  readonly directoryWatchSession = Symbol('filelane.directory-watch');
  private readonly mockHandlers: Map<IpcCommandName, MockIpcHandler<IpcCommandName>> = new Map();
  private readonly mockWorkspaces: Map<string, WorkspaceDocument> = new Map();
  private mockPluginsConfig: PluginsConfigFile = createDefaultPluginsConfig();
  private mockHostInfo: HostInfo = {
    version: '0.1.0-web',
    appName: 'FileLane',
    platform: 'web',
    cacheDir: '/mock/cache',
    configDir: '/mock/config',
    enabledBackendPlugins: [],
  };
  private scanCounter = 0;

  constructor(ctx: Context) {
    super(ctx, 'bridge', true);
  }

  isTauri(): boolean {
    return isTauriRuntime();
  }

  setMockHandler<K extends IpcCommandName>(command: K, handler: MockIpcHandler<K>): () => void {
    const erased = handler as unknown as MockIpcHandler<IpcCommandName>;
    this.mockHandlers.set(command, erased);
    return () => {
      if (this.mockHandlers.get(command) === erased) {
        this.mockHandlers.delete(command);
      }
    };
  }

  async invoke<K extends IpcCommandName>(
    command: K,
    request: IpcCommandMap[K]['request'],
  ): Promise<IpcCommandMap[K]['response']> {
    const customHandler = this.mockHandlers.get(command);
    if (customHandler) {
      return (await customHandler(request)) as IpcCommandMap[K]['response'];
    }

    if (this.isTauri()) {
      // These Rust handlers deserialize unit (`(): null`), not an empty map.
      // Keep all other command payload formats unchanged.
      const isUnit = command === IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG ||
        command === IPC_COMMANDS.HOST_GET_INFO || command === IPC_COMMANDS.HOST_GET_ADMIN_MODE;
      return tauriInvoke<IpcCommandMap[K]['response']>('ipc_invoke', {
        command,
        payload: isUnit ? null : request ?? {},
      });
    }

    return this.invokeMock(command, request);
  }

  toAssetUrl(localPath: string, version?: number | string): string {
    if (!localPath) {
      return '';
    }
    let url = localPath;
    if (
      !localPath.startsWith('http://') &&
      !localPath.startsWith('https://') &&
      !localPath.startsWith('data:') &&
      !localPath.startsWith('blob:') &&
      !localPath.startsWith('asset://')
    ) {
      url = this.isTauri() ? convertFileSrc(localPath) : localPath;
    }
    if (
      ((typeof version === 'number' && Number.isFinite(version) && version > 0) ||
        (typeof version === 'string' && version.length > 0)) &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      const sep = url.includes('?') ? '&' : '?';
      return `${url}${sep}v=${typeof version === 'number' ? Math.trunc(version) : encodeURIComponent(version)}`;
    }
    return url;
  }

  async startEventBridge(): Promise<() => void> {
    if (!this.isTauri()) {
      return () => {};
    }
    // Supersede an interrupted startup on the same root; its delayed
    // unlisten still belongs to that subscription, not the replacement.
    const generation = ++this.pushListenerGeneration;
    let active = false;
    const unlisten = await listen<IpcPushEnvelope>('ipc:push', (event) => {
      if (!active || generation !== this.pushListenerGeneration) return;
      const envelope = event.payload;
      if (envelope) this.dispatchPushEvent(envelope.event, envelope.payload);
    });
    active = true;
    return () => {
      if (!active) return;
      active = false;
      unlisten();
    };
  }

  private dispatchPushEvent(event: unknown, payload: unknown): void {
    if (!isNativePushEvent(event)) return;
    // All current native event payloads are objects. This is the trusted
    // serialization boundary, not a second event bus or per-event router.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    this.ctx.emit(event, ...([payload] as Parameters<Events[IpcEventName]>));
  }

  private async invokeMock<K extends IpcCommandName>(
    command: K,
    request: IpcCommandMap[K]['request'],
  ): Promise<IpcCommandMap[K]['response']> {
    switch (command) {
      case IPC_COMMANDS.EXTENSION_HOST_INSPECT:
        return { groups: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND:
        return { jobs: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK:
        return { cancelled: false } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL:
      case IPC_COMMANDS.EXTENSION_HOST_CONFIGURE_BACKGROUND:
      case IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND:
        throw new Error('功能扩展执行需要 Windows 桌面端');
      case IPC_COMMANDS.EXTENSION_HOST_LIST:
        return { extensions: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.EXTENSION_HOST_CATALOG:
      case IPC_COMMANDS.EXTENSION_HOST_INSTALL_REMOTE:
      case IPC_COMMANDS.EXTENSION_HOST_INSTALL:
      case IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED:
      case IPC_COMMANDS.EXTENSION_HOST_UNINSTALL:
        throw new Error('功能扩展安装与管理需要 Windows 桌面端');
      case IPC_COMMANDS.EXTENSION_HOST_LOAD_MODEL:
      case IPC_COMMANDS.EXTENSION_HOST_RENDER_PREVIEW:
        return { path: null } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.HOST_GET_INFO: {
        const enabledBackendPlugins = Object.entries(this.mockPluginsConfig.backend)
          .filter(([, state]) => state.enabled)
          .map(([id]) => id);
        return {
          ...this.mockHostInfo,
          enabledBackendPlugins,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG:
        return clonePluginsConfig(this.mockPluginsConfig) as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG]['request'];
        if ('frontendToggle' in payload) {
          const { pluginId, enabled } = payload.frontendToggle;
          if (!pluginId.trim()) throw new Error('插件 ID 不能为空');
          this.mockPluginsConfig.frontend = { ...this.mockPluginsConfig.frontend, [pluginId]: { enabled } };
        } else {
          const cfg = payload.config;
          if (cfg.version !== 1) throw new Error('不支持的插件配置版本');
          for (const side of [cfg.frontend, cfg.backend]) {
            if (!side || typeof side !== 'object' || Array.isArray(side) ||
                Object.values(side).some(state => !state || typeof state.enabled !== 'boolean')) {
              throw new Error('插件配置结构无效');
            }
          }
          this.mockPluginsConfig = clonePluginsConfig(cfg);
        }
        return { saved: true } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN]['request'];
        const known = (await this.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined)).registeredBackendPlugins;
        if (!payload.pluginId.trim() || (known && !known.includes(payload.pluginId))) {
          throw new Error('当前宿主未注册此后端插件：' + payload.pluginId);
        }
        this.mockPluginsConfig.backend = {
          ...this.mockPluginsConfig.backend, [payload.pluginId]: { enabled: payload.enabled },
        };
        return {
          pluginId: payload.pluginId,
          enabled: payload.enabled,
          active: payload.enabled,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.HOST_FILE_IDENTITIES:
        return (request as {paths:string[]}).paths.map(()=>'') as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.HOST_OPEN_WORKSPACE: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.HOST_OPEN_WORKSPACE]['request'];
        const existing = this.mockWorkspaces.get(payload.path);
        return (
          existing ?? createEmptyWorkspace(payload.path.split(/[\\/]/).pop() || 'Untitled', payload.path)
        ) as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.HOST_SAVE_WORKSPACE: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.HOST_SAVE_WORKSPACE]['request'];
        this.mockWorkspaces.set(payload.path, payload.document);
        return { saved: true, path: payload.path } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.HOST_SYSTEM_QUICKLOOK:
        throw new Error('系统 QuickLook 需要 Windows 桌面版，网页模式无法调用');
      case IPC_COMMANDS.HOST_OPEN_QUICKLOOK: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.HOST_OPEN_QUICKLOOK]['request'];
        this.ctx.emit('quicklook:target-changed', { item: payload.item });
        return { opened: true, windowLabel: 'quicklook' } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.HOST_GET_QUICKLOOK:
        return { item: null } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.HOST_CLOSE_QUICKLOOK:
        this.ctx.emit('quicklook:target-changed', { item: null });
        return { closed: true } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE:
        return { cancelled: true, path: null } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.HOST_PICK_DIRECTORY:
        return { path: null } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.HOST_LIST_QUICK_ACCESS:
        return { entries: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.FS_SCAN_DIRECTORY: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_SCAN_DIRECTORY]['request'];
        this.scanCounter += 1;
        return {
          taskId: `mock-scan-${this.scanCounter}`,
          rootPath: payload.rootPath,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_CANCEL_SCAN: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_CANCEL_SCAN]['request'];
        return { cancelled: true, taskId: payload.taskId } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_WINDOWS_SEARCH:
        throw new Error('Windows Search 仅在 Windows 桌面端可用');
      case IPC_COMMANDS.FS_QUERY_INDEX:
        return {
          entries: [],
          totalIndexed: 0,
          matched: 0,
          elapsedMs: 0,
        } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.FS_LIST_CHILDREN: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_LIST_CHILDREN]['request'];
        return {
          parentPath: payload.parentPath,
          entries: [],
          totalCount: 0,
          directFolderCount: 0,
          directFileCount: 0,
          totalRecursiveCount: 0,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_LIST_DRIVES:
        return { drives: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.FS_WATCH_DIRECTORY: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_WATCH_DIRECTORY]['request'];
        return { watching: true, rootPath: payload.rootPath } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_UNWATCH_DIRECTORY:
        return { watching: false } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.FS_DRAG:
      case IPC_COMMANDS.FS_TOOLS:
        throw new Error('文件工具需要 Windows 桌面端');
      case IPC_COMMANDS.FS_COPY_ENTRY:
        throw new Error('磁盘复制仅在桌面端可用');
      case IPC_COMMANDS.FS_RENAME_ENTRY:
        throw new Error('磁盘重命名仅在桌面端可用');
      case IPC_COMMANDS.FS_CREATE_DIR: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_CREATE_DIR]['request'];
        const sep = payload.parentPath.includes('\\') ? '\\' : '/';
        const cleanDir = payload.parentPath.replace(/[\\/]+$/, '');
        return {
          created: true,
          path: `${cleanDir}${sep}${payload.name.trim()}`,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_DELETE_ENTRY:
      case IPC_COMMANDS.FS_REMOVE_EMPTY_DIR:
        throw new Error('磁盘删除仅在桌面端可用');
      case IPC_COMMANDS.FS_REVEAL_ENTRY:
        throw new Error('在系统文件管理器中定位仅在桌面端可用');
      case IPC_COMMANDS.FS_MOVE_ENTRY: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_MOVE_ENTRY]['request'];
        const sep = payload.targetDir.includes('\\') ? '\\' : '/';
        const name =
          payload.entryName ||
          payload.sourcePath.split(/[\\/]/).filter(Boolean).pop() ||
          'file';
        const cleanDir = payload.targetDir.replace(/[\\/]+$/, '');
        return {
          moved: true,
          oldPath: payload.sourcePath,
          newPath: `${cleanDir}${sep}${name}`,
          simulated: true,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT]['request'];
        return {
          accepted: payload.items.length,
          generation: payload.generation,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.THUMB_REQUEST_BATCH: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.THUMB_REQUEST_BATCH]['request'];
        return { queued: payload.items.length } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.THUMB_CACHE:
        throw new Error('磁盘缓存管理仅在桌面端可用');
      case IPC_COMMANDS.THUMB_SET_PROJECT_ROOT: {
        const payload =
          request as IpcCommandMap[typeof IPC_COMMANDS.THUMB_SET_PROJECT_ROOT]['request'];
        const sep = payload.rootPath?.includes('\\') ? '\\' : '/';
        const clean = payload.rootPath?.replace(/[\\/]+$/, '') ?? null;
        return {
          rootPath: payload.rootPath,
          cacheDir: clean ? `${clean}${sep}.filelane${sep}thumbnails` : null,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.ARCHIVE_LIST_ENTRIES: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.ARCHIVE_LIST_ENTRIES]['request'];
        return {
          archivePath: payload.archivePath,
          entries: [],
          totalEntries: 0,
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_OPEN_ENTRY: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.FS_OPEN_ENTRY]['request'];
        return { opened: true, path: payload.path } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.FS_CLIPBOARD_SET:
        return { supported: false, ok: false } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.FS_CLIPBOARD_GET:
        return { supported: false, mode: null, paths: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES:
        return { supported: false, hasFiles: false, sequence: 0 } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_BUILD_MENU:
        return {
          supported: false,
          sessionId: null,
          items: [],
          reason: '系统原生右键菜单仅在 Windows 桌面端可用',
        } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_FILL_DEFERRED:
        return { submenus: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_INVOKE_MENU:
        return { outcome: 'dismissed' } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_RELEASE_MENU:
        return { released: false } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_SHOW_NATIVE_MENU:
        return { supported: false, outcome: 'dismissed' } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_LIST_OPEN_WITH:
        return { supported: false, ext: null, apps: [] } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.SHELL_INVOKE_OPEN_WITH:
      case IPC_COMMANDS.SHELL_INVOKE_VERB:
        return { invoked: false } as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.INTEL_ANALYZE_PROJECT:
      case IPC_COMMANDS.INTEL_SET_CONFIG: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.INTEL_ANALYZE_PROJECT]['request'];
        return {
          rootPath: payload.rootPath,
          analyzedAtMs: Date.now(),
          totalFiles: 0,
          visibleFilesAfterFold: 0,
          files: [],
          edges: [],
          materials: [],
          folderFolds: [],
          directoryPairs: [],
          staleAlerts: [],
          aliasSuggestions: [],
        } as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.INTEL_GET_SNAPSHOT:
        return null as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.INTEL_GET_DEFAULT_RULES:
        return [] as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.INTEL_SET_DEFAULT_RULES: {
        const payload = request as IpcCommandMap[typeof IPC_COMMANDS.INTEL_SET_DEFAULT_RULES]['request'];
        return payload.rules as IpcCommandMap[K]['response'];
      }
      case IPC_COMMANDS.LIBRARY_SCAN:
      case IPC_COMMANDS.LIBRARY_EXTRACT:
      case IPC_COMMANDS.LIBRARY_ARCHIVE:
      case IPC_COMMANDS.LIBRARY_DRAG:
      case IPC_COMMANDS.LIBRARY_EAGLE:
      case IPC_COMMANDS.LIBRARY_TOOLS:
        throw new Error('项目库本地能力仅在桌面端可用');
      case IPC_COMMANDS.LIBRARY_PROGRESS:
        return '' as IpcCommandMap[K]['response'];
      case IPC_COMMANDS.LIBRARY_PROGRESS_SNAPSHOT:
        return { status: 'idle', steps: [], counts: {}, issues: [] } as IpcCommandMap[K]['response'];
    }
  }
}
