import type { EdgeTypes, NodeTypes } from '@xyflow/react';
import type { Context } from 'cordis';
import type { AssistGuide } from '@core/services/assist.service';
import type {
  CanvasItem,
  CanvasRelation,
  FsChangeEvent,
  IndexedEntrySummary,
  LODLevel,
  ThumbTaskDescriptor,
} from '@shared/domain';
import type { FlowEdgeRenderOptions, FlowNodeRenderOptions } from '../logic/converters';
import { RELATION_KINDS } from '../logic/edgeMeta';
import { EMPTY_LINEAGE_VIEW, type LineageView } from '../logic/lineage';
import {
  getFileRelationCardService,
  getFolderContainerService,
  type FileRelationCardServiceLike,
  type FolderContainerServiceLike,
  type RelationCardModelLike,
} from '../logic/services';
import type { SnapSize } from '../logic/snap';
import { computeVisibleGraph, type VisibleGraph } from '../logic/visibility';
import type { CanvasFlowNode } from '../types';
import { CanvasItemNode } from './CanvasNodes';
import {
  AppearanceEdgeView,
  OrthogonalEdgeView,
  SmartBezierEdgeView,
  SmartStepEdgeView,
  SmoothStepEdgeView,
} from './WorkspaceEdges';

export interface ChildDragGhostState {
  title: string;
  kind: CanvasItem['kind'];
  displayUrl: string | null;
  x: number;
  y: number;
  canDrop: boolean;
  materialTarget?: string;
  paneHint?: string;
}


export const NODE_TYPES: NodeTypes = {
  canvasItem: CanvasItemNode,
};

export const EDGE_TYPES: EdgeTypes = {
  appearance: AppearanceEdgeView,
  smart: SmartBezierEdgeView,
  smartStep: SmartStepEdgeView,
  smoothstep: SmoothStepEdgeView,
  orthogonal: OrthogonalEdgeView,
};

export const SNAP_THRESHOLD = 6;
export const REJECTION_TOAST_MS = 2500;

export const SMART_ROUTING_LEGEND: Array<{ kind: (typeof RELATION_KINDS)[number]; routing: string }> = [
  { kind: 'link', routing: '智能贝塞尔' },
  { kind: 'reference', routing: '智能折线' },
  { kind: 'contains', routing: '平滑阶梯' },
  { kind: 'derived', routing: '正交避障' },
];

export function selectionSetsEqual(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) {
    return false;
  }
  for (const id of b) {
    if (!a.has(id)) {
      return false;
    }
  }
  return true;
}

export function guidesEqual(a: readonly AssistGuide[], b: readonly AssistGuide[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.axis !== right.axis ||
      left.value !== right.value ||
      left.from !== right.from ||
      left.to !== right.to
    ) {
      return false;
    }
  }
  return true;
}

export interface NodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function resolveNodeSize(node: CanvasFlowNode): SnapSize {
  const width = node.width ?? node.measured?.width ?? node.data.item.size.width;
  const height = node.height ?? node.measured?.height ?? node.data.item.size.height;
  return { width, height };
}

export interface RenderOverlays {
  lineage: LineageView;
  visible: VisibleGraph;
  folderContainer: FolderContainerServiceLike | undefined;
  schemaMode: boolean;
  schemaModels: Map<string, RelationCardModelLike>;
}

export function buildNodeOverlays(
  overlays: RenderOverlays,
  relations?: ReadonlyMap<string, CanvasRelation>,
): FlowNodeRenderOptions {
  return {
    // Without edges all non-selected nodes share the same dimming.
    // Style them at the stage so selection doesn't invalidate every card.
    lineage: relations?.size === 0 ? undefined : overlays.lineage,
    hiddenIds: overlays.visible.hiddenIds,
    collapsed: overlays.visible.collapsed,
    schemaCards: overlays.schemaMode ? overlays.schemaModels : undefined,
    relations,
  };
}

export function buildEdgeOverlays(overlays: RenderOverlays): FlowEdgeRenderOptions {
  return { lineage: overlays.lineage };
}

export type OverlayUpdater = (prev: RenderOverlays) => RenderOverlays;

