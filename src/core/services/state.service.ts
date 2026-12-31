import { canOpenWorkspace } from '@shared/workspaceValidation';
import { Service, type Context } from 'cordis';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { temporal, type TemporalState } from 'zundo';
import type {
  CanvasItem,
  CanvasRelation,
  CanvasRelationKind,
  FsChangeEvent,
  IndexedEntrySummary,
  Point2D,
  ProjectIntelligenceConfig,
  Viewport,
  WorkspaceDocument,
} from '@shared/domain';

export interface CanvasState {
  objectGraph: WorkspaceDocument['objectGraph'];
  extensions: WorkspaceDocument['extensions'];
  items: Map<string, CanvasItem>;
  relations: Map<string, CanvasRelation>;
  selection: Set<string>;
  viewport: Viewport;
  rootPath: string | null;
  workspaceName: string;
  indexedTotalCount: number;
  activeScanTaskId: string | null;
  isScanning: boolean;
  defaultRelationKind: CanvasRelationKind;
  intelligence: ProjectIntelligenceConfig | null;
}

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  pastCount: number;
  futureCount: number;
}

export interface ConnectionCandidate {
  sourceId: string;
  targetId: string;
  kind: CanvasRelationKind;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  /** Optional relation ID to exclude when validating an in-place update/reversal. */
  excludeRelationId?: string;
}

export interface ConnectionValidationSnapshot {
  items: ReadonlyMap<string, CanvasItem>;
  relations: ReadonlyMap<string, CanvasRelation>;
}

/**
 * Returns `true` when the connection is allowed, or a human readable reason
 * string when it must be rejected.
 */
export type ConnectionValidator = (
  candidate: ConnectionCandidate,
  snapshot: ConnectionValidationSnapshot,
) => true | string;

export type HistorySlice = Pick<CanvasState, 'items' | 'relations' | 'objectGraph' | 'intelligence' | 'extensions'>;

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
export const HISTORY_LIMIT = 100;

export interface BatchDiffFlushCallbacks {
  beforeCommit?: (
    previous: ReadonlyMap<string, CanvasItem>,
    next: Map<string, CanvasItem>,
    added: CanvasItem[],
    updated: CanvasItem[],
  ) => void;
  onCommit: (
    added: CanvasItem[],
    updated: CanvasItem[],
    removedIds: string[],
  ) => void;
}

function isEphemeralThumbAssetUrl(url: string | null | undefined): boolean {
  if (!url) {
    return false;
  }
  const normalized = decodeURIComponentSafe(url).replace(/\\/g, '/').toLowerCase();
  return (
    normalized.startsWith('asset://') ||
    normalized.includes('://asset.localhost/') ||
    normalized.includes('/.filelane/thumbnails/')
  );
}

function decodeURIComponentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isInternalMetadataPath(path: string | null | undefined): boolean {
  if (!path) {
    return false;
  }
  return path
    .replace(/\\/g, '/')
    .toLowerCase()
    .split('/')
    .some((seg) => seg === '.filelane' || seg === '.lane');
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function createInitialCanvasState(): CanvasState {
  return {
    items: new Map<string, CanvasItem>(),
    relations: new Map<string, CanvasRelation>(),
    selection: new Set<string>(),
    viewport: { ...DEFAULT_VIEWPORT, bounds: { ...DEFAULT_VIEWPORT.bounds } },
    rootPath: null,
    workspaceName: '未命名工作区',
    indexedTotalCount: 0,
    activeScanTaskId: null,
    isScanning: false,
    defaultRelationKind: 'link',
    objectGraph: undefined,
    extensions: undefined,
    intelligence: null,
  };
}

export class BatchDiffBuffer {
  readonly pendingUpserts: Map<string, CanvasItem> = new Map();
  readonly pendingPatches: Map<string, Partial<CanvasItem>> = new Map();
  readonly pendingDeletes: Set<string> = new Set();

  commitCount = 0;
  lastMergeMs = 0;

  private readonly store: StoreApi<CanvasState>;
  private readonly callbacks: BatchDiffFlushCallbacks;
  private readonly onBeforeStateWrite?: (transientOnly: boolean) => void;
  private readonly onAfterStateWrite?: (transientOnly: boolean) => void;
  private hasRecordableChange = false;
  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private steadyTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId: number | null = null;
  private disposed = false;

  constructor(
    store: StoreApi<CanvasState>,
    callbacks: BatchDiffFlushCallbacks,
    historyHooks?: {
      onBeforeStateWrite: (transientOnly: boolean) => void;
      onAfterStateWrite: (transientOnly: boolean) => void;
    },
  ) {
    this.store = store;
    this.callbacks = callbacks;
    this.onBeforeStateWrite = historyHooks?.onBeforeStateWrite;
    this.onAfterStateWrite = historyHooks?.onAfterStateWrite;
  }

  enqueueUpserts(items: CanvasItem[], options?: { transient?: boolean }): void {
    if (this.disposed || items.length === 0) {
      return;
    }
    if (!options?.transient) {
      this.hasRecordableChange = true;
    }
    for (const item of items) {
      this.pendingDeletes.delete(item.id);
      this.pendingUpserts.set(item.id, item);
      this.pendingPatches.delete(item.id);
    }
    this.scheduleFastFlush();
  }

  enqueuePatches(
    patches: Array<{ id: string } & Partial<CanvasItem>>,
    options?: { transient?: boolean; steady?: boolean },
  ): void {
    if (this.disposed || patches.length === 0) {
      return;
    }
    if (!options?.transient) {
      this.hasRecordableChange = true;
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
    if (options?.steady) {
      this.scheduleSteadyFlush();
    } else {
      this.scheduleFastFlush();
    }
  }

  enqueueDeletes(ids: string[], options?: { transient?: boolean }): void {
    if (this.disposed || ids.length === 0) {
      return;
    }
    if (!options?.transient) {
      this.hasRecordableChange = true;
    }
    for (const id of ids) {
      this.pendingUpserts.delete(id);
      this.pendingPatches.delete(id);
      this.pendingDeletes.add(id);
    }
    this.scheduleFastFlush();
  }

  enqueueChanges(
    changes: FsChangeEvent[],
    entryToItem: (entry: IndexedEntrySummary) => CanvasItem,
    rescanRequired = false,
  ): void {
    if (this.disposed || (changes.length === 0 && !rescanRequired)) {
      return;
    }
    const normalizePath = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

    const items = this.store.getState().items;
    const itemsByPath = new Map<string, string[]>();
    const lazyFolderIds: string[] = [];
    for (const [id, item] of items) {
      if (item.sourcePath) {
        const key = normalizePath(item.sourcePath);
        const ids = itemsByPath.get(key) ?? [];
        ids.push(id);
        itemsByPath.set(key, ids);
        if (
          rescanRequired &&
          (item.kind === 'folder' || item.kind === 'group') &&
          item.metadata.lazyDirectory === true
        ) {
          lazyFolderIds.push(id);
        }
      }
    }

    const patches: Array<{ id: string } & Partial<CanvasItem>> = [];

    for (const change of changes) {
      if (isInternalMetadataPath(change.path)) {
        continue;
      }
      const pathKey = normalizePath(change.path);
      const instances =
        itemsByPath.get(pathKey) ?? (change.entry && items.has(change.entry.id) ? [change.entry.id] : []);
      if (!instances.length) continue;
      const incoming = change.entry ? entryToItem(change.entry) : null;
      for (const existingId of instances) {
        const existing = items.get(existingId);
        if (!existing || existing.archiveSource) continue;
        if (change.kind === 'removed') {
          if (existing.metadata.diskMissing !== true) {
            patches.push({ id: existingId, metadata: { ...existing.metadata, diskMissing: true } });
          }
        } else if (change.entry && incoming) {
          const nextTitle =
            existing.title === existing.sourcePath?.split(/[\\/]/).pop() ? incoming.title : existing.title;
          const nextMimeType = incoming.mimeType ?? existing.mimeType;
          const changed =
            nextTitle !== existing.title ||
            nextMimeType !== existing.mimeType ||
            existing.metadata.diskMissing === true ||
            existing.metadata.size !== change.entry.size ||
            existing.metadata.mtimeMs !== change.entry.mtimeMs;
          if (changed) {
            patches.push({
              id: existingId,
              title: nextTitle,
              mimeType: nextMimeType,
              metadata: {
                ...existing.metadata,
                diskMissing: false,
                size: change.entry.size,
                mtimeMs: change.entry.mtimeMs,
              },
            });
          }
        }
      }
    }

    if (rescanRequired) {
      for (const folderId of lazyFolderIds) {
        const folder = items.get(folderId);
        if (!folder) {
          continue;
        }
        const nextRev =
          (typeof folder.metadata.scanRevision === 'number' ? folder.metadata.scanRevision : 0) + 1;
        patches.push({
          id: folderId,
          metadata: {
            ...folder.metadata,
            scanRevision: nextRev,
          },
        });
      }
    }

    if (patches.length > 0) {
      this.enqueuePatches(patches, { transient: true, steady: true });
    }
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

    const transientOnly = !this.hasRecordableChange;
    this.pendingUpserts.clear();
    this.pendingPatches.clear();
    this.pendingDeletes.clear();
    this.hasRecordableChange = false;

    if (added.length === 0 && updated.length === 0 && removedIds.length === 0) {
      return;
    }

    this.callbacks.beforeCommit?.(state.items, nextItems, added, updated);
    this.onBeforeStateWrite?.(transientOnly);
    try {
      this.store.setState({
        items: nextItems,
        selection: nextSelection ?? state.selection,
      });
    } finally {
      this.onAfterStateWrite?.(transientOnly);
    }

    this.commitCount += 1;
    this.lastMergeMs = nowMs() - start;
    this.callbacks.onCommit(added, updated, removedIds);
  }

  clearPending(): void {
    this.cancelTimers();
    this.pendingUpserts.clear();
    this.pendingPatches.clear();
    this.pendingDeletes.clear();
    this.hasRecordableChange = false;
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

export interface GraphCommit {
  /** Positions already include the active workspace layout. */
  layoutApplied?: boolean;
  objectGraph?: WorkspaceDocument['objectGraph'];
  /** Merge only these named extension keys, atomically with graph changes. */
  extensions?: NonNullable<WorkspaceDocument['extensions']>;
  upserts?: CanvasItem[];
  patches?: Array<{ id: string } & Partial<CanvasItem>>;
  deletes?: string[];
  relations?: Map<string, CanvasRelation>;
}

/** A lookup by ID only checks ownership. During a commit the proposed geometry
 * and pending items also allow constraints to resolve collisions atomically. */
type GeometryConstraint = (
  id: string, proposed?: CanvasItem, items?: ReadonlyMap<string, CanvasItem>,
) => Pick<CanvasItem, 'position' | 'size' | 'parentGroupId'> | undefined;

interface ItemLayout {
  group: (item: CanvasItem) => string;
  reflow: (
    previous: ReadonlyMap<string, CanvasItem>,
    next: ReadonlyMap<string, CanvasItem>,
  ) => ReadonlyMap<string, Point2D>;
}

export class StateService extends Service {
  private documentEpoch = 0;
  /** Transient identity: reopening or switching tabs invalidates outstanding UI gestures. */
  getDocumentEpoch(): number { return this.documentEpoch; }
  readonly store: StoreApi<CanvasState>;
  readonly temporal: StoreApi<TemporalState<HistorySlice>>;
  readonly buffer: BatchDiffBuffer;
  private relationCounter = 0;
  private duplicateCounter = 0;
  private replayingHistory = false;
  private itemLayout?: ItemLayout;
  private geometryConstraints = new Map<string,GeometryConstraint>();
  private layoutExclusions = new Map<string,()=>Pick<CanvasItem,'position'|'size'>|undefined>();
  private nonViewportSnapshot: CanvasState;
  private readonly nonViewportListeners: Set<(state: CanvasState, prevState: CanvasState) => void> =
    new Set();
  private readonly viewportListeners: Set<(viewport: Viewport) => void> = new Set();
  private readonly connectionValidators: Map<symbol, ConnectionValidator> = new Map();

  constructor(ctx: Context) {
    super(ctx, 'canvasState', true);

    const creator = temporal<CanvasState, [], [], HistorySlice>(() => createInitialCanvasState(), {
      partialize: (state) => ({ items: state.items, relations: state.relations, objectGraph: state.objectGraph, intelligence: state.intelligence, extensions: state.extensions }),
      equality: (past, current) => past.intelligence === current.intelligence && past.objectGraph === current.objectGraph && past.extensions === current.extensions && past.items === current.items && past.relations === current.relations,
      limit: HISTORY_LIMIT,
    });
    const store = createStore<CanvasState>()(creator) as unknown as StoreApi<CanvasState> & {
      temporal: StoreApi<TemporalState<HistorySlice>>;
    };
    this.store = store;
    this.temporal = store.temporal;
    this.nonViewportSnapshot = store.getState();

    this.buffer = new BatchDiffBuffer(
      this.store,
      {
        beforeCommit: (previous, next, added, updated) => {
          this.applyItemLayout(previous, next, added, updated);
          this.applyGeometryConstraints(next,added,updated);
        },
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
      },
      {
        onBeforeStateWrite: (transientOnly) => {
          if (transientOnly) {
            this.temporal.getState().pause();
          }
        },
        onAfterStateWrite: (transientOnly) => {
          if (transientOnly) {
            this.temporal.getState().resume();
          }
        },
      },
    );

    this.store.subscribe((next, prev) => {
      const nonViewportChanged =
        next.items !== prev.items ||
        next.relations !== prev.relations ||
        next.selection !== prev.selection ||
        next.rootPath !== prev.rootPath ||
        next.workspaceName !== prev.workspaceName ||
        next.indexedTotalCount !== prev.indexedTotalCount ||
        next.activeScanTaskId !== prev.activeScanTaskId ||
        next.isScanning !== prev.isScanning ||
        next.objectGraph !== prev.objectGraph ||
        next.extensions !== prev.extensions ||
        next.intelligence !== prev.intelligence ||
        next.defaultRelationKind !== prev.defaultRelationKind;

      if (nonViewportChanged) {
        this.nonViewportSnapshot = next;
        for (const listener of this.nonViewportListeners) {
          listener(next, prev);
        }
      }
      if (next.viewport !== prev.viewport) {
        for (const listener of this.viewportListeners) {
          listener(next.viewport);
        }
      }
      if (this.replayingHistory) {
        this.emitReplayDiff(prev, next);
      }
    });

    this.temporal.subscribe(() => {
      this.emitHistoryState();
    });

    this.registerEventHandlers();
  }

  getState(): CanvasState {
    return this.store.getState();
  }

  /**
   * Snapshot whose reference remains stable across pure `viewport` pan/zoom updates,
   * preventing unrelated React trees from re-rendering at 60fps during navigation.
   */
  getNonViewportState(): CanvasState {
    return this.nonViewportSnapshot;
  }

  subscribe(listener: (state: CanvasState, prevState: CanvasState) => void): () => void {
    return this.store.subscribe(listener);
  }

  /** Subscribe only to non-viewport state changes (items, relations, selection, scan meta). */
  subscribeNonViewport(listener: (state: CanvasState, prevState: CanvasState) => void): () => void {
    this.nonViewportListeners.add(listener);
    return () => {
      this.nonViewportListeners.delete(listener);
    };
  }

  /** Subscribe only to viewport updates (e.g. status bar zoom readout, gizmo). */
  subscribeViewport(listener: (viewport: Viewport) => void): () => void {
    this.viewportListeners.add(listener);
    return () => {
      this.viewportListeners.delete(listener);
    };
  }

  enqueueUpserts(items: CanvasItem[], options?: { transient?: boolean }): void {
    this.buffer.enqueueUpserts(items, options);
  }

  enqueuePatches(
    patches: Array<{ id: string } & Partial<CanvasItem>>,
    options?: { transient?: boolean },
  ): void {
    this.buffer.enqueuePatches(patches, options);
  }

  enqueueDeletes(ids: string[], options?: { transient?: boolean }): void {
    this.buffer.enqueueDeletes(ids, options);
  }

  /** Convenience helper for non-undoable background metadata/thumbnail patches. */
  enqueueTransientPatches(patches: Array<{ id: string } & Partial<CanvasItem>>): void {
    this.buffer.enqueuePatches(patches, { transient: true });
  }

  /** Convenience helper for non-undoable background item upserts (e.g. scan metadata). */
  enqueueTransientUpserts(items: CanvasItem[]): void {
    this.buffer.enqueueUpserts(items, { transient: true });
  }

  flush(): void {
    this.buffer.flush();
  }

  setRelations(relations: CanvasRelation[]): void {
    const nextRelations = new Map<string, CanvasRelation>();
    for (const rel of relations) {
      nextRelations.set(rel.id, rel);
    }
    this.commitGraph({ relations: nextRelations });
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

  setDefaultRelationKind(kind: CanvasRelationKind): void {
    this.store.setState({ defaultRelationKind: kind });
  }

  /**
   * Registers an additional connection validator (e.g. typed port rules from a
   * feature plugin). Multiple plugins can register validators; they are
   * evaluated in registration order and the first rejection wins.
   */
  registerConnectionValidator(validator: ConnectionValidator): () => void {
    // Track by unique token: Cordis proxies callback arguments, so the
    // disposer must not compare the callback by identity.
    const token = Symbol('connection-validator');
    this.connectionValidators.set(token, validator);
    return () => {
      this.connectionValidators.delete(token);
    };
  }

  /**
   * Registers the single connection validator. Pass `null` to clear it.
   * Kept for plugins that own the full connection policy.
   */
  setConnectionValidator(validator: ConnectionValidator | null): () => void {
    if (!validator) {
      this.connectionValidators.clear();
      return () => {};
    }
    return this.registerConnectionValidator(validator);
  }

  validateConnection(candidate: ConnectionCandidate,state:ConnectionValidationSnapshot=this.store.getState()): true | string {
    if (!state.items.has(candidate.sourceId) || !state.items.has(candidate.targetId)) {
      return '缺少节点';
    }
    if (candidate.sourceId === candidate.targetId) {
      return '不能连接到自身';
    }
    const relations =
      candidate.excludeRelationId && state.relations.has(candidate.excludeRelationId)
        ? (() => {
            const copy = new Map(state.relations);
            copy.delete(candidate.excludeRelationId);
            return copy;
          })()
        : state.relations;
    const snapshot: ConnectionValidationSnapshot = {
      items: state.items,
      relations,
    };
    for (const validator of this.connectionValidators.values()) {
      const verdict = validator(candidate, snapshot);
      if (verdict !== true) {
        return verdict;
      }
    }
    return true;
  }

  getHistoryState(): HistoryState {
    const temporalState = this.temporal.getState();
    return {
      canUndo: temporalState.pastStates.length > 0,
      canRedo: temporalState.futureStates.length > 0,
      pastCount: temporalState.pastStates.length,
      futureCount: temporalState.futureStates.length,
    };
  }

  undo(): boolean {
    return this.stepHistory('undo');
  }

  redo(): boolean {
    return this.stepHistory('redo');
  }

  clearHistory(): void {
    this.temporal.getState().clear();
    this.emitHistoryState();
  }

  setIntelligenceConfig(config: ProjectIntelligenceConfig | null): void {
    this.store.setState({ intelligence: config });
  }

  private upgraded = false;

  refreshObjectGraph(previous:CanvasState['objectGraph'],next:NonNullable<CanvasState['objectGraph']>):void {
    if(previous===next || this.store.getState().objectGraph!==previous)return;
    const history=this.temporal.getState();
    const tracking=history.isTracking;
    if(tracking)history.pause();
    try { this.store.setState({objectGraph:next}); } finally { if(tracking)history.resume(); }
  }

  setObjectGraph(objectGraph: NonNullable<WorkspaceDocument['objectGraph']>): void {
    this.upgraded = true;
    this.store.setState({ objectGraph });
  }

  toWorkspaceDocument(): WorkspaceDocument {
    this.buffer.flush();
    const state = this.store.getState();
    const doc: WorkspaceDocument = {
      version: this.upgraded ? 2 : 1,
      ...(state.objectGraph ? {objectGraph: state.objectGraph} : {}),
      ...(state.extensions ? {extensions: state.extensions} : {}),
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
    if (state.intelligence) {
      doc.intelligence = state.intelligence;
    }
    return doc;
  }

  loadWorkspaceDocument(doc: WorkspaceDocument): void {
    if (!canOpenWorkspace(doc)) throw new Error('不支持的工作区版本');
    this.documentEpoch++;
    this.upgraded = doc.version === 2;
    this.buffer.clearPending();
    const previousIds = Array.from(this.store.getState().items.keys());
    const nextItems = new Map<string, CanvasItem>();
    const cleanItems: CanvasItem[] = [];
    for (const item of doc.items) {
      if (isInternalMetadataPath(item.sourcePath)) {
        continue;
      }
      const sanitizedItem =
        (item.sourcePath || item.archiveSource) && isEphemeralThumbAssetUrl(item.displayUrl)
          ? { ...item, displayUrl: null, loadedLod: 'lod0' as const }
          : item;
      nextItems.set(sanitizedItem.id, sanitizedItem);
      cleanItems.push(sanitizedItem);
    }
    const nextRelations = new Map<string, CanvasRelation>();
    const cleanRelations: CanvasRelation[] = [];
    for (const relation of doc.relations) {
      if (!nextItems.has(relation.sourceId) || !nextItems.has(relation.targetId)) {
        continue;
      }
      nextRelations.set(relation.id, relation);
      cleanRelations.push(relation);
    }
    const temporalState = this.temporal.getState();
    temporalState.pause();
    try {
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
        indexedTotalCount: cleanItems.length,
        objectGraph: doc.objectGraph,
        extensions: doc.extensions,
        intelligence: doc.intelligence ?? null,
      });
    } finally {
      temporalState.resume();
    }
    temporalState.clear();
    this.emitHistoryState();
    if (previousIds.length > 0) {
      this.ctx.emit('canvas:items-removed', { ids: previousIds });
    }
    this.ctx.emit('canvas:items-added', { items: cleanItems });
    this.ctx.emit('canvas:relations-changed', { relations: cleanRelations });
    this.ctx.emit('viewport:changed', { viewport: doc.viewport });
  }

  clearWorkspace(): void {
    this.documentEpoch++;
    this.upgraded = false;
    this.buffer.clearPending();
    const existingIds = Array.from(this.store.getState().items.keys());
    const temporalState = this.temporal.getState();
    temporalState.pause();
    try {
      this.store.setState({
        items: new Map<string, CanvasItem>(),
        relations: new Map<string, CanvasRelation>(),
        selection: new Set<string>(),
        viewport: { ...DEFAULT_VIEWPORT, bounds: { ...DEFAULT_VIEWPORT.bounds } },
        rootPath: null,
        workspaceName: '未命名工作区',
        indexedTotalCount: 0,
        activeScanTaskId: null,
        isScanning: false,
        objectGraph: undefined,
        extensions: undefined,
        intelligence: null,
      });
    } finally {
      temporalState.resume();
    }
    temporalState.clear();
    this.emitHistoryState();
    if (existingIds.length > 0) {
      this.ctx.emit('canvas:items-removed', { ids: existingIds });
    }
    this.ctx.emit('canvas:relations-changed', { relations: [] });
    this.ctx.emit('canvas:selection-changed', { selectedIds: [] });
  }

  /** Apply workspace positioning before publishing a change, in the same undo step. */
  registerItemLayout(layout: ItemLayout): () => void {
    this.itemLayout = layout;
    return () => {
      if (this.itemLayout === layout) this.itemLayout = undefined;
    };
  }

  /** Cross-region spacing is handled by the layout, not individual card collisions. */
  sharesLayoutGroup(a: CanvasItem, b: CanvasItem): boolean {
    return !this.itemLayout || this.itemLayout.group(a) === this.itemLayout.group(b);
  }

  private applyItemLayout(
    previous: ReadonlyMap<string, CanvasItem>,
    next: Map<string, CanvasItem>,
    added: CanvasItem[],
    updated: CanvasItem[],
  ): void {
    if (!this.itemLayout) return;
    if (!added.length && previous.size === next.size && updated.every((item) => {
      const old = previous.get(item.id);
      return old && old.position === item.position && old.size === item.size &&
        old.parentGroupId === item.parentGroupId && old.metadata === item.metadata;
    })) return;
    const moves = this.itemLayout.reflow(previous, next);
    if (!moves.size) return;
    const changed = new Set([...added, ...updated].map((item) => item.id));
    for (const [id, position] of moves) {
      const item = next.get(id);
      if (!item) continue;
      const moved = { ...item, position };
      next.set(id, moved);
      if (!changed.has(id)) updated.push(moved);
    }
    for (const list of [added, updated]) {
      for (let i = 0; i < list.length; i++) list[i] = next.get(list[i]!.id)!;
    }
  }

  /** Optional features may own a node's bounds while active. Only an atomic commit
   * that includes that feature's extension key may change its constraints. */
  registerGeometryConstraint(owner:string,resolve:GeometryConstraint):()=>void {
    this.geometryConstraints.set(owner,resolve);
    return ()=>{if(this.geometryConstraints.get(owner)===resolve)this.geometryConstraints.delete(owner);};
  }
  registerLayoutExclusion(owner:string,region:()=>Pick<CanvasItem,'position'|'size'>|undefined):()=>void{
    this.layoutExclusions.set(owner,region);
    return()=>{if(this.layoutExclusions.get(owner)===region)this.layoutExclusions.delete(owner);};
  }
  getLayoutExclusions():Array<Pick<CanvasItem,'position'|'size'>> {
    return [...this.layoutExclusions.values()].flatMap(resolve=>{
      const value=resolve();return value?[value]:[];
    });
  }
  isGeometryConstrained(id:string):boolean {
    return [...this.geometryConstraints.values()].some(resolve=>Boolean(resolve(id)));
  }
  private applyGeometryConstraints(next: Map<string,CanvasItem>, added:CanvasItem[],updated:CanvasItem[],
    extensions?:WorkspaceDocument['extensions']):void {
    if(!this.geometryConstraints.size)return;
    for(const list of [added,updated]) {
      for(let i=0;i<list.length;i++){
        const item=next.get(list[i]!.id);
        if(!item)continue;
        for(const [owner,resolve] of this.geometryConstraints){
          if(extensions && Object.hasOwn(extensions,owner))continue;
          const fixed=resolve(item.id,item,next);
          if(!fixed)continue;
          const fixedItem=item.position.x===fixed.position.x&&item.position.y===fixed.position.y&&
            item.size.width===fixed.size.width&&item.size.height===fixed.size.height&&item.parentGroupId===fixed.parentGroupId?item:{...item,...fixed};
          next.set(item.id,fixedItem);list[i]=fixedItem;break;
        }
      }
    }
  }

  /** Applies a batch of item and relation mutations as a single undoable commit. */
  commitGraph(change: GraphCommit): { added: CanvasItem[]; updated: CanvasItem[]; removedIds: string[] } {
    const state = this.store.getState();
    const nextItems = new Map(state.items);
    let nextSelection: Set<string> | null = null;

    const added: CanvasItem[] = [];
    const updated: CanvasItem[] = [];
    const removedIds: string[] = [];

    for (const id of change.deletes ?? []) {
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

    for (const item of change.upserts ?? []) {
      const existed = nextItems.has(item.id);
      nextItems.set(item.id, item);
      if (existed) {
        updated.push(item);
      } else {
        added.push(item);
      }
    }

    for (const patch of change.patches ?? []) {
      const existing = nextItems.get(patch.id);
      if (!existing) {
        continue;
      }
      const { id: _id, ...rest } = patch;
      const merged: CanvasItem = {
        ...existing,
        ...rest,
        metadata: rest.metadata ? { ...existing.metadata, ...rest.metadata } : existing.metadata,
      };
      nextItems.set(patch.id, merged);
      updated.push(merged);
    }

    const relationsChanged = change.relations !== undefined && change.relations !== state.relations;
    const nextRelations = change.relations ?? state.relations;
    const itemsChanged = added.length > 0 || updated.length > 0 || removedIds.length > 0;
    if (itemsChanged && !change.layoutApplied) {
      this.applyItemLayout(state.items, nextItems, added, updated);
    }

    if(itemsChanged)this.applyGeometryConstraints(nextItems,added,updated,change.extensions);
    if (!itemsChanged && !relationsChanged && !change.objectGraph && !change.extensions) {
      return { added, updated, removedIds };
    }

    this.store.setState({
      objectGraph: change.objectGraph ?? state.objectGraph,
      extensions: change.extensions ? { ...state.extensions, ...change.extensions } : state.extensions,
      items: itemsChanged ? nextItems : state.items,
      relations: relationsChanged ? nextRelations : state.relations,
      selection: nextSelection ?? state.selection,
    });

    if (added.length > 0) {
      this.ctx.emit('canvas:items-added', { items: added });
    }
    if (updated.length > 0) {
      this.ctx.emit('canvas:items-updated', { items: updated });
    }
    if (removedIds.length > 0) {
      this.ctx.emit('canvas:items-removed', { ids: removedIds });
    }
    if (relationsChanged) {
      this.ctx.emit('canvas:relations-changed', { relations: Array.from(nextRelations.values()) });
    }

    return { added, updated, removedIds };
  }

  private stepHistory(direction: 'undo' | 'redo'): boolean {
    const temporalState = this.temporal.getState();
    if (direction === 'undo' && temporalState.pastStates.length === 0) {
      return false;
    }
    if (direction === 'redo' && temporalState.futureStates.length === 0) {
      return false;
    }

    this.replayingHistory = true;
    try {
      if (direction === 'undo') {
        temporalState.undo();
      } else {
        temporalState.redo();
      }
    } finally {
      this.replayingHistory = false;
    }

    const { items, selection } = this.store.getState();
    const nextSelection = new Set<string>();
    let pruned = false;
    for (const id of selection) {
      if (items.has(id)) {
        nextSelection.add(id);
      } else {
        pruned = true;
      }
    }
    if (pruned) {
      this.store.setState({ selection: nextSelection });
      this.ctx.emit('canvas:selection-changed', { selectedIds: Array.from(nextSelection) });
    }
    return true;
  }

  private emitReplayDiff(prev: CanvasState, next: CanvasState): void {
    if (next.items !== prev.items) {
      const added: CanvasItem[] = [];
      const updated: CanvasItem[] = [];
      const removedIds: string[] = [];
      for (const [id, item] of next.items) {
        const before = prev.items.get(id);
        if (!before) {
          added.push(item);
        } else if (before !== item) {
          updated.push(item);
        }
      }
      for (const id of prev.items.keys()) {
        if (!next.items.has(id)) {
          removedIds.push(id);
        }
      }
      if (added.length > 0) {
        this.ctx.emit('canvas:items-added', { items: added });
      }
      if (updated.length > 0) {
        this.ctx.emit('canvas:items-updated', { items: updated });
      }
      if (removedIds.length > 0) {
        this.ctx.emit('canvas:items-removed', { ids: removedIds });
      }
    }
    if (next.relations !== prev.relations) {
      this.ctx.emit('canvas:relations-changed', {
        relations: Array.from(next.relations.values()),
      });
    }
  }

  private emitHistoryState(): void {
    this.ctx.emit('canvas:history-changed', this.getHistoryState());
  }

  private registerEventHandlers(): void {
    this.ctx.effect(() => {
      const disposers = [
        this.ctx.on('intent:move-items', ({ moves }) => {
          const items = this.store.getState().items;
          const unlocked = moves.filter((m) => items.get(m.id)?.metadata.locked !== true);
          if (unlocked.length === 0) {
            return;
          }
          this.enqueuePatches(unlocked.map((m) => ({ id: m.id, position: m.position })));
          this.flush();
        }),
        this.ctx.on('intent:resize-items', ({ resizes }) => {
          const items = this.store.getState().items;
          const unlocked = resizes.filter((r) => items.get(r.id)?.metadata.locked !== true);
          if (unlocked.length === 0) {
            return;
          }
          this.enqueuePatches(
            unlocked.map((r) => {
              const existing = items.get(r.id);
              const isFolder = existing && (existing.kind === 'folder' || existing.kind === 'group');
              const metadataPatch = isFolder
                ? { metadata: { ...existing.metadata, sizePolicy: 'manual' as const } }
                : {};
              return r.position
                ? { id: r.id, size: r.size, position: r.position, ...metadataPatch }
                : { id: r.id, size: r.size, ...metadataPatch };
            }),
          );
          this.flush();
        }),
        this.ctx.on(
          'intent:connect-items',
          ({ sourceId, targetId, kind, sourceHandle, targetHandle }) => {
            const state = this.store.getState();
            if (!state.items.has(sourceId) || !state.items.has(targetId)) {
              return;
            }
            const resolvedKind = kind ?? state.defaultRelationKind;
            const verdict = this.validateConnection({
              sourceId,
              targetId,
              kind: resolvedKind,
              sourceHandle: sourceHandle ?? null,
              targetHandle: targetHandle ?? null,
            });
            if (verdict !== true) {
              this.ctx.emit('canvas:connection-rejected', {
                sourceId,
                targetId,
                reason: verdict,
              });
              return;
            }
            this.relationCounter += 1;
            const id = `rel-${sourceId}-${targetId}-${this.relationCounter}`;
            const nextRelations = new Map(state.relations);
            nextRelations.set(id, {
              id,
              sourceId,
              targetId,
              kind: resolvedKind,
              label: null,
              ...(sourceHandle ? { sourceHandle } : {}),
              ...(targetHandle ? { targetHandle } : {}),
            });
            this.commitGraph({ relations: nextRelations });
          },
        ),
        this.ctx.on('intent:add-items', ({ items, relations, select }) => {
          const state = this.store.getState();
          let nextRelations: Map<string, CanvasRelation> | undefined;
          if (relations && relations.length > 0) {
            nextRelations = new Map(state.relations);
            for (const rel of relations) {
              nextRelations.set(rel.id, rel);
            }
          }
          this.commitGraph({ upserts: items, relations: nextRelations });
          if (select !== false) {
            this.setSelection(
              items.map((item) => item.id),
              false,
            );
          }
        }),
        this.ctx.on('intent:update-items', ({ patches }) => {
          this.commitGraph({ patches });
        }),
        this.ctx.on('intent:set-relations', ({ relations }) => {
          const nextRelations = new Map<string, CanvasRelation>();
          for (const rel of relations) {
            nextRelations.set(rel.id, rel);
          }
          this.commitGraph({ relations: nextRelations });
        }),
        this.ctx.on('intent:remove-relations', ({ ids }) => {
          const state = this.store.getState();
          const nextRelations = new Map(state.relations);
          let removed = false;
          for (const id of ids) {
            if (nextRelations.delete(id)) {
              removed = true;
            }
          }
          if (removed) {
            this.commitGraph({ relations: nextRelations });
          }
        }),
        this.ctx.on('intent:reparent-items', ({ reparents }) => {
          if (reparents.length === 0) {
            return;
          }
          this.commitGraph({
            patches: reparents.map(({ id, parentGroupId, position }) => ({
              id, parentGroupId, position: { ...position },
            })),
          });
        }),
        this.ctx.on('intent:insert-on-relation', ({ relationId, item }) => {
          const state = this.store.getState();
          const relation = state.relations.get(relationId);
          if (!relation || state.items.has(item.id) || relation.kind==='contains' || relation.kind==='derived' ||
              relation.id.startsWith('rel-stage-') || relation.id.startsWith('rel-branch-')) {
            return;
          }
          this.relationCounter += 1;
          const headId = `rel-${relation.sourceId}-${item.id}-${this.relationCounter}`;
          const tailId = `rel-${item.id}-${relation.targetId}-${this.relationCounter}`;
          const nextRelations = new Map(state.relations);
          nextRelations.delete(relationId);
          nextRelations.set(headId, {
            id: headId,
            sourceId: relation.sourceId,
            targetId: item.id,
            sourceHandle:relation.sourceHandle,
            kind: relation.kind,
            label: relation.label,
          });
          nextRelations.set(tailId, {
            id: tailId,
            sourceId: item.id,
            targetId: relation.targetId,
            targetHandle:relation.targetHandle,
            kind: relation.kind,
            label: null,
          });
          const items=new Map(state.items).set(item.id,item);
          for(const id of [headId,tailId]){
            const candidate=nextRelations.get(id)!;
            const verdict=this.validateConnection({...candidate,excludeRelationId:id},{items,relations:nextRelations});
            if(verdict!==true){
              this.ctx.emit('canvas:connection-rejected',{sourceId:candidate.sourceId,targetId:candidate.targetId,reason:verdict});
              return;
            }
          }
          this.commitGraph({ upserts: [item], relations: nextRelations });
          this.setSelection([item.id], false);
        }),
        this.ctx.on('intent:duplicate-items', ({ ids, offset }) => {
          this.duplicateItems(ids, offset ?? { x: 32, y: 32 });
        }),
        this.ctx.on('intent:select-items', ({ ids, additive }) => {
          this.setSelection(ids, additive ?? false);
        }),
        this.ctx.on('intent:remove-items', ({ ids }) => {
          const items = this.store.getState().items;
          const unlockedIds = ids.filter((id) => items.get(id)?.metadata.locked !== true && !this.isGeometryConstrained(id));
          if (unlockedIds.length === 0) {
            return;
          }
          this.enqueueDeletes(unlockedIds);
          this.flush();
        }),
        this.ctx.on('fs:items-changed', ({ rootPath, changes, rescanRequired }) => {
          const active = this.store.getState().rootPath;
          if(active && rootPath && active.replaceAll('\\','/').toLowerCase()!==rootPath.replaceAll('\\','/').toLowerCase())return;
          this.buffer.enqueueChanges(changes, (entry) => this.indexedEntryToCanvasItem(entry), rescanRequired);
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

  private duplicateItems(ids: string[], offset: { x: number; y: number }): void {
    if (ids.length === 0) {
      return;
    }
    const state = this.store.getState();
    const idMap = new Map<string, string>();
    const newItems: CanvasItem[] = [];
    const batch = ++this.duplicateCounter;

    const sourceItems: CanvasItem[] = [];
    for (const id of ids) {
      const item = state.items.get(id);
      if (!item || idMap.has(id)) {
        continue;
      }
      const nextId = `${item.id}~copy-${batch}-${sourceItems.length}`;
      idMap.set(id, nextId);
      sourceItems.push(item);
    }

    for (const item of sourceItems) {
      const nextId = idMap.get(item.id)!;
      const mappedParent =
        item.parentGroupId !== null && idMap.has(item.parentGroupId)
          ? idMap.get(item.parentGroupId)!
          : item.parentGroupId;
      const copiedMetadata = { ...item.metadata };
      delete copiedMetadata.locked;
      newItems.push({
        ...item,
        id: nextId,
        parentGroupId: mappedParent,
        position: { x: item.position.x + offset.x, y: item.position.y + offset.y },
        metadata: copiedMetadata,
      });
    }

    if (newItems.length === 0) {
      return;
    }

    const newRelations: CanvasRelation[] = [];
    for (const rel of state.relations.values()) {
      const sourceId = idMap.get(rel.sourceId);
      const targetId = idMap.get(rel.targetId);
      if (sourceId && targetId) {
        this.relationCounter += 1;
        newRelations.push({
          ...rel,
          id: `rel-copy-${batch}-${this.relationCounter}`,
          sourceId,
          targetId,
        });
      }
    }

    let nextRelations: Map<string, CanvasRelation> | undefined;
    if (newRelations.length > 0) {
      nextRelations = new Map(state.relations);
      for (const rel of newRelations) {
        nextRelations.set(rel.id, rel);
      }
    }

    this.commitGraph({ upserts: newItems, relations: nextRelations });
    this.setSelection(
      newItems.map((item) => item.id),
      false,
    );
    const taskService = this.ctx.get('tasks');
    if (taskService) {
      const label =
        sourceItems.length === 1 ? sourceItems[0]!.title : `${sourceItems.length} 项`;
      const taskId = taskService.startTask({
        category: 'copy',
        title: `复制画布节点 · ${label}`,
        total: newItems.length,
        completed: newItems.length,
      });
      taskService.completeTask(taskId, `已创建 ${newItems.length} 个副本`);
    }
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
