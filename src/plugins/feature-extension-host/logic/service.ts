import type { Context } from 'cordis';
import type { ExtensionCatalogEntry, ExtensionRecord } from '@shared/extensionHost';
import { IPC_COMMANDS } from '@shared/protocol';
import { mountCordisPlugin } from '@core/kernel';
import type { ExtensionSnapshot } from '../types';
import { ExtensionRepository } from './repository';
import { BackgroundJobStore } from './backgroundJobs';
import { ExtensionToolRunner } from './toolRunner';
import { InteractivePreviewRunner } from './interactivePreview';
import { mediaChild } from './mediaChild';

type Fiber = ReturnType<Context['plugin']>;
function errorMessage(error: unknown) { return error instanceof Error ? error.message : String(error); }

/** One backend-owned install record maps to at most one active Cordis child scope. */
export class ExtensionHostService {
  private disposed = false;
  private listeners = new Set<() => void>();
  private state: ExtensionSnapshot = { records: [], loaded: false, pending: null, error: null };
  private fibers = new Map<string, { signature: string; fiber: Fiber }>();

  private readonly ctx: Context;
  readonly toolRunner: ExtensionToolRunner;
  readonly previewRunner: InteractivePreviewRunner;
  readonly background: BackgroundJobStore;
  readonly repository: ExtensionRepository;
  constructor(ctx: Context) {
    this.ctx = ctx;
    this.toolRunner = new ExtensionToolRunner(ctx);
    this.previewRunner = new InteractivePreviewRunner(ctx);
    this.background = new BackgroundJobStore(ctx);
    this.repository = new ExtensionRepository(ctx);
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<ExtensionSnapshot>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const notify of this.listeners) notify();
  }

  private reconcile(records: readonly ExtensionRecord[]) {
    if (this.disposed) return;
    const active = new Map(records.filter(record => record.enabled && record.active && !record.error)
      .map(record => [record.manifest.id, record]));
    for (const [id, child] of this.fibers) {
      const record = active.get(id);
      if (!record || child.signature !== JSON.stringify(record.manifest)) {
        child.fiber.dispose();
        this.fibers.delete(id);
      }
    }
    for (const [id, record] of active) {
      if (this.fibers.has(id)) continue;
      // Unique plugin object: separate Cordis runtime / effects for each version of each package.
      const fiber = mountCordisPlugin(this.ctx, mediaChild(record, this.toolRunner, this.previewRunner));
      this.fibers.set(id, { signature: JSON.stringify(record.manifest), fiber });
    }
  }

  private publish(records: readonly ExtensionRecord[], diagnostics: Pick<Partial<ExtensionSnapshot>, 'indexNotice' | 'indexReadOnly'> = {}) {
    this.reconcile(records);
    this.update({ records: [...records].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name)), loaded: true, ...diagnostics });
  }

  private publishList(result: { extensions: ExtensionRecord[]; indexNotice?: string | null; indexReadOnly?: boolean }) {
    this.publish(result.extensions, { indexNotice: result.indexNotice ?? null, indexReadOnly: result.indexReadOnly === true });
  }

  private replace(record: ExtensionRecord) {
    this.publish([...this.state.records.filter(value => value.manifest.id !== record.manifest.id), record]);
  }

  /** One backend mutation at a time. Late replies cannot reactivate a disposed host. */
  private async perform(label: string, action: () => Promise<void>): Promise<boolean> {
    if (this.disposed || this.state.pending) return false;
    this.update({ pending: label, error: null });
    try {
      await action();
      return !this.disposed;
    } catch (error) {
      if (label !== 'refresh' && !this.disposed) {
        // Backend may have committed a state change before cleanup/I/O failed.
        try {
          this.publishList(await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_LIST, {}));
        } catch {
          this.publish(this.state.records.map(record => ({ ...record, active: false })));
        }
      }
      this.update({ error: errorMessage(error), loaded: true });
      return false;
    } finally {
      this.update({ pending: null });
    }
  }

  refresh = () => this.perform('refresh', async () => {
    try {
      this.publishList(await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_LIST, {}));
    } catch (error) {
      // An unavailable backend is not an active provider. Keep records visible for diagnosis.
      this.publish(this.state.records.map(record => ({ ...record, active: false })));
      throw error;
    }
  });

  selectPackage = async (): Promise<string | null> => {
    const selection = await this.ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE, { kind: 'extensionzip' });
    return selection.cancelled ? null : selection.path;
  };

  install = (path: string) => this.perform('install', async () => {
    const record = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_INSTALL, { path });
    this.replace(record);
  });

  installRemote = (entry: ExtensionCatalogEntry) => this.perform('remote:' + entry.id, async () => {
    if (!this.repository.canInstall(entry, this.state.records.find(r => r.manifest.id === entry.id))) {
      throw new Error('仓库版本已改变或目录不可用，请重新检查更新。');
    }
    const record = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_INSTALL_REMOTE, {
      id: entry.id, version: entry.version, sha256: entry.sha256,
    });
    this.replace(record);
  });

  setEnabled = (id: string, enabled: boolean) => this.perform(id, async () => {
    const record = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, { id, enabled });
    this.replace(record);
  });

  uninstall = (id: string) => this.perform(id, async () => {
    const response = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_UNINSTALL, { id });
    if (!response.removed) throw new Error('未移除功能扩展，请刷新后再试。');
    this.publish(this.state.records.filter(record => record.manifest.id !== id));
  });

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.toolRunner.dispose();
    this.previewRunner.dispose();
    this.background.dispose();
    this.repository.dispose();
    for (const child of this.fibers.values()) child.fiber.dispose();
    this.fibers.clear();
    this.listeners.clear();
  }
}
