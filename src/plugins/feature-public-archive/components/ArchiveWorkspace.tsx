import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { RailToggle } from '@core/shell/WorkspaceControls';
import { WorkspaceOutlet, useActiveWorkspaceId } from '@core/shell/WorkspaceScope';
import { useFileOperations } from '@core/file-tools/useFileOperations';
import { ArchiveDrop } from './ArchiveDrop';
import { EagleImportConfirm, EagleImportMenu, useEagleImport } from './EagleImport';
import { eaglePathMode } from '../logic/eagleVault';
import { VirtualMasonryGrid } from '@shared/VirtualMasonryGrid';
import { VirtualScrollGrid } from '@shared/VirtualScrollGrid';
import { formatFileSize, type FileBrowserItem } from '@core/file-browser';
import {
  FilterIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GridIcon,
  HardDriveIcon,
  LayersIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  LinkIcon,
  ListChecksIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SparklesIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
  TriangleAlertIcon,
  XIcon,
} from '@shared/icons';
import { IPC_COMMANDS, type AssetLayoutItem } from '@shared/protocol';
import type { PublicArchiveEntry, SmartFolder } from '@shared/domain';
import { useAssetVault } from '../logic/vaultClient';
import { AssetContextMenu, type AssetMenuAnchor } from './AssetContextMenu';
import { AssetCard } from './AssetCard';
import { AssetLightbox } from './AssetLightbox';
import { ColorFilterBar } from './ColorFilterBar';
import { SmartFolderModal } from './SmartFolderModal';
import { EntryForm, LabelForm, type ArchiveDraft } from './ArchiveForms';
import { ArchiveInspector } from './ArchiveInspector';
import { archiveItem } from '../logic/archiveBrowser';
import './ArchiveWorkspace.css';

type ViewMode = 'masonry' | 'justified' | 'grid' | 'list';

