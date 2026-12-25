import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { buildRelationCardModel, summarizeRelations } from './schema';
import type { RelationCardModel, RelationCardSummary } from '../types';

export interface FileRelationCardApi {
  /** Builds (and caches per revision) the schema card model of an item. */
  getModel(itemId: string): RelationCardModel | null;
  /** All card models for the current canvas state. */
  getAllModels(): Map<string, RelationCardModel>;
  /** Relation summary (inbound/outbound counts and kinds) for an item. */
  getSummary(itemId: string): RelationCardSummary;
  /** Schema card rendering mode toggle for the workspace renderer. */
  isSchemaMode(): boolean;
  setSchemaMode(enabled: boolean): void;
  subscribe(listener: () => void): () => void;
}

interface ControllerRecord {
  api: FileRelationCardApi;
  revision: number;
  schemaMode: boolean;
  listeners: Set<() => void>;
}

const controllers = new WeakMap<Context, ControllerRecord>();

function resolveKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function getFileRelationCardRecord(ctx: Context): ControllerRecord | undefined {
  return controllers.get(resolveKey(ctx));
}

export function getFileRelationCardApi(ctx: Context): FileRelationCardApi | undefined {
  return controllers.get(resolveKey(ctx))?.api;
}

export function getFileRelationCardRevision(ctx: Context): number {
  return controllers.get(resolveKey(ctx))?.revision ?? 0;
}

export function createFileRelationCardController(ctx: Context): FileRelationCardApi {
  const record: ControllerRecord = {
    api: null as unknown as FileRelationCardApi,
    revision: 0,
    schemaMode: false,
    listeners: new Set<() => void>(),
  };

  const notifyAll = (): void => {
    record.revision += 1;
    for (const listener of record.listeners) {
      listener();
    }
  };

  const api: FileRelationCardApi = {
    getModel(itemId: string): RelationCardModel | null {
      const item = ctx.canvasState.getState().items.get(itemId);
      return item ? buildRelationCardModel(item) : null;
    },
    getAllModels(): Map<string, RelationCardModel> {
      const models = new Map<string, RelationCardModel>();
      for (const item of ctx.canvasState.getState().items.values()) {
        models.set(item.id, buildRelationCardModel(item));
      }
      return models;
    },
    getSummary(itemId: string): RelationCardSummary {
      return summarizeRelations(itemId, ctx.canvasState.getState().relations);
    },
    isSchemaMode(): boolean {
      return record.schemaMode;
    },
    setSchemaMode(enabled: boolean): void {
      if (record.schemaMode === enabled) {
        return;
      }
      record.schemaMode = enabled;
      notifyAll();
    },
    subscribe(listener: () => void): () => void {
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
  };

  record.api = api;
  controllers.set(resolveKey(ctx), record);
  return api;
}

export function disposeFileRelationCardController(ctx: Context): void {
  const record = controllers.get(resolveKey(ctx));
  if (record) {
    record.listeners.clear();
    controllers.delete(resolveKey(ctx));
  }
}

export function notifyFileRelationCardChange(ctx: Context): void {
  const record = controllers.get(resolveKey(ctx));
  if (!record) {
    return;
  }
  record.revision += 1;
  record.listeners.forEach((listener) => listener());
}

export type { CanvasItem };
