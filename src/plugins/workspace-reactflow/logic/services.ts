import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, CanvasRelationKind, Point2D } from '@shared/domain';

/**
 * Structural views of services published by sibling feature plugins. They are
 * read through `ctx.get(...)` so the workspace plugin never imports another
 * plugin's module (architecture guard) and keeps working when a plugin is
 * disabled.
 */

export interface CardPortLike {
  id: string;
  label: string;
  dataType: string;
  kind: 'source' | 'target';
}

export interface CardRowLike {
  id: string;
  label: string;
  value: string;
  ports: CardPortLike[];
}

export interface RelationCardModelLike {
  itemId: string;
  title: string;
  kindLabel: string;
  subtitle: string;
  rows: CardRowLike[];
  inputPorts: CardPortLike[];
  outputPorts: CardPortLike[];
  defaultTargetHandleId: string;
  defaultSourceHandleId: string;
}

export interface FileRelationCardServiceLike {
  getModel(itemId: string): RelationCardModelLike | null;
  getAllModels(): Map<string, RelationCardModelLike>;
  isSchemaMode(): boolean;
  setSchemaMode(enabled: boolean): void;
  subscribe(listener: () => void): () => void;
}

export interface ProxiedRelationLike {
  id: string;
  sourceId: string;
  targetId: string;
  kind: CanvasRelationKind;
  label: string | null;
  sourceProxied: boolean;
  targetProxied: boolean;
  original: CanvasRelation;
}

export interface CollapsedInfoLike {
  id: string;
  hiddenCount: number;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface FolderContainerServiceLike {
  isCollapsed(itemId: string): boolean;
  getCollapsedIds(): string[];
  getHiddenIds(): Set<string>;
  getProxiedRelations(): ProxiedRelationLike[];
  getCollapsedInfo(): Map<string, CollapsedInfoLike>;
  toggle(itemId: string): boolean;
  setCollapsed(itemId: string, collapsed: boolean): boolean;
  findCollapsedAt(point: Point2D): string | null;
}

function asService<T>(value: unknown): T | undefined {
  return typeof value === 'object' && value !== null ? (value as T) : undefined;
}

export function getFolderContainerService(ctx: Context): FolderContainerServiceLike | undefined {
  try {
    return asService<FolderContainerServiceLike>(ctx.get('folderContainer'));
  } catch {
    return undefined;
  }
}

export function getFileRelationCardService(ctx: Context): FileRelationCardServiceLike | undefined {
  try {
    return asService<FileRelationCardServiceLike>(ctx.get('fileRelationCard'));
  } catch {
    return undefined;
  }
}

export type { CanvasItem };
