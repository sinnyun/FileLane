import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionFileTarget, ExtensionReport } from '@shared/extensionHost';

export interface ToolRun {
  requestId: string;
  extensionId: string;
  capabilityId: string;
  label: string;
  extensionName: string;
  targets: readonly ExtensionFileTarget[];
  status: 'running' | 'complete' | 'error';
  report?: ExtensionReport;
  error?: string;
}
export class ExtensionToolRunner {
  private readonly ctx: Context;
  private value: ToolRun | null = null;
  private listeners = new Set<() => void>();
  private closed = false;
  constructor(ctx: Context) { this.ctx = ctx; }
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(next: ToolRun | null) {
    this.value = next;
    for (const notify of this.listeners) notify();
  }

  run = (extensionId: string, capabilityId: string, label: string, extensionName: string, targets: readonly ExtensionFileTarget[]) => {
    if (this.closed || !targets.length) return;
    if (this.value?.status === 'running') {
      this.ctx.ui.pushToast('已有扩展工具正在执行，请等待或取消当前任务。', 'warning');
      return;
    }
    const requestId = crypto.randomUUID();
    const task: ToolRun = { requestId, extensionId, capabilityId, label, extensionName, targets: targets.map(target => ({ ...target })), status: 'running' };
    this.update(task);
    void this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, {
      id: extensionId, capabilityId, paths: task.targets.map(target => target.path), requestId,
    }).then(result => {
      if (this.value?.requestId !== requestId || this.closed) return;
      if (result.extensionId !== extensionId || result.capabilityId !== capabilityId) {
        throw new Error('扩展返回的任务身份不匹配');
      }
      this.update({ ...task, status: 'complete', report: result.report });
    }).catch(error => {
      if (this.value?.requestId !== requestId || this.closed) return;
      this.update({ ...task, status: 'error', error: String(error) });
    });
  };

  close = () => {
    const task = this.value;
    this.update(null);
    if (task?.status === 'running') void this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, { requestId: task.requestId }).catch(() => {});
  };

  cancelOwner(extensionId: string) {
    if (this.value?.extensionId === extensionId) this.close();
  }
  dispose() { this.close(); this.closed = true; this.listeners.clear(); }
}
