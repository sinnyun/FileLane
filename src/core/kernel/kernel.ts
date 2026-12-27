import { Context } from 'cordis';
import type { PluginsConfigFile } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { AssistService } from '../services/assist.service';
import { BridgeService } from '../services/bridge.service';
import { StateService } from '../services/state.service';
import { TaskService } from '../services/task.service';
import { UIService } from '../services/ui.service';
import { WorkspaceService } from '../services/workspace.service';
import type {
  FrontendPluginDefinition,
  KernelBootOptions,
  PluginRuntimeInfo,
} from './types';

type PluginFiber = ReturnType<Context['plugin']>;

interface RegisteredPluginRecord {
  definition: FrontendPluginDefinition;
  enabled: boolean;
  active: boolean;
  error: string | null;
  fiber: PluginFiber | null;
  customDisposer: (() => void) | null;
}

export type KernelListener = () => void;

export class FrontendKernel {
  readonly ctx: Context;
  readonly bridge: BridgeService;
  readonly assist: AssistService;
  readonly state: StateService;
  readonly tasks: TaskService;
  readonly workspace: WorkspaceService;
  readonly ui: UIService;

  private readonly registry: Map<string, RegisteredPluginRecord> = new Map();
  private readonly listeners: Set<KernelListener> = new Set();
  private eventBridgeDisposer: (() => void) | null = null;
  private cachedConfig: PluginsConfigFile = {
    version: 1,
    frontend: {},
    backend: {},
  };
  private configPersistenceEnabled = false;
  private booted = false;
  private bootEpoch = 0;
  private cachedPluginsList: PluginRuntimeInfo[] = [];

  constructor() {
    this.ctx = new Context();
    this.bridge = new BridgeService(this.ctx);
    this.assist = new AssistService(this.ctx);
    this.state = new StateService(this.ctx);
    this.tasks = new TaskService(this.ctx);
    this.workspace = new WorkspaceService(this.ctx);
    this.ui = new UIService(this.ctx);
    this.bindCoreServices();
  }

  private bindCoreServices(): void {
    this.ctx.provide('bridge', this.bridge);
    this.ctx.set('bridge', this.bridge);
    this.ctx.provide('assist', this.assist);
    this.ctx.set('assist', this.assist);
    this.ctx.provide('canvasState', this.state);
    this.ctx.set('canvasState', this.state);
    this.ctx.provide('tasks', this.tasks);
    this.ctx.set('tasks', this.tasks);
    this.ctx.provide('workspace', this.workspace);
    this.ctx.set('workspace', this.workspace);
    this.ctx.provide('ui', this.ui);
    this.ctx.set('ui', this.ui);
  }

  registerPlugin(definition: FrontendPluginDefinition): void {
    const id = definition.manifest.id;
    const defaultEnabled = definition.manifest.defaultEnabled ?? true;
    const existing = this.registry.get(id);
    if (existing?.active) {
      this.deactivateRecord(existing);
    }

    this.registry.set(id, {
      definition,
      enabled: existing ? existing.enabled : defaultEnabled,
      active: false,
      error: null,
      fiber: null,
      customDisposer: null,
    });
    this.invalidateSnapshot();
  }

  async boot(options: KernelBootOptions = {}): Promise<void> {
    if (this.booted) {
      return;
    }
    const epoch = ++this.bootEpoch;
    const loadConfig = options.loadConfig ?? true;
    this.configPersistenceEnabled = loadConfig;

    if (!this.eventBridgeDisposer) {
      const disposer = await this.bridge.startEventBridge();
      if (epoch !== this.bootEpoch) {
        disposer();
        return;
      }
      this.eventBridgeDisposer = disposer;
    }

    if (loadConfig) {
      try {
        const config = await this.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined);
        if (epoch !== this.bootEpoch) {
          return;
        }
        this.cachedConfig = config;
        for (const [id, record] of this.registry) {
          const entry = config.frontend[id];
          if (entry !== undefined) {
            record.enabled = entry.enabled;
          }
        }
      } catch (err) {
        if (epoch !== this.bootEpoch) {
          return;
        }
        console.warn('[FrontendKernel] Failed to read plugins config, using defaults:', err);
      }
    }

    if (epoch !== this.bootEpoch) {
      return;
    }

    const orderedIds = this.topologicalSort();
    for (const id of orderedIds) {
      const record = this.registry.get(id);
      if (record && record.enabled && !record.active) {
        this.activateRecord(record);
      }
    }

