import { Service, type Context } from 'cordis';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type {
  CanvasItem,
  CanvasRelation,
  FsChangeEvent,
  IndexedEntrySummary,
  Viewport,
  WorkspaceDocument,
} from '@shared/domain';

export interface CanvasState {
  items: Map<string, CanvasItem>;
  relations: Map<string, CanvasRelation>;
  selection: Set<string>;
  viewport: Viewport;
  rootPath: string | null;
  workspaceName: string;
  indexedTotalCount: number;
  activeScanTaskId: string | null;
  isScanning: boolean;
}

const DEFAULT_VIEWPORT: Viewport = {
  x: 0,
  y: 0,
  zoom: 1,
  width: 1280,
  height: 720,
  bounds: { minX: 0, minY: 0, maxX: 1280, maxY: 720 },
};

const FAST_FLUSH_MS = 120;
const STEADY_DEBOUNCE_MS = 750;

export interface BatchDiffFlushCallbacks {
  onCommit: (
    added: CanvasItem[],
    updated: CanvasItem[],
    removedIds: string[],
  ) => void;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export class BatchDiffBuffer {
  readonly pendingUpserts: Map<string, CanvasItem> = new Map();
  readonly pendingPatches: Map<string, Partial<CanvasItem>> = new Map();
  readonly pendingDeletes: Set<string> = new Set();

  commitCount = 0;
  lastMergeMs = 0;

  private readonly store: StoreApi<CanvasState>;
  private readonly callbacks: BatchDiffFlushCallbacks;
  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private steadyTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId: number | null = null;
  private disposed = false;

  constructor(store: StoreApi<CanvasState>, callbacks: BatchDiffFlushCallbacks) {
    this.store = store;
    this.callbacks = callbacks;
  }

  enqueueUpserts(items: CanvasItem[]): void {
    if (this.disposed || items.length === 0) {
      return;
    }
    for (const item of items) {
      this.pendingDeletes.delete(item.id);
      this.pendingUpserts.set(item.id, item);
      this.pendingPatches.delete(item.id);
    }
    this.scheduleFastFlush();
  }

  enqueuePatches(patches: Array<{ id: string } & Partial<CanvasItem>>): void {
    if (this.disposed || patches.length === 0) {
      return;
    }
    for (const patch of patches) {
      const { id, ...rest } = patch;
      if (this.pendingDeletes.has(id)) {
        continue;
      }
      const pendingUpsert = this.pendingUpserts.get(id);
      if (pendingUpsert) {
        this.pendingUpserts.set(id, { ...pendingUpsert, ...rest });
        continue;
      }
      const existingPatch = this.pendingPatches.get(id);
      this.pendingPatches.set(id, existingPatch ? { ...existingPatch, ...rest } : rest);
    }
    this.scheduleFastFlush();
  }

  enqueueDeletes(ids: string[]): void {
    if (this.disposed || ids.length === 0) {
      return;
    }
    for (const id of ids) {
      this.pendingUpserts.delete(id);
      this.pendingPatches.delete(id);
      this.pendingDeletes.add(id);
    }
    this.scheduleFastFlush();
  }

  enqueueChanges(changes: FsChangeEvent[], entryToItem: (entry: IndexedEntrySummary) => CanvasItem): void {
    if (this.disposed || changes.length === 0) {
      return;
    }
    const itemsByPath = new Map<string, string>();
    for (const [id, item] of this.store.getState().items) {
      if (item.sourcePath) {
        itemsByPath.set(item.sourcePath, id);
      }
    }

    for (const change of changes) {
      if (change.kind === 'removed') {
        const existingId = change.entry?.id ?? itemsByPath.get(change.path);
        if (existingId) {
          this.pendingUpserts.delete(existingId);
          this.pendingPatches.delete(existingId);
          this.pendingDeletes.add(existingId);
        }
      } else if (change.entry) {
        const item = entryToItem(change.entry);
        const existingId = itemsByPath.get(change.path);
        if (existingId && existingId !== item.id) {
          this.pendingDeletes.add(existingId);
        }
        this.pendingDeletes.delete(item.id);
        this.pendingUpserts.set(item.id, item);
        this.pendingPatches.delete(item.id);
      }
    }
    this.scheduleSteadyFlush();
  }

  hasPending(): boolean {
    return (
      this.pendingUpserts.size > 0 ||
      this.pendingPatches.size > 0 ||
      this.pendingDeletes.size > 0
    );
  }

  flush(): void {
    this.cancelTimers();
    if (this.disposed || !this.hasPending()) {
      return;
    }

    const start = nowMs();
    const state = this.store.getState();
    const nextItems = new Map(state.items);
    let nextSelection: Set<string> | null = null;

    const added: CanvasItem[] = [];
    const updated: CanvasItem[] = [];
    const removedIds: string[] = [];

    for (const id of this.pendingDeletes) {
      if (nextItems.delete(id)) {
        removedIds.push(id);
      }
      if (state.selection.has(id)) {
        if (!nextSelection) {
          nextSelection = new Set(state.selection);
        }
        nextSelection.delete(id);
      }
    }

    for (const [id, item] of this.pendingUpserts) {
      const existed = nextItems.has(id);
      nextItems.set(id, item);
      if (existed) {
        updated.push(item);
      } else {
        added.push(item);
      }
    }

    for (const [id, patch] of this.pendingPatches) {
      const existing = nextItems.get(id);
      if (!existing) {
        continue;
      }
      const merged: CanvasItem = {
        ...existing,
        ...patch,
        metadata: patch.metadata ? { ...existing.metadata, ...patch.metadata } : existing.metadata,
      };
      nextItems.set(id, merged);
      updated.push(merged);
    }

    this.pendingUpserts.clear();
    this.pendingPatches.clear();
    this.pendingDeletes.clear();

    if (added.length === 0 && updated.length === 0 && removedIds.length === 0) {
      return;
    }

    this.store.setState({
      items: nextItems,
      selection: nextSelection ?? state.selection,
    });

    this.commitCount += 1;
    this.lastMergeMs = nowMs() - start;
    this.callbacks.onCommit(added, updated, removedIds);
  }

  clearPending(): void {
    this.cancelTimers();
    this.pendingUpserts.clear();
    this.pendingPatches.clear();
    this.pendingDeletes.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clearPending();
  }

  private scheduleFastFlush(): void {
    if (this.fastTimer !== null || this.rafId !== null) {
      return;
    }
    this.fastTimer = setTimeout(() => {
      this.fastTimer = null;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        this.rafId = window.requestAnimationFrame(() => {
          this.rafId = null;
          this.flush();
        });
      } else {
        this.flush();
      }
    }, FAST_FLUSH_MS);
  }

