import { Service, type Context } from 'cordis';

export type TaskCategory = 'folder' | 'thumbnail' | 'copy' | 'move' | 'other';
export type TaskStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface TaskRecord {
  id: string;
  category: TaskCategory;
  title: string;
  detail?: string;
  status: TaskStatus;
  completed: number;
  total: number;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
}

export interface StartTaskInput {
  id?: string;
  category: TaskCategory;
  title: string;
  detail?: string;
  total?: number;
  completed?: number;
}

export interface UpdateTaskPatch {
  title?: string;
  detail?: string;
  completed?: number;
  total?: number;
  status?: TaskStatus;
  error?: string;
}

export type TaskListener = () => void;

const MAX_TASK_HISTORY = 100;

function pathLeaf(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  return clean.split(/[\\/]/).filter(Boolean).pop() || clean;
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0ms';
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Core task tracker recording live and historical progress for folder scans,
 * folder loads, thumbnail generation batches, copies, and file moves.
 */
export class TaskService extends Service {
  private readonly tasksById: Map<string, TaskRecord> = new Map();
  private readonly order: string[] = [];
  private readonly listeners: Set<TaskListener> = new Set();
  /** Tracks which thumbnail task owns each in-flight entry id so `thumb:batch-ready` updates exact progress. */
  private readonly thumbTaskByEntryId: Map<string, { taskId: string; received: Set<string> }> =
    new Map();
  private readonly thumbPendingByTaskId: Map<string, Set<string>> = new Map();
  private snapshot: readonly TaskRecord[] = [];
  private seq = 0;

  constructor(ctx: Context) {
    super(ctx, 'tasks', true);
    ctx.effect(() => {
      const disposers = [
        ctx.on('fs:chunk-ready', (payload) => {
          const existing = this.tasksById.get(payload.taskId);
          if (!existing) {
            this.startTask({
              id: payload.taskId,
              category: 'folder',
              title: `扫描文件夹 · ${pathLeaf(payload.rootPath)}`,
              detail: `已索引 ${payload.totalIndexed} 项`,
              total: 0,
              completed: payload.totalIndexed,
            });
          } else if (existing.status === 'running') {
            this.updateTask(payload.taskId, {
              completed: payload.totalIndexed,
              detail: `已索引 ${payload.totalIndexed} 项`,
            });
          }
        }),
        ctx.on('fs:scan-complete', (payload) => {
          if (!this.tasksById.has(payload.taskId)) {
            this.startTask({
              id: payload.taskId,
              category: 'folder',
              title: `扫描文件夹 · ${pathLeaf(payload.rootPath)}`,
              total: payload.totalIndexed,
              completed: payload.totalIndexed,
            });
          }
          if (payload.cancelled) {
            this.cancelTask(
              payload.taskId,
              `已取消 · 已索引 ${payload.totalIndexed} 项`,
            );
          } else {
            this.updateTask(payload.taskId, {
              total: payload.totalIndexed,
              completed: payload.totalIndexed,
            });
            this.completeTask(
              payload.taskId,
              `共 ${payload.totalIndexed} 项 · ${formatDurationMs(payload.elapsedMs)}`,
            );
          }
        }),
        ctx.on('thumb:batch-ready', (payload) => {
          if (payload.items.length === 0) {
            return;
          }
          const touched = new Set<string>();
          for (const ready of payload.items) {
            const owner = this.thumbTaskByEntryId.get(ready.id);
            if (!owner) {
              continue;
            }
            const pending = this.thumbPendingByTaskId.get(owner.taskId);
            if (pending && pending.delete(ready.id)) {
              this.thumbTaskByEntryId.delete(ready.id);
              owner.received.add(ready.id);
              touched.add(owner.taskId);
            }
          }
          for (const taskId of touched) {
            const record = this.tasksById.get(taskId);
            const pending = this.thumbPendingByTaskId.get(taskId);
            if (!record || !pending) {
              continue;
            }
            const completed = record.total - pending.size;
            if (pending.size === 0) {
              this.thumbPendingByTaskId.delete(taskId);
              const elapsed = Date.now() - record.startedAt;
              this.updateTask(taskId, { completed: record.total });
              this.completeTask(
                taskId,
                `${record.total}/${record.total} · ${formatDurationMs(elapsed)}`,
              );
            } else {
              this.updateTask(taskId, {
                completed,
                detail: `${completed}/${record.total}`,
              });
            }
          }
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
      };
    });
  }

  getSnapshot(): readonly TaskRecord[] {
    return this.snapshot;
  }

  subscribe(listener: TaskListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private readonly cancelHandlers = new Map<string, () => void>();

  setCancelHandler(id: string, handler?: () => void): void {
    if (handler) this.cancelHandlers.set(id, handler);
    else this.cancelHandlers.delete(id);
    this.emit();
  }

  getCancelHandler(id: string): (() => void) | undefined {
    return this.cancelHandlers.get(id);
  }

  startTask(input: StartTaskInput): string {
    this.seq += 1;
    const id = input.id ?? `task-${Date.now()}-${this.seq}`;
    const existing = this.tasksById.get(id);
    if (existing) {
      return id;
    }
    const record: TaskRecord = {
      id,
      category: input.category,
      title: input.title,
      detail: input.detail,
      status: 'running',
      completed: input.completed ?? 0,
      total: input.total ?? 0,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.tasksById.set(id, record);
    this.order.unshift(id);
    this.pruneHistory();
    this.emit();
    return id;
  }

  updateTask(id: string, patch: UpdateTaskPatch): void {
    const existing = this.tasksById.get(id);
    if (!existing) {
      return;
    }
    const next: TaskRecord = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.detail !== undefined ? { detail: patch.detail } : {}),
      ...(patch.completed !== undefined ? { completed: patch.completed } : {}),
      ...(patch.total !== undefined ? { total: patch.total } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
    };
    if (
      next.status !== 'running' &&
      existing.status === 'running' &&
      next.finishedAt === null
    ) {
      next.finishedAt = Date.now();
    }
    this.tasksById.set(id, next);
    this.emit();
  }

  incrementTask(id: string, delta = 1, detail?: string): void {
    const existing = this.tasksById.get(id);
    if (!existing) {
      return;
    }
    const completed =
      existing.total > 0
        ? Math.min(existing.total, existing.completed + delta)
        : existing.completed + delta;
    this.updateTask(id, {
      completed,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  completeTask(id: string, detail?: string): void {
    const existing = this.tasksById.get(id);
    if (!existing) {
      return;
    }
    const finishedAt = existing.finishedAt ?? Date.now();
    const total = existing.total > 0 ? existing.total : existing.completed;
    this.tasksById.set(id, {
      ...existing,
      status: 'completed',
      total,
      completed: total > 0 ? total : existing.completed,
      finishedAt,
      detail: detail ?? existing.detail ?? formatDurationMs(finishedAt - existing.startedAt),
    });
    this.cleanupThumbTracking(id);
    this.emit();
  }

  failTask(id: string, error: string, detail?: string): void {
    const existing = this.tasksById.get(id);
    if (!existing) {
      return;
    }
    this.tasksById.set(id, {
      ...existing,
      status: 'failed',
      error,
      detail: detail ?? error,
      finishedAt: existing.finishedAt ?? Date.now(),
    });
    this.cleanupThumbTracking(id);
    this.emit();
  }

  cancelTask(id: string, detail?: string): void {
    const existing = this.tasksById.get(id);
    if (!existing) {
      return;
    }
    this.tasksById.set(id, {
      ...existing,
      status: 'cancelled',
      detail: detail ?? existing.detail ?? '已取消',
      finishedAt: existing.finishedAt ?? Date.now(),
    });
    this.cleanupThumbTracking(id);
    this.emit();
  }

  /**
   * Registers a batch of thumbnail entry ids under a tracked thumbnail task so
   * incoming `thumb:batch-ready` events automatically advance its progress bar.
   */
  registerThumbnailBatch(entryIds: readonly string[], label = '缩略图'): string {
    const uniqueIds = Array.from(new Set(entryIds.filter(Boolean)));
    const taskId = this.startTask({
      category: 'thumbnail',
      title: `生成缩略图 · ${label}`,
      detail: `0/${uniqueIds.length}`,
      total: uniqueIds.length,
      completed: 0,
    });
    if (uniqueIds.length === 0) {
      this.completeTask(taskId, '0/0');
      return taskId;
    }
    const pending = new Set<string>(uniqueIds);
    const received = new Set<string>();
    this.thumbPendingByTaskId.set(taskId, pending);
    for (const entryId of uniqueIds) {
      // Remove stale ownership if an entry is re-requested.
      const prevOwner = this.thumbTaskByEntryId.get(entryId);
      if (prevOwner && prevOwner.taskId !== taskId) {
        const prevPending = this.thumbPendingByTaskId.get(prevOwner.taskId);
        prevPending?.delete(entryId);
      }
      this.thumbTaskByEntryId.set(entryId, { taskId, received });
    }
    return taskId;
  }

  clearHistory(): void {
    let changed = false;
    for (let i = this.order.length - 1; i >= 0; i -= 1) {
      const id = this.order[i]!;
      const record = this.tasksById.get(id);
      if (!record || record.status !== 'running') {
        this.order.splice(i, 1);
        this.tasksById.delete(id);
        this.cleanupThumbTracking(id);
        changed = true;
      }
    }
    if (changed) {
      this.emit();
    }
  }

  private cleanupThumbTracking(taskId: string): void {
    const pending = this.thumbPendingByTaskId.get(taskId);
    if (!pending) {
      return;
    }
    for (const entryId of pending) {
      if (this.thumbTaskByEntryId.get(entryId)?.taskId === taskId) {
        this.thumbTaskByEntryId.delete(entryId);
      }
    }
    this.thumbPendingByTaskId.delete(taskId);
  }

  private pruneHistory(): void {
    if (this.order.length <= MAX_TASK_HISTORY) {
      return;
    }
    for (let i = this.order.length - 1; i >= 0 && this.order.length > MAX_TASK_HISTORY; i -= 1) {
      const id = this.order[i]!;
      const record = this.tasksById.get(id);
      if (!record || record.status !== 'running') {
        this.order.splice(i, 1);
        this.tasksById.delete(id);
        this.cleanupThumbTracking(id);
      }
    }
  }

  private emit(): void {
    const next: TaskRecord[] = [];
    for (const id of this.order) {
      const record = this.tasksById.get(id);
      if (record) {
        next.push(record);
      }
    }
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
