import type { Context } from 'cordis';
import type { DialogState } from '../types';

export interface DialogStoreApi {
  getState(): DialogState;
  openRename(itemId: string): void;
  closeRename(): void;
  openEdgeLabel(relationId: string): void;
  closeEdgeLabel(): void;
  subscribe(listener: () => void): () => void;
}

interface DialogRecord {
  api: DialogStoreApi;
  state: DialogState;
  listeners: Set<() => void>;
}

const dialogRecords = new WeakMap<Context, DialogRecord>();

function resolveKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function getDialogStoreApi(ctx: Context): DialogStoreApi | undefined {
  return dialogRecords.get(resolveKey(ctx))?.api;
}

export function createDialogStoreApi(ctx: Context): DialogStoreApi {
  const key = resolveKey(ctx);
  const record: DialogRecord = {
    api: null as unknown as DialogStoreApi,
    state: {
      renameTargetId: null,
      edgeLabelTargetId: null,
    },
    listeners: new Set(),
  };

  const emit = (): void => {
    for (const listener of record.listeners) {
      listener();
    }
  };

  const api: DialogStoreApi = {
    getState: () => record.state,
    openRename: (itemId) => {
      record.state = { renameTargetId: itemId, edgeLabelTargetId: null };
      emit();
    },
    closeRename: () => {
      if (!record.state.renameTargetId) {
        return;
      }
      record.state = { ...record.state, renameTargetId: null };
      emit();
    },
    openEdgeLabel: (relationId) => {
      record.state = { renameTargetId: null, edgeLabelTargetId: relationId };
      emit();
    },
    closeEdgeLabel: () => {
      if (!record.state.edgeLabelTargetId) {
        return;
      }
      record.state = { ...record.state, edgeLabelTargetId: null };
      emit();
    },
    subscribe: (listener) => {
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
  };

  record.api = api;
  dialogRecords.set(key, record);
  return api;
}

export function disposeDialogStoreApi(ctx: Context): void {
  const key = resolveKey(ctx);
  const record = dialogRecords.get(key);
  if (record) {
    record.listeners.clear();
  }
  dialogRecords.delete(key);
}
