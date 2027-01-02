import { Context, Inject, type ScopeStatus, type Plugin } from 'cordis';
import type { PluginsConfigFile } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { AssistService } from '../services/assist.service';
import { BridgeService } from '../services/bridge.service';
import { StateService } from '../services/state.service';
import { FolderPlacementService } from '../services/folderPlacement.service';
import { TaskService } from '../services/task.service';
import { UIService } from '../services/ui.service';
import { FloatingPanelService } from '../floating-panel/service';
import { WorkspaceService } from '../services/workspace.service';
import { AssetMediaService } from '../services/assetMedia.service';
import type { FrontendPluginDefinition, KernelBootOptions, PluginRuntimeInfo } from './types';

// Cordis 3.x declares an ambient const enum. Keep these values checked against it
// without emitting a const-enum import under isolatedModules.
const ACTIVE: ScopeStatus.ACTIVE = 2;
const FAILED: ScopeStatus.FAILED = 3;

type PluginFiber = ReturnType<Context['plugin']>;

/** The single Cordis mount gate for both built-in plugins and trusted host-owned
 * dynamic children. Always mount on the caller's scope, not a second root. */
export function mountCordisPlugin(ctx: Context, plugin: Plugin.Object<Context, undefined>): PluginFiber {
  return ctx.plugin(plugin);
}

interface RegisteredPluginRecord {
  definition: FrontendPluginDefinition;
  enabled: boolean;
  fiber: PluginFiber | null;
  preferenceError?: string;
}

function createHost() {
  const ctx = new Context();
  const services = {
    bridge: new BridgeService(ctx),
    assist: new AssistService(ctx),
    canvasState: new StateService(ctx),
    folderPlacement: new FolderPlacementService(ctx),
    tasks: new TaskService(ctx),
    workspace: new WorkspaceService(ctx),
    ui: new UIService(ctx),
    floatingPanels: new FloatingPanelService(ctx),
    assetMedia: new AssetMediaService(),
  };
  for (const [key, service] of Object.entries(services)) ctx.set(key, service);
  return { ctx, ...services };
}

export type KernelListener = () => void;

export class FrontendKernel {
  private host = createHost();
  private stopped = false;
  get ctx() {
    return this.host.ctx;
  }
  get bridge() {
    return this.host.bridge;
  }
  get state() {
    return this.host.canvasState;
  }
  get folderPlacement() {
    return this.host.folderPlacement;
  }
  get assist() {
    return this.host.assist;
  }
  get tasks() {
    return this.host.tasks;
  }
  get workspace() {
    return this.host.workspace;
  }
  get ui() {
    return this.host.ui;
  }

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
  private saving = Promise.resolve();
  private bootEpoch = 0;
  private cachedPluginsList: PluginRuntimeInfo[] = [];

  constructor() {
    this.observeRuntime();
  }