  private scheduleSteadyFlush(): void {
    if (this.steadyTimer !== null) {
      clearTimeout(this.steadyTimer);
    }
    this.steadyTimer = setTimeout(() => {
      this.steadyTimer = null;
      this.flush();
    }, STEADY_DEBOUNCE_MS);
  }

  private cancelTimers(): void {
    if (this.fastTimer !== null) {
      clearTimeout(this.fastTimer);
      this.fastTimer = null;
    }
    if (this.steadyTimer !== null) {
      clearTimeout(this.steadyTimer);
      this.steadyTimer = null;
    }
    if (
      this.rafId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}

export class StateService extends Service {
  readonly store: StoreApi<CanvasState>;
  readonly buffer: BatchDiffBuffer;
  private relationCounter = 0;

  constructor(ctx: Context) {
    super(ctx, 'canvasState', true);

    this.store = createStore<CanvasState>(() => ({
      items: new Map<string, CanvasItem>(),
      relations: new Map<string, CanvasRelation>(),
      selection: new Set<string>(),
      viewport: { ...DEFAULT_VIEWPORT, bounds: { ...DEFAULT_VIEWPORT.bounds } },
      rootPath: null,
      workspaceName: 'Untitled Workspace',
      indexedTotalCount: 0,
      activeScanTaskId: null,
      isScanning: false,
    }));

    this.buffer = new BatchDiffBuffer(this.store, {
      onCommit: (added, updated, removedIds) => {
        if (added.length > 0) {
          this.ctx.emit('canvas:items-added', { items: added });
        }
        if (updated.length > 0) {
          this.ctx.emit('canvas:items-updated', { items: updated });
        }
        if (removedIds.length > 0) {
          this.ctx.emit('canvas:items-removed', { ids: removedIds });
        }
      },
    });

    this.registerEventHandlers();
  }

  getState(): CanvasState {
    return this.store.getState();
  }

  subscribe(listener: (state: CanvasState, prevState: CanvasState) => void): () => void {
    return this.store.subscribe(listener);
  }

  enqueueUpserts(items: CanvasItem[]): void {
    this.buffer.enqueueUpserts(items);
  }

  enqueuePatches(patches: Array<{ id: string } & Partial<CanvasItem>>): void {
    this.buffer.enqueuePatches(patches);
  }

  enqueueDeletes(ids: string[]): void {
    this.buffer.enqueueDeletes(ids);
  }

  flush(): void {
    this.buffer.flush();
  }

  setRelations(relations: CanvasRelation[]): void {
    const nextRelations = new Map<string, CanvasRelation>();
    for (const rel of relations) {
      nextRelations.set(rel.id, rel);
    }
    this.store.setState({ relations: nextRelations });
    this.ctx.emit('canvas:relations-changed', { relations });
  }

  setSelection(ids: string[], additive = false): void {
    const prev = this.store.getState().selection;
    const next = additive ? new Set(prev) : new Set<string>();
    const items = this.store.getState().items;
    for (const id of ids) {
      if (items.has(id) || this.buffer.pendingUpserts.has(id)) {
        next.add(id);
      }
    }
    this.store.setState({ selection: next });
    this.ctx.emit('canvas:selection-changed', { selectedIds: Array.from(next) });
  }

  setViewport(viewport: Viewport): void {
    this.store.setState({ viewport });
    this.ctx.emit('viewport:changed', { viewport });
  }

  setIndexedTotalCount(count: number): void {
    this.store.setState({ indexedTotalCount: count });
  }

  setScanState(taskId: string | null, isScanning: boolean): void {
    this.store.setState({ activeScanTaskId: taskId, isScanning });
  }

  setWorkspaceMeta(name: string, rootPath: string | null): void {
    this.store.setState({ workspaceName: name, rootPath });
  }

  toWorkspaceDocument(): WorkspaceDocument {
    this.buffer.flush();
    const state = this.store.getState();
    return {
      version: 1,
      name: state.workspaceName,
      rootPath: state.rootPath,
      viewport: {
        ...state.viewport,
        bounds: { ...state.viewport.bounds },
      },
      items: Array.from(state.items.values()),
      relations: Array.from(state.relations.values()),
      savedAt: new Date().toISOString(),
    };
  }

  loadWorkspaceDocument(doc: WorkspaceDocument): void {
    this.buffer.clearPending();
    const nextItems = new Map<string, CanvasItem>();
    for (const item of doc.items) {
      nextItems.set(item.id, item);
    }
    const nextRelations = new Map<string, CanvasRelation>();
    for (const relation of doc.relations) {
      nextRelations.set(relation.id, relation);
    }
    this.store.setState({
      items: nextItems,
      relations: nextRelations,
      selection: new Set<string>(),
      viewport: {
        ...doc.viewport,
        bounds: { ...doc.viewport.bounds },
      },
      rootPath: doc.rootPath,
      workspaceName: doc.name,
      indexedTotalCount: doc.items.length,
    });
    this.ctx.emit('canvas:items-added', { items: doc.items });
    this.ctx.emit('canvas:relations-changed', { relations: doc.relations });
    this.ctx.emit('viewport:changed', { viewport: doc.viewport });
  }

  clearWorkspace(): void {
    this.buffer.clearPending();
    const existingIds = Array.from(this.store.getState().items.keys());
    this.store.setState({
      items: new Map<string, CanvasItem>(),
      relations: new Map<string, CanvasRelation>(),
      selection: new Set<string>(),
      viewport: { ...DEFAULT_VIEWPORT, bounds: { ...DEFAULT_VIEWPORT.bounds } },
      rootPath: null,
      workspaceName: 'Untitled Workspace',
      indexedTotalCount: 0,
      activeScanTaskId: null,
      isScanning: false,
    });
    if (existingIds.length > 0) {
      this.ctx.emit('canvas:items-removed', { ids: existingIds });
    }
    this.ctx.emit('canvas:relations-changed', { relations: [] });
    this.ctx.emit('canvas:selection-changed', { selectedIds: [] });
  }

  private registerEventHandlers(): void {
    this.ctx.effect(() => {
      const disposers = [
        this.ctx.on('intent:move-items', ({ moves }) => {
          this.enqueuePatches(moves.map((m) => ({ id: m.id, position: m.position })));
          this.flush();
        }),
        this.ctx.on('intent:resize-items', ({ resizes }) => {
          this.enqueuePatches(
            resizes.map((r) =>
              r.position ? { id: r.id, size: r.size, position: r.position } : { id: r.id, size: r.size },
            ),
          );
          this.flush();
        }),
        this.ctx.on('intent:connect-items', ({ sourceId, targetId, kind }) => {
          const state = this.store.getState();
          if (!state.items.has(sourceId) || !state.items.has(targetId)) {
            return;
          }
          this.relationCounter += 1;
          const id = `rel-${sourceId}-${targetId}-${this.relationCounter}`;
          const nextRelations = new Map(state.relations);
          nextRelations.set(id, {
            id,
            sourceId,
            targetId,
            kind: kind ?? 'link',
            label: null,
          });
          this.store.setState({ relations: nextRelations });
          this.ctx.emit('canvas:relations-changed', {
            relations: Array.from(nextRelations.values()),
          });
        }),
        this.ctx.on('intent:select-items', ({ ids, additive }) => {
          this.setSelection(ids, additive ?? false);
        }),
        this.ctx.on('intent:remove-items', ({ ids }) => {
          this.enqueueDeletes(ids);
          this.flush();
        }),
        this.ctx.on('fs:items-changed', ({ changes }) => {
          this.buffer.enqueueChanges(changes, (entry) => this.indexedEntryToCanvasItem(entry));
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        this.buffer.dispose();
      };
    });
  }

  private indexedEntryToCanvasItem(entry: IndexedEntrySummary): CanvasItem {
    const existing = this.store.getState().items.get(entry.id);
    if (existing) {
      return {
        ...existing,
        title: entry.name,
        sourcePath: entry.path,
        mimeType: entry.mimeType,
        metadata: {
          ...existing.metadata,
          size: entry.size,
          mtimeMs: entry.mtimeMs,
        },
      };
    }
    const index = this.store.getState().items.size;
    const cols = 8;
    const col = index % cols;
    const row = Math.floor(index / cols);
    return {
      id: entry.id,
      kind: entry.kind,
      title: entry.name,
      sourcePath: entry.path,
      archiveSource: null,
      mimeType: entry.mimeType,
      position: { x: col * 220, y: row * 180 },
      size: { width: 180, height: 140 },
      rotation: 0,
      zIndex: 0,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: {
        size: entry.size,
        mtimeMs: entry.mtimeMs,
      },
    };
  }
}