    this.booted = true;
    this.invalidateSnapshot();
  }

  async enablePlugin(id: string): Promise<boolean> {
    const record = this.registry.get(id);
    if (!record) {
      return false;
    }

    record.enabled = true;
    const ok = this.activateRecord(record);
    await this.persistFrontendToggle(id, true);
    this.invalidateSnapshot();
    return ok;
  }

  async disablePlugin(id: string): Promise<boolean> {
    const record = this.registry.get(id);
    if (!record) {
      return false;
    }

    record.enabled = false;
    this.deactivateRecord(record);
    await this.persistFrontendToggle(id, false);
    this.invalidateSnapshot();
    return true;
  }

  getPlugins(): PluginRuntimeInfo[] {
    return this.cachedPluginsList;
  }

  getPlugin(id: string): PluginRuntimeInfo | undefined {
    return this.cachedPluginsList.find((info) => info.manifest.id === id);
  }

  subscribe(listener: KernelListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.bootEpoch += 1;
    const orderedIds = this.topologicalSort().reverse();
    for (const id of orderedIds) {
      const record = this.registry.get(id);
      if (record?.active) {
        this.deactivateRecord(record);
      }
    }

    if (this.eventBridgeDisposer) {
      this.eventBridgeDisposer();
      this.eventBridgeDisposer = null;
    }

    this.state.buffer.clearPending();
    this.booted = false;
    this.invalidateSnapshot();
  }

  private activateRecord(record: RegisteredPluginRecord): boolean {
    if (record.active) {
      return true;
    }
    record.error = null;
    const deps = record.definition.manifest.dependencies ?? [];
    for (const depId of deps) {
      const depRecord = this.registry.get(depId);
      if (depRecord && !depRecord.active) {
        if (!depRecord.enabled) {
          record.error = `Missing required plugin: ${depId}`;
          record.active = false;
          return false;
        }
        const depOk = this.activateRecord(depRecord);
        if (!depOk) {
          record.error = `Dependency failed to start: ${depId}`;
          record.active = false;
          return false;
        }
      }
    }

    try {
      let returnedDisposer: (() => void) | null = null;
      const fiber = this.ctx.plugin({
        name: record.definition.manifest.id,
        inject: ['bridge', 'assist', 'canvasState', 'tasks', 'workspace', 'ui'],
        apply: (pluginCtx: Context) => {
          const result = record.definition.apply(pluginCtx);
          const { settings, manifest } = record.definition;
          if (settings)
            pluginCtx.effect(() =>
              pluginCtx.ui.registerSettings({
                ...(typeof settings === 'function' ? settings(pluginCtx) : settings),
                id: manifest.id,
              }),
            );
          if (typeof result === 'function') {
            returnedDisposer = result;
          }
        },
      });
      record.fiber = fiber;
      record.customDisposer = returnedDisposer;
      record.active = true;
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record.error = message;
      record.active = false;
      record.fiber = null;
      record.customDisposer = null;
      return false;
    }
  }

  private deactivateRecord(record: RegisteredPluginRecord): void {
    try {
      if (record.customDisposer) {
        record.customDisposer();
        record.customDisposer = null;
      }
      if (record.fiber) {
        record.fiber.dispose();
        record.fiber = null;
      }
    } catch (err) {
      record.error = err instanceof Error ? err.message : String(err);
    } finally {
      record.active = false;
    }
  }

  private async persistFrontendToggle(id: string, enabled: boolean): Promise<void> {
    this.cachedConfig = {
      ...this.cachedConfig,
      frontend: {
        ...this.cachedConfig.frontend,
        [id]: { enabled },
      },
    };
    if (!this.configPersistenceEnabled) {
      return;
    }
    try {
      await this.bridge.invoke(IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG, {
        config: this.cachedConfig,
      });
    } catch (err) {
      console.warn(`[FrontendKernel] Failed to persist plugin toggle for ${id}:`, err);
    }
  }

  private topologicalSort(): string[] {
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const result: string[] = [];

    const visit = (id: string): void => {
      if (visited.has(id) || visiting.has(id)) {
        return;
      }
      const record = this.registry.get(id);
      if (!record) {
        return;
      }
      visiting.add(id);
      const deps = record.definition.manifest.dependencies ?? [];
      for (const depId of deps) {
        visit(depId);
      }
      visiting.delete(id);
      visited.add(id);
      result.push(id);
    };

    for (const id of this.registry.keys()) {
      visit(id);
    }
    return result;
  }

  private invalidateSnapshot(): void {
    this.cachedPluginsList = Array.from(this.registry.values()).map((record) => ({
      manifest: record.definition.manifest,
      enabled: record.enabled,
      active: record.active,
      error: record.error,
    }));
    for (const listener of this.listeners) {
      listener();
    }
  }
}
