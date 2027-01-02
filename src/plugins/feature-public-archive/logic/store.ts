import type { Context } from 'cordis';
import type {
  CanvasItem,
  PublicArchiveEntry,
  PublicArchiveKind,
  PublicArchiveStoreFile,
} from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { TemplateScanSelection } from '@shared/extensionHost';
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
  const raw = localStorage.getItem(WEB_STORAGE_KEY);
  return raw ? JSON.parse(raw) : createEmptyStore();
}

function unique(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

// Legacy JSON stores use v1/v2. SQLite exports managed entries as v3.
function normalize(store: PublicArchiveStoreFile): PublicArchiveStoreFile {
  if (!store || ![1, 2, 3].includes(store.version)) throw new Error('不支持的资产库版本');
  if (!Array.isArray(store.entries)) throw new Error('资产库清单无效');
  return {
    ...store,
    groups: unique([...(store.groups ?? []), ...store.entries.map((entry) => entry.category)]),
    tags: unique([...(store.tags ?? []), ...store.entries.flatMap((entry) => entry.tags)]),
  };
}

function projectBaseName(rootPath: string | null): string | null {
  if (!rootPath) return null;
  const cleaned = rootPath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cleaned;
}

export function createPublicArchiveService(ctx: Context): PublicArchiveService {
  let store = createEmptyStore();
  let loadError = '';
  let open = false;
  let activeTab: PublicArchiveTab = 'all';
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  // Every edit reads the last successful write, including the paths returned by the desktop.
  let pending = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const job = pending.then(operation);
    pending = job.then(
      () => {},
      () => {},
    );
    return job;
  }

  // Actions queued behind a directory picker still belong to the library the person saw.
  function enqueueHere<T>(operation: () => Promise<T>) {
    const directory = store.storageDir ?? null;
    return enqueue(async () => {
      if (directory !== (store.storageDir ?? null))
        throw new Error('资产库文件夹已切换，请重新选择项目');
      return operation();
    });
  }

  const publish = (next: PublicArchiveStoreFile) => {
    store = normalize(next);
    loadError = '';
    notify();
  };

  const reload = () =>
    enqueue(async () => {
      try {
        publish(
          ctx.bridge.isTauri()
            ? (await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_LOAD, {})).store
            : readWebStore(),
        );
        return store.entries;
      } catch (error) {
        loadError = String(error);
        notify();
        throw error;
      }
    });

  const selectDirectory = () =>
    enqueue(async () => {
      if (!ctx.bridge.isTauri()) return false;
      const { path } = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
        title: '选择资产库文件夹（已有档案将直接打开，否则复制当前档案）',
      });
      if (!path) return false;
      const result = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_SET_DIRECTORY, {
        directory: path,
      });
      publish(result.store);
      return true;
    });

  const persist = async (next: PublicArchiveStoreFile) => {
    if (loadError) throw new Error('资产库未能加载，请先重试或选择已有资产库文件夹');
    const updated = normalize({ ...next, updatedAt: new Date().toISOString() });
    if (ctx.bridge.isTauri()) {
      const result = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_SAVE, {
        store: updated,
        expectedUpdatedAt: store.updatedAt,
      });
      if (!result.saved) throw new Error('资产库保存失败');
      publish(result.store);
    } else {
      localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(updated));
      publish(updated);
    }
  };

  const changeLabel: PublicArchiveService['changeLabel'] = (type, previous, name) =>
    enqueueHere(async () => {
      const next = name.trim();
      const labels = store[type] ?? [];
      if (previous === next) return;
      if (previous && !labels.includes(previous)) throw new Error('该名称已不存在');
      if (next && labels.includes(next)) throw new Error('该名称已存在');
      const entries = store.entries.map((entry) => {
        if (!previous) return entry;
        const updatedAt = new Date().toISOString();
        if (type === 'groups' && entry.category === previous) {
          return { ...entry, category: next, updatedAt };
        }
        if (type === 'tags' && entry.tags.includes(previous)) {
          return {
            ...entry,
            tags: entry.tags.map((tag) => (tag === previous ? next : tag)).filter(Boolean),
            updatedAt,
          };
        }
        return entry;
      });
      await persist({
        ...store,
        [type]: [...labels.filter((item) => item !== previous), next].filter(Boolean),
        entries,
      });
    });

  const saveEntry: PublicArchiveService['upsertEntry'] = async (draft, editor) => {
    if (editor && editor.storageDir !== (store.storageDir ?? null))
      throw new Error('资产库文件夹已切换，请重新打开编辑器');
    const now = new Date().toISOString();
    const existing = draft.id ? store.entries.find((e) => e.id === draft.id) : undefined;
    if (draft.id && !existing) throw new Error('档案已移除，请刷新后重试');
    if (existing && editor?.original) {
      // Preserve non-form changes (e.g. template scanning or a concurrent group rename).
      const original = editor.original;
      const patch: Partial<PublicArchiveEntry> = {};
      for (const field of ['kind', 'title', 'category', 'tags', 'note', 'paletteColors'] as const) {
        const value = draft[field];
        const same = (other: unknown) =>
          JSON.stringify(value ?? null) === JSON.stringify(other ?? null);
        if (same(original[field]) || same(existing[field])) continue;
        if (JSON.stringify(original[field] ?? null) !== JSON.stringify(existing[field] ?? null))
          throw new Error(
            '同一项内容已被其他编辑修改，草稿已保留。请复制所需内容，再重新打开最新档案。',
          );
        Object.assign(patch, { [field]: value });
      }
      draft = { ...existing, ...patch };
    }
    if (!draft.title.trim()) throw new Error('请填写档案名称');
    if (!existing && ctx.bridge.isTauri() && !store.storageDir)
      throw new Error('请先选择资产库文件夹');
    const entry: PublicArchiveEntry = {
      ...existing,
      ...draft,
      title: draft.title.trim(),
      category: draft.category.trim(),
      tags: unique(draft.tags),
      id: existing?.id ?? `pub-${crypto.randomUUID()}`,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const entries = existing
      ? store.entries.map((e) => (e.id === existing.id ? entry : e))
      : [entry, ...store.entries];
    await persist({ ...store, entries });
    return store.entries.find((e) => e.id === entry.id)!;
  };
  const upsertEntry: PublicArchiveService['upsertEntry'] = (draft, editor) =>
    enqueueHere(() => saveEntry(draft, editor));

  const importFiles: PublicArchiveService['importFiles'] = (paths, group, tags) =>
    enqueueHere(async () => {
      if (loadError || !store.storageDir || !ctx.bridge.isTauri())
        throw new Error('请先选择资产库文件夹');
      const result = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_IMPORT, {
        directory: store.storageDir,
        paths,
        group,
        tags,
        batchId: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
      });
      if (result.count) publish(result.store);
      return result.count;
    });

  const updateSelection: PublicArchiveService['updateSelection'] = (ids, change) =>
    enqueueHere(async () => {
      const selected = new Set(ids);
      if (!store.entries.some((entry) => selected.has(entry.id))) return;
      if (change !== 'remove' && change.collection !== undefined) {
        const name = change.collection;
        if (!name.trim() || /[\\/]/.test(name) || name === '.' || name === '..')
          throw new Error('资料名称无效');
        if (store.entries.some((entry) => !selected.has(entry.id) && entry.collection === name))
          throw new Error('资料库已存在同名资料');
      }
      const updatedAt = new Date().toISOString();
      const entries =
        change === 'remove'
          ? store.entries.filter((entry) => !selected.has(entry.id))
          : store.entries.map((entry) =>
              !selected.has(entry.id)
                ? entry
                : {
                    ...entry,
                    updatedAt,
                    category: change.group ?? entry.category,
                    collection: change.collection ?? entry.collection,
                    tags: unique([...entry.tags, ...(change.addTags ?? [])]).filter(
                      (tag) => !change.removeTags?.includes(tag),
                    ),
                  },
            );
      await persist({ ...store, entries });
    });

  // Each entry keeps only its latest in-flight scan; late responses cannot
  // replace fields already consumed by Studio's batch template table.
  const pendingScans = new Map<string, symbol>();
  const scanTemplateSlots = async (
    id: string, templateScanner?: TemplateScanSelection,
  ): Promise<PublicArchiveEntry | null> => {
    const scanDirectory = store.storageDir;
    const target = store.entries.find((e) => e.id === id);
    if (!target || !target.sourcePath) return null;
    if (!ctx.bridge.isTauri()) {
      ctx.ui.pushToast('扫描模板图层需要桌面端支持', 'warning');
      return target;
    }
    const token = Symbol(id);
    pendingScans.set(id, token);
    try {
      const inspected = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE, {
        path: target.sourcePath,
        scanTemplate: true,
        ...(templateScanner ? { templateScanner } : {}),
      });
      if (pendingScans.get(id) !== token) return null;
      if (!inspected.exists) {
        ctx.ui.pushToast(`模板文件不存在：${target.sourcePath}`, 'error');
        return target;
      }
      const updated = await enqueue(async () => {
        const current = store.entries.find((entry) => entry.id === id);
        if (
          pendingScans.get(id) !== token ||
          store.storageDir !== scanDirectory ||
          !current ||
          current.sourcePath !== target.sourcePath
        )
          return null;
        return saveEntry({
          ...current,
          fileMeta: inspected.fileMeta ?? current.fileMeta,
          templateSlots: inspected.templateSlots ?? current.templateSlots,
          templateScannedAt: inspected.templateSlots
            ? new Date().toISOString()
            : current.templateScannedAt,
        });
      });
      if (!updated || pendingScans.get(id) !== token) return null;
      if (inspected.scanWarning) {
        ctx.ui.pushToast(inspected.scanWarning, 'warning');
      } else if (inspected.templateSlots) {
        ctx.ui.pushToast(`已识别 ${inspected.templateSlots.length} 个脚本化槽位`, 'success');
      }
      return updated;
    } finally {
      if (pendingScans.get(id) === token) pendingScans.delete(id);
    }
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
    await pending;
    if (ctx.bridge.isTauri() && !store.storageDir && !(await selectDirectory())) {
      throw new Error('未选择资产库文件夹，未添加文件');
    }
    const saved = await upsertEntry(draft);
    if (
      saved.kind === 'template' &&
      saved.sourcePath &&
      ['cdr', 'tdraw'].includes(extractFileExtension(saved.sourcePath) ?? '') &&
      ctx.bridge.isTauri()
    ) {
      const scanned = await scanTemplateSlots(saved.id);
      if (scanned) return scanned;
    }
    ctx.ui.pushToast(`已加入资产库：${saved.title}`, 'success');
    return saved;
  };

  const addToCurrentProject: PublicArchiveService['addToCurrentProject'] = async (entry, mode) => {
    let state = ctx.canvasState.getState();
    const epoch = ctx.canvasState.getDocumentEpoch();
    if (!state.rootPath) {
      const message = '请先打开一个项目画布，再添加资产库内容';
      ctx.ui.pushToast(message, 'warning');
      return { ok: false, message };
    }

    let resolvedPath = entry.sourcePath;
    if (mode === 'copy') {
      if (!entry.sourcePath || !ctx.bridge.isTauri()) {
        const message = '请在桌面端复制档案文件';
        ctx.ui.pushToast(message, 'warning');
        return { ok: false, message };
      }
      try {
        const res = await ctx.bridge.invoke(IPC_COMMANDS.FS_COPY_ENTRY, {
          sourcePath: entry.sourcePath,
          targetDir: state.rootPath,
          targetRoot: state.rootPath,
        });
        resolvedPath = res.newPath;
        if (
          ctx.canvasState.getDocumentEpoch() !== epoch ||
          ctx.canvasState.getState().rootPath !== state.rootPath
        ) {
          const message = `文件已复制到 ${resolvedPath}，项目已切换，未添加画布节点`;
          ctx.ui.pushToast(message, 'warning');
          return { ok: false, message };
        }
        state = ctx.canvasState.getState();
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
    if (ctx.bridge.isTauri() && state.rootPath) {
      void ctx.bridge
        .invoke(IPC_COMMANDS.ASSET_VAULT_BATCH_MUTATE, {
          ids: [entry.id],
          addUsageProject: {
            name: projectBaseName(state.rootPath) ?? state.rootPath!,
            rootPath: state.rootPath!,
          },
        })
        .catch(() => {});
    }
    const message =
      mode === 'copy'
        ? `已复制到项目并加入画布：${entry.title}`
        : `已作为外联引用加入画布：${entry.title}`;
    ctx.ui.pushToast(message, 'success');
    return { ok: true, message, itemId: item.id };
  };

  return {
    getStore: () => store,
    getLoadError: () => loadError,
    selectDirectory,
    importFiles,
    updateSelection,
    changeLabel,
    getEntries: () => store.entries,
    getTemplates: () => store.entries.filter((e) => e.kind === 'template'),
    getAssets: () => store.entries.filter((e) => e.kind === 'asset' && !e.fileMeta?.isDirectory),
    getPalettes: () => store.entries.filter((e) => e.kind === 'palette'),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    upsertEntry,
    removeEntry: (id) => updateSelection([id], 'remove'),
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