export function readSchemaModels(ctx: Context): Map<string, RelationCardModelLike> {
  const cardService = getFileRelationCardService(ctx);
  if (!cardService) {
    return new Map();
  }
  try {
    return cardService.getAllModels();
  } catch {
    return new Map();
  }
}

export function computeVisibleGraphSafe(ctx: Context): VisibleGraph {
  const folderContainer = getFolderContainerService(ctx);
  try {
    return computeVisibleGraph(folderContainer);
  } catch {
    return computeVisibleGraph(undefined);
  }
}

export function readOverlays(ctx: Context): RenderOverlays {
  const folderContainer = getFolderContainerService(ctx);
  const visible = computeVisibleGraphSafe(ctx);
  const cardService: FileRelationCardServiceLike | undefined = getFileRelationCardService(ctx);
  const schemaMode = cardService ? cardService.isSchemaMode() : false;
  const schemaModels = schemaMode
    ? readSchemaModels(ctx)
    : new Map<string, RelationCardModelLike>();
  return {
    lineage: EMPTY_LINEAGE_VIEW,
    visible,
    folderContainer,
    schemaMode,
    schemaModels,
  };
}

const LOD_RANK: Record<LODLevel, number> = {
  lod0: 0,
  lod1: 1,
  lod2: 2,
  original: 3,
};

export function normalizeThumbPath(path: string | null | undefined): string {
  return path ? path.replace(/\\/g, '/').toLowerCase() : '';
}

export interface LazyThumbStore {
  getMap: () => ReadonlyMap<string, string>;
  getUrl: (id: string, sourcePath?: string | null) => string | undefined;
  subscribe: (listener: () => void) => () => void;
  ingest: (
    entries: ReadonlyArray<{
      id: string;
      url: string;
      lodLevel: LODLevel;
      sourcePath?: string | null;
      mtimeMs?: number;
    }>,
  ) => void;
  invalidateChanges: (changes: readonly FsChangeEvent[]) => IndexedEntrySummary[];
  filterUnrequested: (entries: readonly IndexedEntrySummary[]) => ThumbTaskDescriptor[];
  releaseRequested: (ids: readonly string[]) => void;
}