export function ArchiveWorkspace({ ctx }: WorkspaceComponentProps) {
  const service = ctx.publicArchive!;
  const store = useSyncExternalStore(service.subscribe, service.getStore);
  const loadError = useSyncExternalStore(service.subscribe, service.getLoadError);
  const vault = useAssetVault(ctx);
  const ops = useFileOperations();
  const active = useActiveWorkspaceId() === 'archive';
  const desktop = vault.isDesktop;
  const eagle = useEagleImport(ctx, vault, active);

  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>('justified');
  const [cardSize, setCardSize] = useState(280);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const [workspaceBusy, setBusy] = useState(false);
  const busy = workspaceBusy || eagle.pending !== null || eagle.target !== null;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [assetMenu, setAssetMenu] = useState<AssetMenuAnchor | null>(null);
  const closeAssetMenu = useCallback(() => setAssetMenu(null), []);
  useEffect(() => { setAssetMenu(null); }, [active, vault.activeVaultId, vault.query, viewMode]);
  const [editor, setEditor] = useState<ArchiveDraft | 'labels' | 'remove' | 'delete-disk' | null>(
    null,
  );
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [smartModal, setSmartModal] = useState<{ open: boolean; initial?: SmartFolder | null }>({
    open: false,
  });
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [colorHex, setColorHex] = useState('');
  const [colorTol, setColorTol] = useState(0.22);
  const [tagMode, setTagMode] = useState<'and' | 'or'>('and');
  const lastClickedIndexRef = useRef<number | null>(null);

  // Web fallback: synthesize AssetLayoutItem[] directly from publicArchive store
  const webEntries = useMemo(() => {
    if (desktop) return new Map<string, PublicArchiveEntry>();
    const map = new Map<string, PublicArchiveEntry>();
    for (const e of store.entries) map.set(e.id, e);
    return map;
  }, [desktop, store.entries]);

  const effectiveLayout: AssetLayoutItem[] = useMemo(() => {
    if (desktop) return vault.layout;
    const q = vault.query;
    const needle = (q.query ?? '').trim().toLowerCase();
    return store.entries
      .filter((e) => {
        if (q.category !== undefined && q.category !== null && e.category !== q.category)
          return false;
        if (q.ext && (e.fileMeta?.ext ?? '').toLowerCase() !== q.ext.toLowerCase()) return false;
        if (q.tags?.length) {
          const hit =
            q.tagMode === 'or'
              ? q.tags.some((t) => e.tags.includes(t))
              : q.tags.every((t) => e.tags.includes(t));
          if (!hit) return false;
        }
        if (q.minRating && (e.rating ?? 0) < q.minRating) return false;
        if (needle && !`${e.title} ${e.tags.join(' ')} ${e.note ?? ''}`.toLowerCase().includes(needle))
          return false;
        return true;
      })
      .map((e) => ({
        id: e.id,
        aspectRatio: e.fileMeta?.aspectRatio ?? 4 / 3,
        thumbState: e.fileMeta?.thumbState ?? 'none',
        isDir: e.fileMeta?.isDirectory === true,
        ext: e.fileMeta?.ext ?? '',
        kind: e.kind,
        storageMode: e.storageMode ?? 'managed',
        status: e.diskIdentity?.status ?? 'online',
        thumbKey: e.fileMeta?.thumbKey ?? null,
        thumbProviderVer: e.fileMeta?.thumbProviderVer ?? null,
        rev: e.updatedAt,
      }));
  }, [desktop, vault.layout, vault.query, store.entries]);

  const resolveEntry = useCallback(
    (id: string): PublicArchiveEntry | undefined =>
      desktop ? vault.getEntry(id) : webEntries.get(id),
    [desktop, vault, webEntries],
  );

  // Sync currently visible window IDs to backend batched fetcher
  const handleVisibleRange = useCallback(
    (_start: number, _end: number, items: readonly AssetLayoutItem[]) => {
      if (!desktop || !items.length) return;
      vault.ensureWindow(items.map((it) => it.id));
    },
    [desktop, vault],
  );

  const selectedEntries = useMemo(() => {
    const out: PublicArchiveEntry[] = [];
    for (const id of selectedIds) {
      const e = resolveEntry(id);
      if (e) out.push(e);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds, resolveEntry, vault.entriesVersion]);

  const selectedBrowserItems: FileBrowserItem[] = useMemo(
    () => selectedEntries.map(archiveItem),
    [selectedEntries],
  );

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      ctx.ui.pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const hasFilters = Boolean(
    vault.query.query ||
      vault.query.sourceId ||
      vault.query.folderId ||
      vault.query.smartFolderId ||
      vault.query.collection ||
      (vault.query.category !== undefined && vault.query.category !== null) ||
      vault.query.tags?.length ||
      vault.query.ext ||
      vault.query.status ||
      vault.query.storageMode ||
      vault.query.minRating ||
      vault.query.colorHex,
  );

  const clearFilters = () => {
    setColorHex('');
    vault.setQuery({});
    setSelectedIds(new Set());
  };

  const handleOpenOrCreateVault = () =>
    run(async () => {
      const { path } = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
        title: '选择或新建资产库文件夹（已有旧档案将自动无损导入 SQLite）',
      });
      if (!path) return;
      const migrated = await vault.createOrOpenVault(path);
      await service.reload().catch(() => {});
      setSelectedIds(new Set());
      ctx.ui.pushToast(
        migrated ? '已自动从旧版 public-archive.json 无损升级资产库' : '已打开资产库',
        'success',
      );
    });

  const handleAddIndexFolder = () =>
    run(async () => {
      if (!vault.activeVaultId) {
        const { path: vp } = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
          title: '请先选择资产库存储目录',
        });
        if (!vp) return;
        await vault.createOrOpenVault(vp);
      }
      const { path } = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
        title: '选择要建立索引的文件夹（原文件保留不搬移）',
      });
      if (!path) return;
      if (eaglePathMode(path) === 'index') {
        if (!vault.activeVaultId) { ctx.ui.pushToast('请点击 Eagle → 索引 Eagle 资源库', 'warning'); return; }
        await eagle.begin('index', { path });
        return;
      }
      await vault.addIndexSource(path);
      ctx.ui.pushToast('已添加索引目录，正在后台高速扫描入库', 'success');
    });

  const handleImportManaged = (paths?: string[]) =>
    run(async () => {
      if (!vault.activeVaultId) {
        const { path: vp } = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
          title: '请先选择资产库存储目录',
        });
        if (!vp) return;
        await vault.createOrOpenVault(vp);
      }
      const count = await vault.importManaged(
        paths,
        vault.query.category ?? '',
        vault.query.tags ?? [],
        vault.query.folderId ? [vault.query.folderId] : [],
      );
      if (count > 0) {
        ctx.ui.pushToast(`已托管收录 ${count} 项`, 'success');
        void service.reload().catch(() => {});
      }
    });

  const handlePasteImport = () =>
    run(async () => {
      const result = await ctx.bridge.invoke(IPC_COMMANDS.FS_CLIPBOARD_GET, {});
      const paths = result.paths.length ? result.paths : ops.clipboard?.paths;
      if (!paths?.length) throw new Error('请先复制文件或文件夹');
      await handleImportManaged([...paths]);
    });

  const handleCardSelect = useCallback(
    (index: number, item: AssetLayoutItem, e: React.MouseEvent) => {
      setEditor(null);
      setSelectedIds((prev) => {
        if (e.shiftKey && lastClickedIndexRef.current !== null) {
          const from = Math.min(lastClickedIndexRef.current, index);
          const to = Math.max(lastClickedIndexRef.current, index);
          const next = new Set(e.ctrlKey || e.metaKey ? prev : []);
          for (let i = from; i <= to; i++) {
            const it = effectiveLayout[i];
            if (it) next.add(it.id);
          }
          return next;
        }
        if (e.ctrlKey || e.metaKey) {
          const next = new Set(prev);
          if (next.has(item.id)) next.delete(item.id);
          else next.add(item.id);
          lastClickedIndexRef.current = index;
          return next;
        }
        lastClickedIndexRef.current = index;
        return new Set([item.id]);
      });
      if (desktop) vault.ensureWindow([item.id]);
    },
    [desktop, effectiveLayout, vault],
  );

  const handleCardContextMenu = (index: number, item: AssetLayoutItem, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    let ids = selectedIds.has(item.id) ? selectedIds : new Set([item.id]);
    // Filters or a background refresh may have hidden some previously selected rows.
    if (ids.size > 1) {
      const visible = effectiveLayout.filter(row => ids.has(row.id));
      if (visible.length !== ids.size) ids = new Set(visible.map(row => row.id));
    }
    if (ids !== selectedIds) {
      setSelectedIds(ids);
      lastClickedIndexRef.current = index;
    }
    setEditor(null);
    if (desktop && ids.size <= 200) vault.ensureWindow([...ids]);
    setAssetMenu({
      x: event.clientX, y: event.clientY, screenX: event.screenX, screenY: event.screenY,
      ids, vaultId: vault.activeVaultId,
    });
  };

  const handleCardOpen = useCallback(
    (item: AssetLayoutItem) => {
      if (desktop) vault.ensureWindow([item.id]);
      setLightboxId(item.id);
    },
    [desktop, vault],
  );

  const lightboxIndex = lightboxId
    ? effectiveLayout.findIndex((it) => it.id === lightboxId)
    : -1;
  const lightboxEntry = lightboxId ? resolveEntry(lightboxId) : undefined;

  const ready = desktop ? Boolean(vault.activeVaultId) : true;
  const facets = vault.facets;

  const toolbar = (
    <div className="fl-bw-cmd-group">
      <RailToggle
        side="left"
        label="资产库导航"
        className="fl-bw-btn"
        open={left}
        onToggle={() => setLeft(!left)}
      />

      {desktop && (
        <div className="fl-vault-switcher">
          <select
            aria-label="切换资产库"
            value={vault.activeVaultId ?? ''}
            disabled={busy}
            onChange={(e) => {
              const id = e.target.value;
              if (id === '__new__') {
                void handleOpenOrCreateVault();
              } else if (id) {
                void run(() => vault.switchVault(id));
              }
            }}
          >
            {!vault.vaults.length && <option value="">未选择资产库</option>}
            {vault.vaults.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.entryCount})
              </option>
            ))}
            <option value="__new__">+ 打开 / 新建资产库…</option>
          </select>
        </div>
      )}

      <button
        type="button"
        className="fl-bw-btn fl-bw-btn-accent"
        disabled={!desktop || busy}
        onClick={() => void handleAddIndexFolder()}
        title="订阅文件夹建立索引，原文件保留在原路径不搬移"
      >
        <LinkIcon size={14} />
        添加索引目录
      </button>

      <button
        type="button"
        className="fl-bw-btn"
        disabled={!desktop || busy}
        onClick={() => void handleImportManaged()}
        title="拷贝文件到资产库托管区"
      >
        <PlusIcon size={14} />
        托管导入
      </button>

      {desktop && <EagleImportMenu disabled={busy || !vault.activeVaultId} begin={(mode) => void eagle.begin(mode)} />}
      <button type="button" className="fl-bw-btn" disabled={!desktop || busy} onClick={handlePasteImport}>
        <LayersIcon size={14} />
        粘贴导入
      </button>

      <button
        type="button"
        className="fl-bw-btn"
        disabled={busy || !ready}
        onClick={() => {
          setRight(true);
          setEditor('labels');
        }}
      >
        <TagIcon size={14} />
        分组和标签
      </button>

      <button
        type="button"
        className="fl-bw-btn"
        disabled={busy || !ready}
        onClick={() => {
          setRight(true);
          setEditor({
            title: '',
            kind: 'palette',
            category: vault.query.category ?? '',
            tags: vault.query.tags ?? [],
            sourcePath: null,
            paletteColors: ['#1d4ed8', '#f59e0b', '#111827'],
          });
        }}
      >
        <SparklesIcon size={14} />
        新建配色
      </button>

      {desktop && (
        <button
          type="button"
          className="fl-bw-btn"
          disabled={busy || !ready}
          onClick={() =>
            void run(async () => {
              const r = await vault.relinkMissing();
              ctx.ui.pushToast(
                `已自检 ${r.checked} 项：重连 ${r.relinked} 项，更新离线状态 ${r.offlineUpdated} 项`,
                'info',
              );
            })
          }
          title="检查离线磁盘与缺失文件并尝试按 File ID / 哈希自动重连"
        >
          <HardDriveIcon size={14} />
          断链自检
        </button>
      )}

      <button
        type="button"
        className="fl-bw-btn"
        aria-label="刷新资产库"
        title="刷新资产库"
        disabled={busy}
        onClick={() => void run(async () => {
          if (!desktop) return service.reload();
          if (vault.activeVaultId) await vault.rescanSource();
          await vault.refreshAll();
          setRetryEpoch((n) => n + 1);
        })}
      >
        <RotateCwIcon size={14} />
      </button>
    </div>
  );

  const sidebar = (
    <aside className="fl-bw-sidebar fl-vault-sidebar" aria-label="资产库导航">
      <button
        type="button"
        className="fl-archive-link"
        aria-pressed={!hasFilters}
        onClick={clearFilters}
      >
        <GridIcon size={15} />
        <span>全部资产</span>
        <small>{desktop ? (facets?.totalCount ?? 0) : store.entries.length}</small>
      </button>

      {desktop && (
        <>
          <button
            type="button"
            className="fl-archive-link"
            aria-pressed={vault.query.status === 'offline'}
            onClick={() =>
              vault.setQuery((q) => ({
                ...q,
                status: q.status === 'offline' ? null : 'offline',
              }))
            }
          >
            <HardDriveIcon size={14} />
            <span>离线资产</span>
            <small>{facets?.statuses.find((s) => s.key === 'offline')?.count ?? 0}</small>
          </button>

          <button
            type="button"
            className="fl-archive-link"
            aria-pressed={vault.query.status === 'missing'}
            onClick={() =>
              vault.setQuery((q) => ({
                ...q,
                status: q.status === 'missing' ? null : 'missing',
              }))
            }
          >
            <TriangleAlertIcon size={14} />
            <span>缺失待重连</span>
            <small>{facets?.statuses.find((s) => s.key === 'missing')?.count ?? 0}</small>
          </button>

          <div className="fl-bw-sidebar-title">
            <span>来源</span>
          </div>
          {facets?.sources.map((src) => (
            <div key={src.id} className="fl-vault-sidebar-row" data-drop-archive="" data-drop-source={src.id}>
              <button
                type="button"
                className="fl-archive-link"
                title={src.kind === 'eagle_library' ? `Eagle 原地索引 · ${src.rootPath ?? src.name}` : undefined}
                aria-pressed={vault.query.sourceId === src.id}
                onClick={() =>
                  vault.setQuery((q) => ({
                    ...q,
                    sourceId: q.sourceId === src.id ? null : src.id,
                  }))
                }
              >
                {src.mode === 'managed' ? <FolderInputIcon size={14} /> : <LinkIcon size={14} />}
                <span>{src.name}</span>
                <small>{src.count}</small>
              </button>
              {src.kind === 'eagle_library' && (
                <button type="button" className="fl-vault-mini-btn" disabled={busy}
                  title={`重新定位 Eagle 资源库：${src.rootPath ?? src.name}`}
                  aria-label={`重新定位 ${src.name}`} onClick={() => void eagle.begin('relink', { source: src, folderId: null })}>
                  <FolderOpenIcon size={13} />
                </button>
              )}
              {src.mode === 'indexed' && src.rootPath && (
                <button
                  type="button"
                  className="fl-vault-mini-btn"
                  aria-label={`重新扫描 ${src.name}`}
                  title="重新扫描"
                  onClick={() => void run(async () => {
                    await vault.rescanSource(src.id);
                    setRetryEpoch((n) => n + 1);
                  })}
                >
                  <RotateCwIcon size={12} />
                </button>
              )}
            </div>
          ))}

          <div className="fl-bw-sidebar-title fl-vault-title-action">
            <span>虚拟文件夹</span>
            <button
              type="button"
              className="fl-vault-mini-btn"
              aria-label="新建虚拟文件夹"
              onClick={() => setShowNewFolder((v) => !v)}
            >
              <FolderPlusIcon size={13} />
            </button>
          </div>
          {showNewFolder && (
            <div className="fl-archive-row fl-vault-inline-create">
              <input
                aria-label="新文件夹名称"
                placeholder="输入文件夹名"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newFolderName.trim()) {
                    void run(async () => {
                      await vault.manageFolders({
                        action: 'create',
                        name: newFolderName.trim(),
                        parentId: vault.query.folderId ?? null,
                      });
                      setNewFolderName('');
                      setShowNewFolder(false);
                    });
                  }
                }}
              />
              <button
                type="button"
                className="fl-bw-btn"
                disabled={!newFolderName.trim()}
                onClick={() =>
                  void run(async () => {
                    await vault.manageFolders({
                      action: 'create',
                      name: newFolderName.trim(),
                      parentId: vault.query.folderId ?? null,
                    });
                    setNewFolderName('');
                    setShowNewFolder(false);
                  })
                }
              >
                添加
              </button>
            </div>
          )}
          {eagle.folders.map(({ folder: vf, depth, breadcrumb }) => (
            <div key={vf.id} className="fl-vault-sidebar-row" data-drop-archive="" data-drop-folder={vf.id}>
              <button
                type="button"
                className={`fl-archive-link${depth ? ' is-child' : ''}`}
                title={breadcrumb}
                style={depth ? { paddingInlineStart: 10 + Math.min(8, depth) * 13 } : undefined}
                aria-pressed={vault.query.folderId === vf.id}
                onClick={() =>
                  vault.setQuery((q) => ({
                    ...q,
                    folderId: q.folderId === vf.id ? null : vf.id,
                  }))
                }
              >
                <FolderIcon size={14} />
                <span>{vf.name}</span>
                <small>{vf.count}</small>
              </button>
              <button
                type="button"
                className="fl-vault-mini-btn"
                aria-label={`删除文件夹 ${vf.name}`}
                onClick={() =>
                  void run(async () => {
                    await vault.manageFolders({ action: 'delete', id: vf.id });
                    if (vault.query.folderId === vf.id) {
                      vault.setQuery((q) => ({ ...q, folderId: null }));
                    }
                  })
                }
              >
                <TrashIcon size={11} />
              </button>
            </div>
          ))}

          <div className="fl-bw-sidebar-title fl-vault-title-action">
            <span>智能文件夹</span>
            <button
              type="button"
              className="fl-vault-mini-btn"
              aria-label="新建智能文件夹"
              onClick={() => setSmartModal({ open: true, initial: null })}
            >
              <PlusIcon size={13} />
            </button>
          </div>
          {facets?.smartFolders.map((sf) => (
            <div key={sf.id} className="fl-vault-sidebar-row">
              <button
                type="button"
                className="fl-archive-link"
                aria-pressed={vault.query.smartFolderId === sf.id}
                onClick={() =>
                  vault.setQuery((q) => ({
                    ...q,
                    smartFolderId: q.smartFolderId === sf.id ? null : sf.id,
                  }))
                }
              >
                <FilterIcon size={14} />
                <span>{sf.name}</span>
              </button>
              <button
                type="button"
                className="fl-vault-mini-btn"
                aria-label={`删除智能文件夹 ${sf.name}`}
                onClick={() =>
                  void run(async () => {
                    await vault.manageSmartFolders({ action: 'delete', id: sf.id });
                    if (vault.query.smartFolderId === sf.id) {
                      vault.setQuery((q) => ({ ...q, smartFolderId: null }));
                    }
                  })
                }
              >
                <TrashIcon size={11} />
              </button>
            </div>
          ))}
        </>
      )}

      <div className="fl-bw-sidebar-title">分组</div>
      {(desktop ? (facets?.categories ?? []) : (store.groups ?? []).map((g) => ({ key: g, count: 0 }))).map(
        (cat) => (
          <button
            type="button"
            key={cat.key || '__empty__'}
            className="fl-archive-link"
            aria-pressed={vault.query.category === cat.key}
            onClick={() =>
              vault.setQuery((q) => ({
                ...q,
                category: q.category === cat.key ? null : cat.key,
              }))
            }
          >
            <LayersIcon size={14} />
            <span>{cat.key || '未分组'}</span>
            {cat.count > 0 && <small>{cat.count}</small>}
          </button>
        ),
      )}

      <div className="fl-bw-sidebar-title fl-vault-title-action">
        <span>标签</span>
        <button
          type="button"
          className="fl-vault-mini-btn"
          aria-label="切换标签匹配模式"
          onClick={() => {
            const next = tagMode === 'and' ? 'or' : 'and';
            setTagMode(next);
            vault.setQuery((q) => ({ ...q, tagMode: next }));
          }}
        >
          {tagMode.toUpperCase()}
        </button>
      </div>
      <div className="fl-pa-tags">
        {(desktop ? (facets?.tags ?? []) : (store.tags ?? []).map((t) => ({ key: t, count: 0 }))).map(
          (tag) => {
            const activeTag = Boolean(vault.query.tags?.includes(tag.key));
            return (
              <button
                type="button"
                key={tag.key}
                className="fl-bw-btn"
                aria-pressed={activeTag}
                onClick={() =>
                  vault.setQuery((q) => {
                    const prev = q.tags ?? [];
                    const next = prev.includes(tag.key)
                      ? prev.filter((t) => t !== tag.key)
                      : [...prev, tag.key];
                    return { ...q, tags: next, tagMode };
                  })
                }
              >
                {tag.key}
                {tag.count > 0 ? ` ${tag.count}` : ''}
              </button>
            );
          },
        )}
      </div>

      <WorkspaceOutlet region="left" />
    </aside>
  );

  const canDeleteDiskSelection = selectedIds.size > 0 && selectedEntries.length === selectedIds.size &&
    selectedEntries.every(entry => {
      if (entry.storageMode !== 'indexed') return true;
      const source = facets?.sources.find(s => s.id === entry.sourceId);
      return !!source && source.kind !== 'eagle_library';
    });
  const detail = (
    <aside className="fl-bw-preview" aria-label="资产详情">
      <div className="fl-bw-preview-header">
        <strong>{editor ? '管理资产' : '资产详情'}</strong>
      </div>
      <div className="fl-bw-preview-body">
        {editor === 'labels' ? (
          <LabelForm service={service} run={run} onCancel={() => setEditor(null)} />
        ) : editor === 'remove' ? (
          <>
            <strong>从资产库移除 {selectedIds.size} 项？</strong>
            <p>
              仅移除资产库索引不会删除磁盘原件。{canDeleteDiskSelection ? '删除磁盘原文件是下方独立操作。' : '此选区不提供磁盘删除。'}
            </p>
            <div className="fl-archive-row">
              <button
                type="button"
                className="fl-bw-btn"
                disabled={!selectedIds.size || busy}
                onClick={() =>
                  void run(async () => {
                    const ids = [...selectedIds];
                    if (desktop) {
                      await vault.batchMutate({ ids, removeFromVault: true });
                    } else {
                      await service.updateSelection(ids, 'remove');
                    }
                    setSelectedIds(new Set());
                    setEditor(null);
                  })
                }
              >
                仅移除索引
              </button>
              <button type="button" className="fl-bw-btn" onClick={() => setEditor(null)}>
                取消
              </button>
            </div>
            {desktop && canDeleteDiskSelection && (
              <button
                type="button"
                className="fl-bw-btn is-danger"
                onClick={() => setEditor('delete-disk')}
              >
                <TrashIcon size={13} />
                危险：同时删除磁盘原文件…
              </button>
            )}
          </>
        ) : editor === 'delete-disk' ? (
          <>
            <strong>确认永久删除 {selectedIds.size} 个磁盘原文件？</strong>
            <p>此操作不可恢复，将会删除文件并同时清除资产库记录。</p>
            <div className="fl-archive-row">
              <button
                type="button"
                className="fl-bw-btn is-danger"
                disabled={busy || !canDeleteDiskSelection}
                onClick={() =>
                  void run(async () => {
                    if (!canDeleteDiskSelection) return;
                    const r = await vault.deleteFilesDangerous([...selectedIds]);
                    ctx.ui.pushToast(
                      `已删除 ${r.deleted} 项${r.failed.length ? `，失败 ${r.failed.length} 项` : ''}`,
                      r.failed.length ? 'warning' : 'success',
                    );
                    setSelectedIds(new Set());
                    setEditor(null);
                  })
                }
              >
                确认删除原文件
              </button>
              <button type="button" className="fl-bw-btn" onClick={() => setEditor(null)}>
                取消
              </button>
            </div>
          </>
        ) : editor ? (
          <EntryForm
            service={service}
            draft={editor}
            run={run}
            onCancel={() => setEditor(null)}
            onSaved={() => {
              setEditor(null);
              if (desktop) void vault.refreshAll();
            }}
          />
        ) : (
          <ArchiveInspector
            key={[...selectedIds].join('|')}
            ctx={ctx}
            selected={selectedBrowserItems}
            ids={[...selectedIds]}
            vaultId={vault.activeVaultId}
            virtualFolders={facets?.virtualFolders ?? []}
            onBatchMutate={
              desktop
                ? (patch) => run(() => vault.batchMutate({ ids: [...selectedIds], ...patch }))
                : undefined
            }
            onFilterColor={(hex) => {
              setColorHex(hex);
              vault.setQuery((q) => ({ ...q, colorHex: hex, colorTolerance: colorTol }));
            }}
            run={run}
            edit={(entry) => {
              setRight(true);
              setEditor(entry);
            }}
            remove={() => {
              setRight(true);
              setEditor('remove');
            }}
            navigate={() => {}}
          />
        )}
        <WorkspaceOutlet region="right" />
      </div>
    </aside>
  );

  const locationName = [
    facets?.sources.find((source) => source.id === vault.query.sourceId)?.name,
    facets?.virtualFolders.find((folder) => folder.id === vault.query.folderId)?.name,
    facets?.smartFolders.find((folder) => folder.id === vault.query.smartFolderId)?.name,
    vault.query.category === '' ? '未分组' : vault.query.category,
    vault.query.status === 'offline' && '离线资产',
    vault.query.status === 'missing' && '缺失待重连',
  ].filter(Boolean).join(' · ') || '全部资产';

  const center = (
    <div className="fl-bw-center fl-vault-center">
      <div className="fl-vault-heading">
        <div className="fl-vault-location">
          <strong title={locationName}>{locationName}</strong>
          <small>{effectiveLayout.length} 项</small>
        </div>
        {viewMode !== 'list' && (
          <input
            type="range"
            aria-label="缩放卡片大小"
            className="fl-vault-zoom"
            min={120}
            max={360}
            step={10}
            value={cardSize}
            onChange={(e) => setCardSize(Number(e.target.value))}
          />
        )}

        <div className="fl-vault-view-modes" role="group" aria-label="视图模式">
          <button
            type="button"
            className="fl-bw-btn"
            aria-label="瀑布流视图"
            aria-pressed={viewMode === 'masonry'}
            onClick={() => setViewMode('masonry')}
          >
            <LayoutDashboardIcon size={14} />
          </button>
          <button
            type="button"
            className="fl-bw-btn"
            aria-label="等高流视图"
            aria-pressed={viewMode === 'justified'}
            onClick={() => setViewMode('justified')}
          >
            <LayoutGridIcon size={14} />
          </button>
          <button
            type="button"
            className="fl-bw-btn"
            aria-label="网格视图"
            aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode('grid')}
          >
            <GridIcon size={14} />
          </button>
          <button
            type="button"
            className="fl-bw-btn"
            aria-label="列表视图"
            aria-pressed={viewMode === 'list'}
            onClick={() => setViewMode('list')}
          >
            <ListChecksIcon size={14} />
          </button>
        </div>

        <div className="fl-vault-search">
          <SearchIcon size={14} />
          <input
            type="search"
            aria-label="搜索资产"
            placeholder="全文搜索标题、路径、标签、备注…"
            value={vault.query.query ?? ''}
            onChange={(e) => vault.setQuery((q) => ({ ...q, query: e.target.value }))}
          />
        </div>
      </div>
      <div className="fl-vault-filterbar">
        <span title="颜色筛选（OKLab）">颜色</span>
        <ColorFilterBar
          colorHex={colorHex}
          tolerance={colorTol}
          onChange={(hex, tol) => {
            setColorHex(hex);
            setColorTol(tol);
            vault.setQuery((q) => ({
              ...q,
              colorHex: hex || null,
              colorTolerance: hex ? tol : null,
            }));
          }}
        />

        <select
          aria-label="格式筛选"
          value={vault.query.ext ?? ''}
          onChange={(e) => vault.setQuery((q) => ({ ...q, ext: e.target.value || null }))}
        >
          <option value="">全部格式</option>
          {(facets?.exts ?? []).map((f) => (
            <option key={f.key} value={f.key}>
              {f.key.toUpperCase()} ({f.count})
            </option>
          ))}
        </select>

        <select
          aria-label="评分筛选"
          value={vault.query.minRating ?? 0}
          onChange={(e) => {
            const val = Number(e.target.value);
            vault.setQuery((q) => ({ ...q, minRating: val > 0 ? val : null }));
          }}
        >
          <option value={0}>全部评分</option>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n} 星+
            </option>
          ))}
        </select>

        <select
          aria-label="排序方式"
          value={`${vault.query.sortBy ?? 'updatedAt'}:${vault.query.sortDir ?? 'desc'}`}
          onChange={(e) => {
            const [sortBy, sortDir] = e.target.value.split(':') as [
              NonNullable<typeof vault.query.sortBy>,
              'asc' | 'desc',
            ];
            vault.setQuery((q) => ({ ...q, sortBy, sortDir }));
          }}
        >
          <option value="updatedAt:desc">最近更新</option>
          <option value="createdAt:desc">最新入库</option>
          <option value="title:asc">名称 A-Z</option>
          <option value="sizeBytes:desc">文件大小</option>
          <option value="rating:desc">评分高低</option>
        </select>

        {hasFilters && (
          <button type="button" className="fl-bw-btn" onClick={clearFilters}>
            <XIcon size={13} />
            清除
          </button>
        )}
      </div>

      {/* Main virtualized viewport */}
      <div className="fl-vault-viewport">
        {!ready && desktop ? (
          <div className="fl-vault-empty">
            <FolderOpenIcon size={40} />
            <strong>选择或新建资产库</strong>
            <p>一库一目录，同时支持「索引式」订阅目录与「托管拷贝式」素材库。可自动导入旧版档案。</p>
            <button
              type="button"
              className="fl-bw-btn fl-bw-btn-accent"
              onClick={() => void handleOpenOrCreateVault()}
            >
              <FolderOpenIcon size={15} />
              打开 / 新建资产库
            </button>
          </div>
        ) : vault.error || loadError ? (
          <div className="fl-vault-empty">
            <TriangleAlertIcon size={32} />
            <strong>加载失败</strong>
            <p>{vault.error || loadError}</p>
          </div>
        ) : effectiveLayout.length === 0 ? (
          <div className="fl-vault-empty">
            <FolderInputIcon size={36} />
            <strong>{hasFilters ? '没有符合筛选条件的资产' : '资产库为空'}</strong>
            <p>
              {hasFilters
                ? '试试调整搜索词、评分、标签或颜色容差。'
                : '点击上方「添加索引目录」原地索引任意文件夹，或拖入文件选择复制或链接入库。'}
            </p>
          </div>
        ) : viewMode === 'masonry' || viewMode === 'justified' ? (
          <VirtualMasonryGrid
            items={effectiveLayout}
            mode={viewMode}
            cardWidth={cardSize}
            targetRowHeight={cardSize}
            gap={8}
            extraHeight={46}
            getKey={(item) => item.id}
            getAspectRatio={(item) => item.aspectRatio || 4 / 3}
            onVisibleRangeChange={handleVisibleRange}
            renderItem={(item, index, rect) => (
              <AssetCard
                ctx={ctx}
                vaultId={vault.activeVaultId}
                layoutItem={item}
                entry={resolveEntry(item.id)}
                selected={selectedIds.has(item.id)}
                mediaHeight={rect.mediaHeight}
                retryEpoch={retryEpoch}
                thumbWidth={cardSize >= 260 ? 512 : 320}
                onSelect={(e) => handleCardSelect(index, item, e)}
                onDoubleClick={() => handleCardOpen(item)}
                onContextMenu={(e) => handleCardContextMenu(index, item, e)}
              />
            )}
          />
        ) : (
          <VirtualScrollGrid
            items={effectiveLayout}
            columns={viewMode === 'list' ? 1 : 4}
            rowHeight={viewMode === 'list' ? 48 : Math.round(cardSize * 0.82) + 46}
            minItemWidth={viewMode === 'list' ? undefined : cardSize}
            gap={viewMode === 'list' ? 4 : 10}
            getKey={(item) => item.id}
            onVisibleItemsChange={(visible) => {
              if (desktop) vault.ensureWindow(visible.map((it) => it.id));
            }}
            renderItem={(item, index) => {
              const entry = resolveEntry(item.id);
              if (viewMode === 'list') {
                return (
                  <button
                    type="button"
                    className={`fl-vault-list-row${selectedIds.has(item.id) ? ' is-selected' : ''}`}
                    data-entry-id={item.id}
                    onContextMenu={(e) => handleCardContextMenu(index, item, e)}
                    onClick={(e) => handleCardSelect(index, item, e)}
                    onDoubleClick={() => handleCardOpen(item)}
                  >
                    <span className="fl-vault-list-name">{entry?.title ?? item.id}</span>
                    <span className="fl-vault-list-ext">{item.ext.toUpperCase() || '-'}</span>
                    <span className="fl-vault-list-mode">
                      {item.storageMode === 'indexed' ? '索引' : '托管'}
                    </span>
                    <span className="fl-vault-list-rating">
                      {entry?.rating ? (
                        <>
                          <StarIcon size={12} /> {entry.rating}
                        </>
                      ) : (
                        '-'
                      )}
                    </span>
                    <span className="fl-vault-list-size">
                      {formatFileSize(entry?.fileMeta?.sizeBytes ?? 0)}
                    </span>
                  </button>
                );
              }
              return (
                <AssetCard
                  ctx={ctx}
                  vaultId={vault.activeVaultId}
                  layoutItem={item}
                  entry={entry}
                  selected={selectedIds.has(item.id)}
                  mediaHeight={Math.round(cardSize * 0.82)}
                  retryEpoch={retryEpoch}
                  thumbWidth={cardSize >= 260 ? 512 : 320}
                  onSelect={(e) => handleCardSelect(index, item, e)}
                  onDoubleClick={() => handleCardOpen(item)}
                  onContextMenu={(e) => handleCardContextMenu(index, item, e)}
                />
              );
            }}
          />
        )}
      </div>

      {active && assetMenu && assetMenu.vaultId === vault.activeVaultId && assetMenu.ids === selectedIds && (
        <AssetContextMenu
          anchor={assetMenu}
          desktop={desktop}
          layout={effectiveLayout}
          entries={selectedEntries}
          onClose={closeAssetMenu}
          onInspect={() => { setRight(true); setEditor(null); }}
          onPreview={(id) => setLightboxId(id)}
          onRemove={() => { setRight(true); setEditor('remove'); }}
        />
      )}

      {lightboxEntry && (
        <AssetLightbox
          ctx={ctx}
          vaultId={vault.activeVaultId}
          entry={lightboxEntry}
          canPrev={lightboxIndex > 0}
          canNext={lightboxIndex >= 0 && lightboxIndex < effectiveLayout.length - 1}
          onPrev={() => {
            const prev = effectiveLayout[lightboxIndex - 1];
            if (prev) handleCardOpen(prev);
          }}
          onNext={() => {
            const next = effectiveLayout[lightboxIndex + 1];
            if (next) handleCardOpen(next);
          }}
          onClose={() => setLightboxId(null)}
          onOpenExternal={(p) =>
            void ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: p })
          }
          onQuickLook={(e) => ops.handleQuickLook(archiveItem(e))}
        />
      )}

      {smartModal.open && (
        <SmartFolderModal
          initial={smartModal.initial}
          onSave={async (name, filter, id) => {
            await vault.manageSmartFolders({ action: 'upsert', name, filter, id });
          }}
          onClose={() => setSmartModal({ open: false })}
        />
      )}
    </div>
  );

  return (
    <div className="fl-bw-shell fl-archive" data-drop-archive="" aria-busy={busy}>
      <WorkspaceFrame
        layout="browser"
        dialogs={desktop && active && (
          <>
            <ArchiveDrop ctx={ctx} vault={vault} busy={busy}
              onEagleDrop={(mode, path, folderId) => { void eagle.begin(mode, { path, folderId }); }}
              copyToFolder={(paths, dir) => ops.handleTransferPaths(paths, dir, 'copy')} />
            {eagle.target && <EagleImportConfirm target={eagle.target} saving={eagle.pending === 'writing'}
              error={eagle.error} cancel={eagle.cancel} confirm={() => void eagle.confirm()} />}
          </>
        )}
        toolbar={toolbar}
        toolbarEnd={
          <RailToggle
            className="fl-bw-btn"
            side="right"
            label="资产详情"
            open={right}
            onToggle={() => setRight(!right)}
          />
        }
        left={left && { label: '资产库导航', content: sidebar }}
        center={center}
        right={right && { label: '资产详情', content: detail }}
        status={
          <>
            <span>
              {vault.scanProgress
                ? `扫描中：已处理 ${vault.scanProgress.processed} 项…`
                : `资产库 · ${facets?.vaultName ?? '未命名'} · ${effectiveLayout.length} 项`}
            </span>
            <span>
              {desktop ? `查询 ${vault.elapsedMs}ms · ` : ''}已选 {selectedIds.size} 项
            </span>
            <span className="fl-archive-status" title={facets?.vaultDir}>
              {facets?.vaultDir ?? store.storageDir ?? ''}
            </span>
            <span>{formatFileSize(facets?.totalBytes ?? 0)}</span>
          </>
        }
      />
    </div>
  );
}
