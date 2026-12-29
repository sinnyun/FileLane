import type { Context } from 'cordis';
import type {
  CanvasItem,
  PublicArchiveEntry,
  PublicArchiveKind,
  PublicArchiveStoreFile,
} from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  buildCanvasItemFromPublicArchive,
  buildPublicArchiveDraftFromCanvasItem,
  extractFileExtension,
  findFreeCanvasPosition,
} from '@shared/publicArchiveNode';
import type { PublicArchiveService, PublicArchiveTab } from '../types';

const WEB_STORAGE_KEY = 'filelane.publicArchive.v1';

function createEmptyStore(): PublicArchiveStoreFile {
  return {
    version: 1,
    storageDir: null,
    entries: [],
    updatedAt: new Date().toISOString(),
  };
}

function readWebStore(): PublicArchiveStoreFile {
  try {
    const raw = localStorage.getItem(WEB_STORAGE_KEY);
    if (!raw) return createEmptyStore();
    const parsed = JSON.parse(raw) as Partial<PublicArchiveStoreFile>;
    if (!Array.isArray(parsed.entries)) return createEmptyStore();
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      storageDir: typeof parsed.storageDir === 'string' ? parsed.storageDir : null,
      entries: parsed.entries,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return createEmptyStore();
  }
}

function writeWebStore(store: PublicArchiveStoreFile): void {
  try {
    localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors in debug web mode.
  }
}

function projectBaseName(rootPath: string | null): string | null {
  if (!rootPath) return null;
  const cleaned = rootPath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cleaned;
}

