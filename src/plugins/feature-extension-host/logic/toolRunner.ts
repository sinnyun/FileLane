import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionFileTarget, ExtensionReport } from '@shared/extensionHost';

export interface ToolRun {
  requestId: string;
  taskId: string;
  extensionId: string;
  capabilityId: string;
  label: string;
  extensionName: string;
  targets: readonly ExtensionFileTarget[];
  status: 'running' | 'complete' | 'error' | 'cancelled';
  report?: ExtensionReport;
  error?: string;
}

export class ExtensionToolRunner {
  private readonly ctx: Context;
  private readonly tasks: Context['tasks'];
  private readonly bridge: Context['bridge'];
  private value: ToolRun | null = null;
  // The report can close before its IPC future settles. Keep the actual request
  // separate so closing a panel doesn't grant another execution opportunity.
  private active: ToolRun | null = null;
  private listeners = new Set<() => void>();
  private closed = false;

  constructor(ctx: Context) {
    this.ctx = ctx;
    this.tasks = ctx.tasks;
    this.bridge = ctx.bridge;
  }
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
    if (this.active) {
      this.ctx.ui.pushToast('已有扩展工具正在执行或等待取消，请稍后再试。', 'warning');
      return;
    }
    const requestId = crypto.randomUUID();
    const taskId = this.tasks.startTask({ id: 'extension-tool-' + requestId, category: 'other',
      title: '扩展工具 · ' + label, detail: extensionName + ' · ' + targets.length + ' 个文件' });
    const task: ToolRun = { requestId, taskId, extensionId, capabilityId, label, extensionName,
      targets: targets.map(target => ({ ...target })), status: 'running' };
    this.active = task;
    this.tasks.setCancelHandler(taskId, async () => {
      const { cancelled } = await this.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, { requestId });
      // This is acknowledgement of a request, not acknowledgement the worker stopped.
      return cancelled;
    });
    this.update(task);
    void this.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, {
      id: extensionId, capabilityId, paths: task.targets.map(target => target.path), requestId,
    }).then(result => {
      if (this.active !== task) return;
      if (result.extensionId !== extensionId || result.capabilityId !== capabilityId) {
        throw new Error('扩展返回的任务身份不匹配');
      }
      this.active = null;
      this.tasks.completeTask(taskId, '执行完成 · ' + task.targets.length + ' 个文件');
      if (!this.closed && this.value?.requestId === requestId) this.update({ ...task, status: 'complete', report: result.report });
    }).catch(error => {
      if (this.active !== task) return;
      this.active = null;
      const message = String(error);
      // Only the unambiguous native result proves cancellation. Other error
      // strings may mean timeout, output limit or worker failure.
      const cancelled = /^(?:Error:\s*)?任务已取消$/.test(message);
      if (cancelled) this.tasks.cancelTask(taskId, '任务已取消');
      else this.tasks.failTask(taskId, message);
      if (!this.closed && this.value?.requestId === requestId) this.update({
        ...task, status: cancelled ? 'cancelled' : 'error', ...(cancelled ? {} : { error: message }),
      });
    });
  };

  cancel = () => {
    const task = this.active;
    if (task) void this.tasks.requestCancel(task.taskId);
  };

  close = () => {
    const task = this.value;
    this.update(null);
    if (task?.status === 'running') this.cancel();
  };

  cancelOwner(extensionId: string) {
    if (this.value?.extensionId === extensionId) this.close();
    else if (this.active?.extensionId === extensionId) this.cancel();
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.close();
    this.cancel();
    this.listeners.clear();
  }
}
