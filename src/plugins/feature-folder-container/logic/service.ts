import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import {
  computeCollapsedInfo,
  computeHiddenIds,
  computeProxiedRelations,
  getCollapsedIds,
  isCollapsedContainer,
  isContainerKind,
} from './containers';
import {
  DEFAULT_COLLISION_GAP,
  clampDirectorySize,
  computeCollisionAvoidancePatches,
  getDirectorySizeForCount,
  readDirectorySizePolicy,
} from './directorySize';
import type {
  CollapsedContainerInfo,
  FolderContainerApi,
  ProxiedRelation,
} from '../types';

interface FolderContainerRecord {
  api: FolderContainerApi;
  revision: number;
  listeners: Set<() => void>;
}

const records = new WeakMap<Context, FolderContainerRecord>();

function resolveKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function getFolderContainerRecord(ctx: Context): FolderContainerRecord | undefined {
  return records.get(resolveKey(ctx));
}

export function getFolderContainerApi(ctx: Context): FolderContainerApi | undefined {
  return records.get(resolveKey(ctx))?.api;
}

export function getFolderContainerRevision(ctx: Context): number {
  return records.get(resolveKey(ctx))?.revision ?? 0;
}

export function subscribeFolderContainer(ctx: Context, listener: () => void): () => void {
  const record = records.get(resolveKey(ctx));
  if (!record) {
    return () => {};
  }
  record.listeners.add(listener);
  return () => {
    record.listeners.delete(listener);
  };
}

export function createFolderContainerApi(ctx: Context): FolderContainerApi {
  const read = () => ctx.canvasState.getState();
  const record: FolderContainerRecord = {
    api: null as unknown as FolderContainerApi,
    revision: 0,
    listeners: new Set<() => void>(),
  };

  const notify = (changedId: string | null): void => {
    record.revision += 1;
    const state = read();
    const collapsedIds = getCollapsedIds(state.items);
    ctx.emit('folder-container:changed', { collapsedIds, changedId });
    for (const listener of record.listeners) {
      listener();
    }
  };

  const api: FolderContainerApi = {
    isCollapsed(itemId: string): boolean {
      return isCollapsedContainer(read().items.get(itemId));
    },
    getCollapsedIds(): string[] {
      return getCollapsedIds(read().items);
    },
    getHiddenIds(): Set<string> {
      const state = read();
      return computeHiddenIds(state.items, new Set(getCollapsedIds(state.items)));
    },
    getProxiedRelations(): ProxiedRelation[] {
      const state = read();
      return computeProxiedRelations(
        state.items,
        state.relations,
        new Set(getCollapsedIds(state.items)),
      );
    },
    getCollapsedInfo(): Map<string, CollapsedContainerInfo> {
      const state = read();
      return computeCollapsedInfo(state.items, new Set(getCollapsedIds(state.items)));
    },
    toggle(itemId: string): boolean {
      const item = read().items.get(itemId);
      if (!item || !isContainerKind(item)) {
        return false;
      }
      return api.setCollapsed(itemId, !isCollapsedContainer(item));
    },
    setCollapsed(itemId: string, collapsed: boolean): boolean {
      const item = read().items.get(itemId);
      if (!item || !isContainerKind(item)) {
        return false;
      }
      if (isCollapsedContainer(item) === collapsed) {
        return true;
      }
      ctx.canvasState.commitGraph({
        patches: [
          {
            id: itemId,
            metadata: {
              ...item.metadata,
              collapsed,
              collapsedAt: collapsed ? Date.now() : null,
            },
          },
        ],
      });
      notify(itemId);
      return true;
    },
    findCollapsedAt(point): string | null {
      const state = read();
      const collapsedIds = new Set(getCollapsedIds(state.items));
      let best: string | null = null;
      let bestArea = Number.POSITIVE_INFINITY;
      for (const info of computeCollapsedInfo(state.items, collapsedIds).values()) {
        const { bounds } = info;
        if (
          point.x >= bounds.x &&
          point.x <= bounds.x + bounds.width &&
          point.y >= bounds.y &&
          point.y <= bounds.y + bounds.height
        ) {
          const area = bounds.width * bounds.height;
          if (area < bestArea) {
            bestArea = area;
            best = info.id;
          }
        }
      }
      return best;
    },
    getDirectorySizeForCount,
    clampDirectorySize,
    readDirectorySizePolicy,
    computeCollisionAvoidancePatches: (items, resizedId, resizedPos, resizedSize, gap = DEFAULT_COLLISION_GAP) =>
      computeCollisionAvoidancePatches(items, resizedId, resizedPos, resizedSize, gap),
  };

  record.api = api;
  records.set(resolveKey(ctx), record);
  return api;
}

export function disposeFolderContainerApi(ctx: Context): void {
  const record = records.get(resolveKey(ctx));
  if (record) {
    record.listeners.clear();
    records.delete(resolveKey(ctx));
  }
}

export function notifyFolderContainerSync(ctx: Context): void {
  const record = records.get(resolveKey(ctx));
  if (!record) {
    return;
  }
  record.revision += 1;
  for (const listener of record.listeners) {
    listener();
  }
}

export type { CanvasItem };