export function createPublicArchiveService(ctx: Context): PublicArchiveService {
  let store: PublicArchiveStoreFile = ctx.bridge.isTauri() ? createEmptyStore() : readWebStore();
  let open = false;
  let activeTab: PublicArchiveTab = 'all';
  const listeners = new Set<() => void>();

  const notify = () => {
    listeners.forEach((listener) => listener());
  };

  const persist = async (next: PublicArchiveStoreFile) => {
    store = { ...next, updatedAt: new Date().toISOString() };
    notify();
    if (ctx.bridge.isTauri()) {
      await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_SAVE, { store });
    } else {
      writeWebStore(store);
    }
  };

  const reload = async (): Promise<PublicArchiveEntry[]> => {
    if (ctx.bridge.isTauri()) {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_LOAD, {});
      if (res?.store && Array.isArray(res.store.entries)) {
        store = res.store;
      }
    } else {
      store = readWebStore();
    }
    notify();
    return store.entries;
  };

  const upsertEntry: PublicArchiveService['upsertEntry'] = async (draft) => {
    const now = new Date().toISOString();
    const existing = draft.id ? store.entries.find((e) => e.id === draft.id) : undefined;
    const entry: PublicArchiveEntry = existing
      ? {
          ...existing,
          ...draft,
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: now,
        }
      : {
          ...draft,
          id: draft.id ?? `pub-${crypto.randomUUID()}`,
          createdAt: now,
          updatedAt: now,
        };

    const nextEntries = existing
      ? store.entries.map((e) => (e.id === existing.id ? entry : e))
      : [entry, ...store.entries];
    await persist({ ...store, entries: nextEntries });
    return entry;
  };

  const removeEntry = async (id: string) => {
    const nextEntries = store.entries.filter((e) => e.id !== id);
    if (nextEntries.length === store.entries.length) return;
    await persist({ ...store, entries: nextEntries });
  };

  const scanTemplateSlots = async (id: string): Promise<PublicArchiveEntry | null> => {
    const target = store.entries.find((e) => e.id === id);
    if (!target || !target.sourcePath) return null;
    if (!ctx.bridge.isTauri()) {
      ctx.ui.pushToast('扫描 .cdr 模板图层需要桌面端 TraceDraw 支持', 'warning');
      return target;
    }
    const inspected = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE, {
      path: target.sourcePath,
      scanTemplate: true,
    });
    if (!inspected.exists) {
      ctx.ui.pushToast(`模板文件不存在：${target.sourcePath}`, 'error');
      return target;
    }
    const updated = await upsertEntry({
      ...target,
      fileMeta: inspected.fileMeta ?? target.fileMeta,
      templateSlots: inspected.templateSlots ?? target.templateSlots,
      templateScannedAt: inspected.templateSlots
        ? new Date().toISOString()
        : target.templateScannedAt,
    });
    if (inspected.scanWarning) {
      ctx.ui.pushToast(inspected.scanWarning, 'warning');
    } else if (inspected.templateSlots) {
      ctx.ui.pushToast(`已识别 ${inspected.templateSlots.length} 个脚本化槽位`, 'success');
    }
    return updated;
  };

  const addFromCanvasItem = async (
    item: CanvasItem,
    explicitKind?: PublicArchiveKind,
  ): Promise<PublicArchiveEntry> => {
    const rootPath = ctx.canvasState.getState().rootPath;
    const draft = buildPublicArchiveDraftFromCanvasItem(
      item,
      projectBaseName(rootPath),
      explicitKind,
    );
    const saved = await upsertEntry(draft);
    if (
      saved.kind === 'template' &&
      saved.sourcePath &&
      extractFileExtension(saved.sourcePath) === 'cdr' &&
      ctx.bridge.isTauri()
    ) {
      const scanned = await scanTemplateSlots(saved.id);
      if (scanned) return scanned;
    }
    ctx.ui.pushToast(`已加入公共档案：${saved.title}`, 'success');
    return saved;
  };

  const addToCurrentProject: PublicArchiveService['addToCurrentProject'] = async (entry, mode) => {
    const state = ctx.canvasState.getState();
    if (!state.rootPath) {
      const message = '请先打开一个项目画布，再添加公共档案内容';
      ctx.ui.pushToast(message, 'warning');
      return { ok: false, message };
    }

    let resolvedPath = entry.sourcePath;
    if (mode === 'copy' && entry.sourcePath && ctx.bridge.isTauri()) {
      try {
        const res = await ctx.bridge.invoke(IPC_COMMANDS.FS_COPY_ENTRY, {
          sourcePath: entry.sourcePath,
          targetDir: state.rootPath,
        });
        resolvedPath = res.newPath;
      } catch (err) {
        const message = `复制到当前项目失败：${String(err)}`;
        ctx.ui.pushToast(message, 'error');
        return { ok: false, message };
      }
    }

    const size =
      entry.kind === 'palette' || !resolvedPath
        ? { width: 260, height: 160 }
        : { width: 240, height: 200 };
    const position = findFreeCanvasPosition(state.viewport, size, state.items.values());
    const maxZ = Array.from(state.items.values()).reduce((z, i) => Math.max(z, i.zIndex), 0);
    const item = buildCanvasItemFromPublicArchive(entry, {
      targetPath: resolvedPath,
      mode,
      position,
      zIndex: maxZ + 1,
    });

    ctx.canvasState.commitGraph({ upserts: [item], layoutApplied: true });
    ctx.canvasState.setSelection([item.id], false);
    const message =
      mode === 'copy'
        ? `已复制到项目并加入画布：${entry.title}`
        : `已作为外联引用加入画布：${entry.title}`;
    ctx.ui.pushToast(message, 'success');
    return { ok: true, message, itemId: item.id };
  };

  return {
    getEntries: () => store.entries,
    getTemplates: () => store.entries.filter((e) => e.kind === 'template'),
    getAssets: () => store.entries.filter((e) => e.kind === 'asset'),
    getPalettes: () => store.entries.filter((e) => e.kind === 'palette'),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    upsertEntry,
    removeEntry,
    scanTemplateSlots,
    addFromCanvasItem,
    addToCurrentProject,
    isOpen: () => open,
    openPanel: (tab) => {
      if (tab) activeTab = tab;
      open = true;
      notify();
    },
    closePanel: () => {
      if (!open) return;
      open = false;
      notify();
    },
    togglePanel: () => {
      open = !open;
      notify();
    },
    getActiveTab: () => activeTab,
    setActiveTab: (tab) => {
      activeTab = tab;
      notify();
    },
  };
}
