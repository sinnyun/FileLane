import type { Context } from 'cordis';

export interface LineagePanelState {
  pairFolder?: string;
  open: boolean;
  height: number;
  pinnedCenterId: string | null;
  compareIds: string[];
}

export interface LineagePanelApi {
  getState(): LineagePanelState;
  subscribe(listener: () => void): () => void;
  showPairs(folder:string): void;
  setOpen(open: boolean): void;
  toggle(): void;
  setHeight(height: number): void;
  pinCenter(id: string | null): void;
  addCompare(id: string): void;
  removeCompare(id: string): void;
}

const DEFAULT_PANEL_HEIGHT = 260;

interface LineagePanelRecord {
  api: LineagePanelApi;
  state: LineagePanelState;
  listeners: Set<() => void>;
}

const panelRecords = new WeakMap<Context, LineagePanelRecord>();

function resolveKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function getLineagePanelApi(ctx: Context): LineagePanelApi | undefined {
  return panelRecords.get(resolveKey(ctx))?.api;
}

export function createLineagePanelApi(ctx: Context): LineagePanelApi {
  const key = resolveKey(ctx);
  const record: LineagePanelRecord = {
    api: null as unknown as LineagePanelApi,
    state: {
      open: false,
      height: DEFAULT_PANEL_HEIGHT,
      pinnedCenterId: null,
      compareIds: [],
    },
    listeners: new Set(),
  };

  const emit = (): void => {
    for (const listener of record.listeners) {
      listener();
    }
  };

  const update = (next: Partial<LineagePanelState>): void => {
    record.state = { ...record.state, ...next };
    emit();
  };

  const api: LineagePanelApi = {
    getState: () => record.state,
    subscribe: (listener) => {
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
    showPairs: folder => update({open:true,pairFolder:folder}),
    setOpen: (open) => {
      if (!open) update({pairFolder:undefined});
      if (record.state.open === open) {
        return;
      }
      update({ open });
    },
    toggle: () => {
      if (record.state.open) update({pairFolder:undefined});
      update({ open: !record.state.open });
    },
    setHeight: (height) => {
      if (record.state.height === height) {
        return;
      }
      update({ height });
    },
    pinCenter: (id) => {
      if (record.state.pinnedCenterId === id) {
        return;
      }
      update({ pinnedCenterId: id });
    },
    addCompare: (id) => {
      if (record.state.compareIds.includes(id)) {
        return;
      }
      update({ compareIds: [...record.state.compareIds, id].slice(-4) });
    },
    removeCompare: (id) => {
      if (!record.state.compareIds.includes(id)) {
        return;
      }
      update({ compareIds: record.state.compareIds.filter((c) => c !== id) });
    },
  };

  record.api = api;
  panelRecords.set(key, record);
  return api;
}

export function disposeLineagePanelApi(ctx: Context): void {
  const key = resolveKey(ctx);
  const record = panelRecords.get(key);
  if (record) {
    record.listeners.clear();
  }
  panelRecords.delete(key);
}
