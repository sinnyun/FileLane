import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionBackgroundConfig, ExtensionBackgroundJob } from '@shared/extensionHost';

type JobIdentity = Pick<ExtensionBackgroundJob, 'extensionId' | 'capabilityId'>;
type Pending = { kind: 'configure' | 'run'; requestId?: string; cancelling?: boolean };
export const backgroundKey = (job: JobIdentity) => job.extensionId + ':' + job.capabilityId;

export interface BackgroundSnapshot {
  jobs: readonly ExtensionBackgroundJob[];
  loaded: boolean;
  error: string | null;
  pending: Readonly<Record<string, Pending>>;
  errors: Readonly<Record<string, string>>;
}

/** Native host owns scheduling and persistence. This store only mirrors its state; polls
 * are scoped to the active expanded workspace task panel and never launch a worker themselves. */
export class BackgroundJobStore {
  private readonly ctx: Context;
  private snapshot: BackgroundSnapshot = { jobs: [], loaded: false, error: null, pending: {}, errors: {} };
  private listeners = new Set<() => void>();
  private disposed = false;
  private refreshing = false;
  private generation = 0;
  constructor(ctx: Context) { this.ctx = ctx; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.snapshot;

  private update(patch: Partial<BackgroundSnapshot>) {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const notify of this.listeners) notify();
  }
  refresh = async () => {
    if (this.disposed || this.refreshing) return;
    this.refreshing = true;
    const generation = this.generation;
    try {
      const { jobs } = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, {});
      if (generation === this.generation) this.update({ jobs, loaded: true, error: null });
    } catch (error) {
      if (generation === this.generation) this.update({ error: String(error), loaded: true });
    } finally {
      this.refreshing = false;
    }
  };

  selectInput = async () => {
    const selected = await this.ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE, { kind: 'extensioninput' });
    return selected.cancelled ? null : selected.path;
  };

  private async mutate(job: JobIdentity, operation: Pending, action: () => Promise<ExtensionBackgroundJob>) {
    const key = backgroundKey(job);
    if (this.disposed || this.snapshot.pending[key]) return false;
    const errors = { ...this.snapshot.errors };
    delete errors[key];
    this.generation++;
    this.update({ pending: { ...this.snapshot.pending, [key]: operation }, errors });
    try {
      const result = await action();
      if (backgroundKey(result) !== key) throw new Error('后台扩展返回任务身份不匹配');
      if (!this.disposed) {
        this.generation++;
        this.update({ jobs: [...this.snapshot.jobs.filter(value => backgroundKey(value) !== key), result] });
      }
      return !this.disposed;
    } catch (error) {
      this.update({ errors: { ...this.snapshot.errors, [key]: String(error) } });
      return false;
    } finally {
      this.generation++;
      const pending = { ...this.snapshot.pending };
      delete pending[key];
      this.update({ pending });
      void this.refresh();
    }
  }

  configure = (job: JobIdentity, config: ExtensionBackgroundConfig) => this.mutate(job, { kind: 'configure' }, () =>
    this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CONFIGURE_BACKGROUND, {
      ...config, id: job.extensionId, capabilityId: job.capabilityId,
    }));
  run = (job: JobIdentity) => {
    const requestId = crypto.randomUUID();
    return this.mutate(job, { kind: 'run', requestId }, () =>
      this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND, {
        id: job.extensionId, capabilityId: job.capabilityId, requestId,
      }));
  };
  cancel = async (job: JobIdentity) => {
    const key = backgroundKey(job);
    const pending = this.snapshot.pending[key];
    if (!pending?.requestId || pending.cancelling) return;
    this.update({ pending: { ...this.snapshot.pending, [key]: { ...pending, cancelling: true } } });
    let problem: string;
    try {
      const { cancelled } = await this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, { requestId: pending.requestId });
      if (cancelled) return;
      problem = '任务已结束或无法取消，请等待最新状态。';
    } catch (error) {
      problem = String(error);
    }
    // Cancellation replies may arrive after this run has drained and another
    // run has started. Never write its error or flags into a newer request.
    const current = this.snapshot.pending[key];
    if (current?.requestId === pending.requestId) {
      this.update({
        pending: { ...this.snapshot.pending, [key]: { ...current, cancelling: false } },
        errors: { ...this.snapshot.errors, [key]: problem },
      });
    }
  };
  dispose() {
    if (this.disposed) return;
    for (const pending of Object.values(this.snapshot.pending)) {
      if (pending.requestId) void this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, { requestId: pending.requestId }).catch(() => {});
    }
    this.disposed = true;
    this.listeners.clear();
  }
}