export function createLazyThumbStore(): LazyThumbStore {
  let urls = new Map<string, string>();
  const lodById = new Map<string, LODLevel>();
  const mtimeById = new Map<string, number>();
  const pathById = new Map<string, string>();
  const idsByPath = new Map<string, Set<string>>();
  const urlByPath = new Map<string, { url: string; lodLevel: LODLevel; mtimeMs: number }>();
  const requested = new Map<string, number>();
  const staleIds = new Set<string>();
  const listeners = new Set<() => void>();

  const registerPathId = (id: string, normPath: string) => {
    if (!normPath) return;
    const prevPath = pathById.get(id);
    if (prevPath && prevPath !== normPath) {
      const prevSet = idsByPath.get(prevPath);
      prevSet?.delete(id);
      if (prevSet && prevSet.size === 0) idsByPath.delete(prevPath);
    }
    pathById.set(id, normPath);
    let set = idsByPath.get(normPath);
    if (!set) {
      set = new Set();
      idsByPath.set(normPath, set);
    }
    set.add(id);
  };

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getMap: () => urls,
    getUrl: (id, sourcePath) => {
      const byId = urls.get(id);
      if (byId) {
        return byId;
      }
      const norm = normalizeThumbPath(sourcePath);
      return norm ? urlByPath.get(norm)?.url : undefined;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ingest: (entries) => {
      const draft: { map: Map<string, string> | null } = { map: null };
      const applyToId = (id: string, url: string, lodLevel: LODLevel, mtimeMs: number | undefined, normPath: string) => {
        const prevLod = lodById.get(id);
        const prevMtime = mtimeById.get(id) ?? 0;
        const incomingMtime = typeof mtimeMs === 'number' && Number.isFinite(mtimeMs) ? mtimeMs : 0;
        const isStale = staleIds.has(id);
        const isNewer = incomingMtime > 0 && incomingMtime > prevMtime;
        const isOlder = incomingMtime > 0 && prevMtime > 0 && incomingMtime < prevMtime;
        const expected = requested.get(id);
        if (isStale && expected && incomingMtime && incomingMtime !== expected) return;
        if (isOlder && !isStale) {
          return;
        }
        // Never downgrade an already-cached higher-res thumbnail for the same mtime.
        if (!isStale && !isNewer && prevLod !== undefined && LOD_RANK[lodLevel] < LOD_RANK[prevLod]) {
          return;
        }
        if (normPath) {
          registerPathId(id, normPath);
        }
        staleIds.delete(id);
        if (incomingMtime > 0) {
          mtimeById.set(id, incomingMtime);
        }
        if (urls.get(id) === url && prevLod === lodLevel) {
          return;
        }
        if (!draft.map) {
          draft.map = new Map(urls);
        }
        draft.map.delete(id);
        draft.map.set(id, url);
        lodById.set(id, lodLevel);
      };

      for (const { id, url, lodLevel, sourcePath, mtimeMs } of entries) {
        if (!url) {
          continue;
        }
        const normPath = normalizeThumbPath(sourcePath ?? pathById.get(id));
        const incomingMtime = typeof mtimeMs === 'number' && Number.isFinite(mtimeMs) ? mtimeMs : 0;
        if (normPath) {
          const expected = requested.get(id);
          if (staleIds.has(id) && expected && incomingMtime && incomingMtime !== expected) continue;
          const prevByPath = urlByPath.get(normPath);
          const isNewerByPath = incomingMtime > 0 && incomingMtime > (prevByPath?.mtimeMs ?? 0);
          if (
            !prevByPath ||
            isNewerByPath ||
            (incomingMtime === (prevByPath.mtimeMs ?? 0) &&
              LOD_RANK[lodLevel] >= LOD_RANK[prevByPath.lodLevel])
          ) {
            urlByPath.set(normPath, { url, lodLevel, mtimeMs: incomingMtime });
          }
        }
        applyToId(id, url, lodLevel, mtimeMs, normPath);
        // Propagate fresh thumbnail to any sibling alias sharing the same sourcePath.
        if (normPath) {
          const siblings = idsByPath.get(normPath);
          if (siblings && siblings.size > 1) {
            for (const siblingId of siblings) {
              if (siblingId !== id) {
                applyToId(siblingId, url, lodLevel, mtimeMs, normPath);
              }
            }
          }
        }
      }
      const updated = draft.map;
      if (!updated) {
        return;
      }
      while (updated.size > 800) {
        const oldest = updated.keys().next().value;
        if (!oldest) {
          break;
        }
        const oldUrl = updated.get(oldest);
        updated.delete(oldest);
        lodById.delete(oldest);
        mtimeById.delete(oldest);
        staleIds.delete(oldest);
        requested.delete(oldest);
        const oldPath = pathById.get(oldest);
        pathById.delete(oldest);
        if (oldPath) {
          const set = idsByPath.get(oldPath);
          set?.delete(oldest);
          if (set && set.size === 0) idsByPath.delete(oldPath);
          if (urlByPath.get(oldPath)?.url === oldUrl) {
            urlByPath.delete(oldPath);
          }
        }
      }
      urls = updated;
      notify();
    },
    invalidateChanges: (changes) => {
      if (changes.length === 0) {
        return [];
      }
      let nextUrls: Map<string, string> | null = null;
      const toRefresh: IndexedEntrySummary[] = [];
      const seenRefresh = new Set<string>();

      for (const change of changes) {
        const normPath = normalizeThumbPath(change.path);
        const knownIds = new Set<string>();
        if (normPath) {
          const byPath = idsByPath.get(normPath);
          if (byPath) {
            for (const id of byPath) knownIds.add(id);
          }
        }
        if (change.entry?.id && (urls.has(change.entry.id) || requested.has(change.entry.id))) {
          knownIds.add(change.entry.id);
        }

        if (change.kind === 'removed') {
          if (normPath) {
            urlByPath.delete(normPath);
            idsByPath.delete(normPath);
          }
          for (const id of knownIds) {
            if (urls.has(id)) {
              if (!nextUrls) nextUrls = new Map(urls);
              nextUrls.delete(id);
            }
            lodById.delete(id);
            mtimeById.delete(id);
            pathById.delete(id);
            requested.delete(id);
            staleIds.delete(id);
          }
          continue;
        }

        if (normPath) {
          urlByPath.delete(normPath);
        }
        if (knownIds.size === 0) {
          continue;
        }

        const entry = change.entry;
        let needsRefresh = false;
        for (const id of knownIds) {
          // An affirmative OS change wins over equal/older displayed mtimes:
          // save-as/replacement and sync tools often preserve timestamps.
          requested.delete(id);
          staleIds.add(id);
          needsRefresh = true;
        }

        if (
          needsRefresh &&
          entry &&
          entry.kind === 'image' &&
          entry.mimeType !== 'image/svg+xml' &&
          !entry.path.toLowerCase().endsWith('.svg') &&
          !seenRefresh.has(entry.id)
        ) {
          seenRefresh.add(entry.id);
          if (normPath) {
            registerPathId(entry.id, normPath);
          }
          toRefresh.push(entry);
        }
      }

      if (nextUrls) {
        urls = nextUrls;
        notify();
      }
      return toRefresh;
    },
    filterUnrequested: (entries) => {
      const tasks: ThumbTaskDescriptor[] = [];
      let reusedAny = false;
      let nextUrls: Map<string, string> | null = null;
      for (const entry of entries) {
        if (entry.kind !== 'image') {
          continue;
        }
        if (entry.mimeType === 'image/svg+xml' || entry.path.toLowerCase().endsWith('.svg')) {
          continue;
        }
        const normPath = normalizeThumbPath(entry.path);
        if (normPath) {
          registerPathId(entry.id, normPath);
        }
        const entryMtime = typeof entry.mtimeMs === 'number' && Number.isFinite(entry.mtimeMs) ? entry.mtimeMs : 0;
        const cachedMtime = mtimeById.get(entry.id) ?? 0;
        const isStale = staleIds.has(entry.id) || (entryMtime > 0 && cachedMtime > 0 && entryMtime !== cachedMtime);
        const alreadyRequested =
          requested.has(entry.id) && requested.get(entry.id) === entryMtime;
        if (alreadyRequested) {
          continue;
        }
        if (!isStale && urls.has(entry.id)) {
          continue;
        }
        // Reuse an already-decoded fresh thumbnail for the same sourcePath (e.g. from
        // a canvas node or dragged-out ref card) with zero extra backend decode.
        const sharedByPath = normPath ? urlByPath.get(normPath) : undefined;
        if (
          !isStale &&
          sharedByPath &&
          LOD_RANK[sharedByPath.lodLevel] >= LOD_RANK.lod1 &&
          (entryMtime === 0 || sharedByPath.mtimeMs === entryMtime)
        ) {
          if (!nextUrls) {
            nextUrls = new Map(urls);
          }
          nextUrls.set(entry.id, sharedByPath.url);
          lodById.set(entry.id, sharedByPath.lodLevel);
          if (sharedByPath.mtimeMs > 0) {
            mtimeById.set(entry.id, sharedByPath.mtimeMs);
          }
          reusedAny = true;
          continue;
        }
        if (isStale) staleIds.add(entry.id);
        requested.set(entry.id, entryMtime);
        tasks.push({
          id: entry.id,
          sourcePath: entry.path,
          archiveSource: null,
          mtimeMs: entryMtime,
          targetLod: 'lod1',
        });
      }
      if (reusedAny && nextUrls) {
        urls = nextUrls;
        notify();
      }
      return tasks;
    },
    releaseRequested: (ids) => {
      for (const id of ids) {
        requested.delete(id);
        if (urls.has(id)) {
          staleIds.add(id);
        }
      }
    },
  };
}

export function listDirectChildItems(items: ReadonlyMap<string, CanvasItem>, folderId: string): CanvasItem[] {
  const result: CanvasItem[] = [];
  for (const it of items.values()) {
    if (it.parentGroupId === folderId) {
      result.push(it);
    }
  }
  return result;
}