  private observeRuntime() {
    const ctx = this.ctx;
    let queued = false;
    const refresh = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (ctx === this.ctx && !this.stopped) this.invalidateSnapshot();
      });
    };
    ctx.on('internal/status', refresh);
    ctx.on('internal/service', refresh);
  }

  registerPlugin(definition: FrontendPluginDefinition): void {
    const { id, defaultEnabled = true } = definition.manifest;
    const previous = this.registry.get(id);
    previous?.fiber?.dispose();
    const record = {
      definition,
      enabled: previous?.enabled ?? this.cachedConfig.frontend[id]?.enabled ?? defaultEnabled,
      fiber: null,
    };
    this.registry.set(id, record);
    if (this.booted && record.enabled) this.mount(record);
    this.invalidateSnapshot();
  }

  async boot(options: KernelBootOptions = {}): Promise<void> {
    if (this.booted) return;
    if (this.stopped) {
      this.host = createHost();
      this.stopped = false;
      this.observeRuntime();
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
      this.eventBridgeDisposer = this.ctx.effect(() => disposer);
    }

    if (loadConfig) {
      try {
        // Snapshot acquisition shares the settings queue: a toggle made while a
        // native boot read is pending is newer and may never be undone by that read.
        const bridge = this.bridge;
        const read = this.saving.then(() => bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined));
        this.saving = read.then(() => {}, () => {});
        const config = await read;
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

    for (const record of this.registry.values()) if (record.enabled) this.mount(record);
    this.booted = true;
    await this.ctx.start();
    if (epoch === this.bootEpoch) this.invalidateSnapshot();
  }

  async enablePlugin(id: string): Promise<boolean> {
    const record = this.registry.get(id);
    if (!record) {
      return false;
    }

    if (!(await this.persistFrontendToggle(id, true, record))) return false;
    record.enabled = true;
    if (record.fiber?.runtime.status === FAILED) this.unmount(record);
    this.mount(record);
    await this.ctx.events.flush();
    this.invalidateSnapshot();
    return this.getPlugin(id)?.status !== 'failed';
  }

  async disablePlugin(id: string): Promise<boolean> {
    const record = this.registry.get(id);
    if (!record) {
      return false;
    }

    if (!(await this.persistFrontendToggle(id, false, record))) return false;
    record.enabled = false;
    this.unmount(record);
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
    for (const record of this.registry.values()) this.unmount(record);
    this.eventBridgeDisposer?.();
    this.eventBridgeDisposer = null;
    this.state.buffer.clearPending();
    // An interrupted StrictMode boot has not started the root yet.
    if (this.booted) {
      this.stopped = true;
      // Let React process the final removal notifications before releasing core services.
      const root = this.ctx;
      queueMicrotask(() => void root.stop());
    }
    this.booted = false;
    this.invalidateSnapshot();
  }

  private mount(record: RegisteredPluginRecord) {
    if (record.fiber) return;
    const { manifest, settings, inject } = record.definition;
    const services = Inject.resolve(inject);
    if (settings) services.ui = { required: true };
    record.fiber = mountCordisPlugin(this.ctx, {
      name: manifest.id,
      inject: services,
      apply(ctx: Context) {
        const cleanup = record.definition.apply(ctx);
        if (typeof cleanup === 'function') ctx.effect(() => cleanup);
        if (settings)
          ctx.effect(() =>
            ctx.ui.registerSettings({
              ...(typeof settings === 'function' ? settings(ctx) : settings),
              id: manifest.id,
            }),
          );
        if (typeof cleanup !== 'function') return cleanup;
      },
    });
  }

  private unmount(record: RegisteredPluginRecord) {
    record.fiber?.dispose();
    record.fiber = null;
  }

  private async persistFrontendToggle(id: string, enabled: boolean, record: RegisteredPluginRecord): Promise<boolean> {
    const epoch = this.bootEpoch;
    const bridge = this.bridge;
    if (this.configPersistenceEnabled) {
      const write = this.saving.then(() =>
        bridge.invoke(IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG, { frontendToggle: { pluginId: id, enabled } }));
      // Keep the queue usable after a denied or failed write, but do not claim success.
      this.saving = write.then(() => {}, () => {});
      try {
        await write;
      } catch (err) {
        if (epoch === this.bootEpoch && record === this.registry.get(id)) {
          record.preferenceError = `无法保存插件开关，原状态未变：${String(err)}`;
          this.invalidateSnapshot();
        }
        return false;
      }
    }
    if (epoch !== this.bootEpoch || record !== this.registry.get(id)) return false;
    this.cachedConfig = { ...this.cachedConfig, frontend: { ...this.cachedConfig.frontend, [id]: { enabled } } };
    record.preferenceError = undefined;
    return true;
  }

  private describe(record: RegisteredPluginRecord): PluginRuntimeInfo {
    const { definition, enabled, fiber } = record;
    const runtime = fiber?.runtime;
    const missing = Object.entries(runtime?.inject ?? {})
      .filter(([key, meta]) => meta.required && this.ctx.get(key) == null)
      .map(([key]) => key);
    const failed = [runtime, fiber].find((scope) => scope?.status === FAILED);
    const active =
      !!runtime?.isActive &&
      runtime.status === ACTIVE &&
      !!fiber?.isActive &&
      fiber.status === ACTIVE &&
      !missing.length;
    const status = !enabled
      ? 'disabled'
      : !fiber
        ? 'idle'
        : failed
          ? 'failed'
          : missing.length
            ? 'waiting'
            : active
              ? 'active'
              : 'starting';
    return {
      manifest: definition.manifest,
      enabled,
      active,
      status,
      missing,
      error: record.preferenceError ?? (failed ? String(failed.error ?? '插件启动失败') : null),
    };
  }

  private invalidateSnapshot(): void {
    this.cachedPluginsList = Array.from(this.registry.values(), (record) => this.describe(record));
    for (const listener of this.listeners) {
      listener();
    }
  }
}
