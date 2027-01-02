import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { RailToggle } from '@core/shell/WorkspaceControls';
import { WorkspaceOutlet, useActiveWorkspaceId } from '@core/shell/WorkspaceScope';
import { useFileOperations } from '@core/file-tools/useFileOperations';
import { bindMarqueeSelection } from '@shared/marqueeSelection';
import { VaultNavSection, useVaultNavSections } from './VaultNavSection';
import { ArchiveDrop } from './ArchiveDrop';
import { EagleImportConfirm, EagleImportMenu, useEagleImport } from './EagleImport';
import { IndexedSourceRemoval, type IndexedSourceRemovalTarget } from './IndexedSourceRemoval';
import { eaglePathMode } from '../logic/eagleVault';
import { VirtualMasonryGrid } from '@shared/VirtualMasonryGrid';
import { VirtualScrollGrid } from '@shared/VirtualScrollGrid';
import { formatFileSize, type FileBrowserItem } from '@core/file-browser';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FilterIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GridIcon,
  HardDriveIcon,
  InboxIcon,
  LayersIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  LinkIcon,
  ListChecksIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  RotateCwIcon,
  ScanSearchIcon,
  SearchIcon,
  SparklesIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
  TriangleAlertIcon,
  XIcon,
} from '@shared/icons';
import { IPC_COMMANDS, type AssetLayoutItem } from '@shared/protocol';
import type { PublicArchiveEntry, SmartFolder, VirtualFolder } from '@shared/domain';
import { useAssetVault } from '../logic/vaultClient';
import { isRemoteAiEndpoint, useAssetAi } from '../logic/aiClient';
import { buildQuickSwitcherItems } from '../logic/assetHelpers';
import { buildTagColorMap, filterAndSortTags } from '../logic/tagHelpers';
import { AssetContextMenu, assetFileSelection, type AssetMenuAnchor } from './AssetContextMenu';
import { AssetCard } from './AssetCard';
import { AssetLightbox } from './AssetLightbox';
import { VaultFilterBar } from './VaultFilterBar';
import { SmartFolderModal } from './SmartFolderModal';
import { QuickTagPopover } from './QuickTagPopover';
import { QuickFolderPopover } from './QuickFolderPopover';
import { QuickSwitcherModal } from './QuickSwitcherModal';
import { TagManagerModal } from './TagManagerModal';
import { DuplicateFinderModal } from './DuplicateFinderModal';
import { BatchRenameModal } from './BatchRenameModal';
import { AssetCompareModal } from './AssetCompareModal';
import { AssetAiModal } from './AssetAiModal';
import { EntryForm, LabelForm, type ArchiveDraft } from './ArchiveForms';
import { ArchiveInspector } from './ArchiveInspector';
import { archiveItem } from '../logic/archiveBrowser';
import { AssetAiDetailActionsContext } from '../logic/assetAiDetailActions';
import { AssetSearchTypes, AssetSearchChips } from './AssetSearchFilters';
import { clearAssetSimilarity, clearSearchRefinements, prepareTextSearch } from '../logic/assetSearch';
import { ReferenceImageSearch } from './ReferenceImageSearch';
import './ArchiveWorkspace.css';

type ViewMode = 'masonry' | 'justified' | 'grid' | 'list';

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

const TAG_BATCH = 24;
type SidebarTag = { key: string; count: number };

function SidebarTags({ items, renderTag }: {
  items: SidebarTag[];
  renderTag: (tag: SidebarTag) => React.ReactNode;
}) {
  const [limit, setLimit] = useState(TAG_BATCH);
  if (!items.length) return null;
  return (
    <div className="fl-pa-tags">
      {items.slice(0, limit).map(renderTag)}
      {items.length > limit && (
        <button type="button" className="fl-bw-btn" onClick={() => setLimit(limit + TAG_BATCH)}>
          显示更多（剩余 {items.length - limit}）
        </button>
      )}
      {limit > TAG_BATCH && (
        <button type="button" className="fl-bw-btn" onClick={() => setLimit(TAG_BATCH)}>收起标签</button>
      )}
    </div>
  );
}

export function ArchiveWorkspace({ ctx }: WorkspaceComponentProps) {
  const service = ctx.publicArchive!;
  const store = useSyncExternalStore(service.subscribe, service.getStore);
  const loadError = useSyncExternalStore(service.subscribe, service.getLoadError);
  const vault = useAssetVault(ctx);
  const ai = useAssetAi(ctx, vault.activeVaultId);
  const ops = useFileOperations();
  const active = useActiveWorkspaceId() === 'archive';
  const desktop = vault.isDesktop;
  const navSections = useVaultNavSections(desktop);
  const eagle = useEagleImport(ctx, vault, active);

  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>('justified');
  const [cardSize, setCardSize] = useState(280);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const [workspaceBusy, setBusy] = useState(false);
  const [sourceRemoval, setSourceRemoval] = useState<IndexedSourceRemovalTarget | null>(null);
  const sourceRemovalTrigger = useRef<HTMLElement | null>(null);
  const busy = workspaceBusy || eagle.pending !== null || eagle.target !== null || sourceRemoval !== null;
  const currentScope = useRef<string | null>(null);
  currentScope.current = active ? vault.activeVaultId : null;
  useEffect(() => {
    // Never carry a confirmation across workspace switches or between vaults.
    setSourceRemoval(prev => prev?.vaultId === (active ? vault.activeVaultId : null) ? prev : null);
  }, [active, vault.activeVaultId]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const [assetMenu, setAssetMenu] = useState<AssetMenuAnchor | null>(null);
  const closeAssetMenu = useCallback(() => setAssetMenu(null), []);
  useEffect(() => {
    setAssetMenu(null);
  }, [active, vault.activeVaultId, vault.query, viewMode]);

  const [editor, setEditor] = useState<ArchiveDraft | 'labels' | 'remove' | 'delete-disk' | null>(
    null,
  );
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [smartModal, setSmartModal] = useState<{ open: boolean; initial?: SmartFolder | null }>({
    open: false,
  });
  const [showQuickTag, setShowQuickTag] = useState(false);
  const [showQuickFolder, setShowQuickFolder] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [showTagManager, setShowTagManager] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [showBatchRename, setShowBatchRename] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [aiReviewEntry, setAiReviewEntry] = useState<{ id: string; title: string }>();
  const [showFilters, setShowFilters] = useState(false);
  const [showAiModal, setShowAiModal] = useState(false);

  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [collapsedTagGroups, setCollapsedTagGroups] = useState<Set<string>>(new Set());
  const [editingFolder, setEditingFolder] = useState<{
    id: string;
    name: string;
    color: string;
    autoTags: string;
  } | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const [colorHex, setColorHex] = useState('');
  const [colorTol, setColorTol] = useState(0.22);
  const [remoteDraft, setRemoteDraft] = useState<string | null>(null);
  useEffect(() => { setRemoteDraft(null); setShowFilters(false); setAiReviewEntry(undefined); setShowAiModal(false); }, [vault.activeVaultId]);
  const remoteService = isRemoteAiEndpoint(ai.config.endpoint) ||
    (ai.config.imageTextSearch && isRemoteAiEndpoint(ai.config.imageEndpoint));
  // Until config and status arrive together, conservative input must not leave the machine.
  const remoteTextSearch = desktop && (remoteService || !ai.status || remoteDraft !== null) &&
    (vault.query.searchMode ?? 'hybrid') !== 'keyword';
  const submitRemoteText = () => {
    if (remoteDraft === null) return;
    const query = remoteDraft;
    setRemoteDraft(null);
    vault.setQuery((q) => ({ ...prepareTextSearch(q), query, searchMode: q.searchMode ?? 'hybrid' }));
  };
  useEffect(() => {
    setColorHex(vault.query.colorHex ?? '');
    if (vault.query.colorTolerance != null) setColorTol(vault.query.colorTolerance);
  }, [vault.query.colorHex, vault.query.colorTolerance]);
  const [tagMode, setTagMode] = useState<'and' | 'or'>('and');
  const [sidebarTagSearch, setSidebarTagSearch] = useState('');
  const [sidebarTagSort, setSidebarTagSort] = useState<'count' | 'name'>('count');
  const lastClickedIndexRef = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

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
        if (q.excludeTags?.length && q.excludeTags.some((t) => e.tags.includes(t))) return false;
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

  // Marquee selection across blank viewport area
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !active) return;
    return bindMarqueeSelection(el, {
      resolveViewport: (e) => {
        const target = e.target as HTMLElement | null;
        if (!target || target.closest('[data-entry-id], button, input, select, a, dialog')) {
          return null;
        }
        return (target.closest('.fl-vault-viewport, .fl-vmg-scroll, .fl-vsg-scroll') as HTMLElement | null) ?? el;
      },
      itemSelector: '[data-entry-id]',
      itemKey: (node) => node.dataset.entryId,
      getSelection: () => selectedIdsRef.current,
      onSelectionChange: (keys, _vp, phase) => {
        if (phase === 'cancel') return;
        setSelectedIds(new Set(keys));
        if (desktop && keys.length <= 200) vault.ensureWindow(keys);
      },
      scope: () => `${vault.activeVaultId ?? ''}:${viewMode}`,
    });
  }, [active, desktop, vault, viewMode]);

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
      vault.query.excludeTags?.length ||
      vault.query.ext ||
      vault.query.mediaCategory ||
      vault.query.aspectFilter ||
      vault.query.status ||
      vault.query.storageMode ||
      vault.query.minRating ||
      vault.query.minWidthPx ||
      vault.query.minSizeBytes ||
      vault.query.dateFrom ||
      vault.query.dateTo ||
      vault.query.sourceDomain ||
      vault.query.hasNote ||
      vault.query.unclassified ||
      vault.query.untagged ||
      vault.query.trashed ||
      vault.query.similarToEntryId ||
      vault.query.semanticSimilarToEntryId ||
      vault.query.imageSimilarToEntryId ||
      vault.query.styleSimilarToEntryId ||
      vault.query.referenceImageBase64 ||
      vault.query.aiStatus || vault.query.maxSizeBytes || vault.query.maxWidthPx || vault.query.minHeightPx || vault.query.maxHeightPx ||
      vault.query.aiAttribute ||
      vault.query.confirmedOnly ||
      vault.query.colorHex,
  );

  const clearFilters = () => {
    setRemoteDraft(null);
    setColorHex('');
    vault.setQuery({});
    setSelectedIds(new Set());
  };

  const confirmRemoveSource = async (target: IndexedSourceRemovalTarget) => {
    if (currentScope.current !== target.vaultId) throw new Error('资产库已切换，请重新确认索引目录');
    const count = await vault.removeSource(target.vaultId, target.source.id);
    if (currentScope.current !== target.vaultId) return;
    setSourceRemoval(null);
    // Removed cards cannot remain selected even when filters other than this source are active.
    setSelectedIds(new Set());
    lastClickedIndexRef.current = null;
    setEditor(null);
    setLightboxId(null);
    ctx.ui.pushToast(`已移除索引目录「${target.source.name}」，清除 ${count} 条索引记录，原文件未删除。`, 'success');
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
        if (!vault.activeVaultId) {
          ctx.ui.pushToast('请点击 Eagle → 索引 Eagle 资源库', 'warning');
          return;
        }
        await eagle.begin('index', { path });
        return;
      }
      await vault.addIndexSource(path);
      navSections.choose('sources');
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

  const importBitmapBlob = async (blob: Blob) => {
    if (!vault.activeVaultId) throw new Error('请先打开资产库');
    const dataBase64 = await blobToBase64(blob);
    const entry = await vault.importClipboardImage({
      dataBase64,
      mimeType: blob.type || 'image/png',
      group: vault.query.category ?? '',
      tags: vault.query.tags ?? [],
      folderIds: vault.query.folderId ? [vault.query.folderId] : [],
    });
    ctx.ui.pushToast(`已从剪贴板导入图片：${entry.title}`, 'success');
  };

  const handlePasteImport = () =>
    run(async () => {
      const result = await ctx.bridge.invoke(IPC_COMMANDS.FS_CLIPBOARD_GET, {});
      const paths = result.paths.length ? result.paths : ops.clipboard?.paths;
      if (paths?.length) {
        await handleImportManaged([...paths]);
        return;
      }
      // Fallback: capture bitmap image from web clipboard API
      if (typeof navigator !== 'undefined' && navigator.clipboard?.read) {
        try {
          const clipItems = await navigator.clipboard.read();
          for (const ci of clipItems) {
            const imgType = ci.types.find((t) => t.startsWith('image/'));
            if (imgType) {
              const blob = await ci.getType(imgType);
              await importBitmapBlob(blob);
              return;
            }
          }
        } catch {
          // Ignore permission errors and fall through to message
        }
      }
      throw new Error('剪贴板中没有文件或图片');
    });

  // Scoped paste event for Ctrl+V bitmap capture inside ArchiveWorkspace
  useEffect(() => {
    if (!active || !desktop) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith('image/')) {
          const blob = it.getAsFile();
          if (blob) {
            e.preventDefault();
            void run(() => importBitmapBlob(blob));
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, desktop, vault.activeVaultId, vault.query.folderId, vault.query.category]);

  const anyModalOpen =
    showQuickTag ||
    showQuickFolder ||
    showQuickSwitcher ||
    showTagManager ||
    showDuplicates ||
    showBatchRename ||
    showCompare ||
    smartModal.open ||
    Boolean(lightboxId) ||
    Boolean(eagle.target);

  // Scoped keyboard handler (attached to workspace container, zero global keydown listener)
  const handleWorkspaceKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!active || anyModalOpen) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      setShowQuickSwitcher(true);
      return;
    }

    const ids = [...selectedIdsRef.current];
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (/^[0-5]$/.test(e.key) && ids.length > 0 && desktop) {
        e.preventDefault();
        const rating = Number(e.key);
        void run(() => vault.batchMutate({ ids, rating }));
        return;
      }
      if (e.key === ' ' && ids.length > 0) {
        e.preventDefault();
        setLightboxId(ids[0]!);
        if (desktop) vault.ensureWindow([ids[0]!]);
        return;
      }
      if (e.key.toLowerCase() === 't' && ids.length > 0 && desktop) {
        e.preventDefault();
        setShowQuickTag(true);
        return;
      }
      if (e.key.toLowerCase() === 'f' && ids.length > 0 && desktop) {
        e.preventDefault();
        setShowQuickFolder(true);
        return;
      }
      if (e.key === 'Delete' && ids.length > 0) {
        e.preventDefault();
        setRight(true);
        setEditor('remove');
        return;
      }
    }

    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && effectiveLayout.length > 0) {
      e.preventDefault();
      const curr = lastClickedIndexRef.current ?? -1;
      const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = Math.max(0, Math.min(effectiveLayout.length - 1, curr < 0 ? 0 : curr + delta));
      const nextItem = effectiveLayout[nextIdx];
      if (nextItem) {
        lastClickedIndexRef.current = nextIdx;
        if (e.shiftKey) {
          setSelectedIds((prev) => new Set([...prev, nextItem.id]));
        } else {
          setSelectedIds(new Set([nextItem.id]));
        }
        if (desktop) vault.ensureWindow([nextItem.id]);
      }
    }
  };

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
    if (ids.size > 1) {
      const visible = effectiveLayout.filter((row) => ids.has(row.id));
      if (visible.length !== ids.size) ids = new Set(visible.map((row) => row.id));
    }
    if (ids !== selectedIds) {
      setSelectedIds(ids);
      lastClickedIndexRef.current = index;
    }
    setEditor(null);
    if (desktop && ids.size <= 200) vault.ensureWindow([...ids]);
    setAssetMenu({
      x: event.clientX,
      y: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      ids,
      vaultId: vault.activeVaultId,
    });
  };

  const handleCardOpen = useCallback(
    (item: AssetLayoutItem) => {
      if (desktop) vault.ensureWindow([item.id]);
      setLightboxId(item.id);
    },
    [desktop, vault],
  );

  const handleFindSimilar = useCallback(
    (entry: PublicArchiveEntry) => {
      setLightboxId(null);
      setRemoteDraft(null);
      setColorHex('');
      vault.setQuery((q) => ({ ...clearAssetSimilarity(q), query: '', similarToEntryId: entry.id, similarMaxDistance: 14 }));
    },
    [vault],
  );

  const readDraggedAssetIds = (e: React.DragEvent): string[] => {
    try {
      const raw = e.dataTransfer.getData('application/x-filelane-asset-ids');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const lightboxIndex = lightboxId ? effectiveLayout.findIndex((it) => it.id === lightboxId) : -1;
  const lightboxEntry = lightboxId ? resolveEntry(lightboxId) : undefined;
  const similarRefEntry = vault.query.similarToEntryId
    ? resolveEntry(vault.query.similarToEntryId)
    : undefined;

  const ready = desktop ? Boolean(vault.activeVaultId) : true;
  const facets = vault.facets;

  // Build quick switcher items
  const quickSwitcherItems = useMemo(
    () =>
      buildQuickSwitcherItems({
        folders: eagle.folders,
        smartFolders: facets?.smartFolders ?? [],
        tags: facets?.tags ?? [],
        tagGroups: facets?.tagGroups ?? [],
        vaults: vault.vaults,
      }),
    [eagle.folders, facets?.smartFolders, facets?.tags, facets?.tagGroups, vault.vaults],
  );

  // Compute visible virtual folders respecting collapsed parents
  const visibleFolders = useMemo(() => {
    const out: Array<{ folder: VirtualFolder & { count: number }; depth: number; breadcrumb: string; hasChildren: boolean }> = [];
    const parentIds = new Set(eagle.folders.map((f) => f.folder.parentId).filter(Boolean) as string[]);
    const hiddenAncestors = new Set<string>();
    const folderById = new Map(eagle.folders.map((r) => [r.folder.id, r.folder]));
    for (const row of eagle.folders) {
      let p = row.folder.parentId;
      let hidden = false;
      while (p) {
        if (collapsedFolders.has(p) || hiddenAncestors.has(p)) {
          hidden = true;
          break;
        }
        p = folderById.get(p)?.parentId ?? null;
      }
      if (hidden) {
        hiddenAncestors.add(row.folder.id);
        continue;
      }
      out.push({
        ...row,
        folder: row.folder as VirtualFolder & { count: number },
        hasChildren: parentIds.has(row.folder.id),
      });
    }
    return out;
  }, [eagle.folders, collapsedFolders]);

  // Partition tags into tagGroups and ungrouped
  const tagColorMap = useMemo(() => buildTagColorMap(facets?.tagGroups ?? []), [facets?.tagGroups]);
  const { groupedTags, ungroupedTags } = useMemo(() => {
    const allTags = desktop ? (facets?.tags ?? []) : (store.tags ?? []).map((t) => ({ key: t, count: 0 }));
    const countMap = new Map(allTags.map((t) => [t.key, t.count]));
    const assigned = new Set<string>();
    const groups = (facets?.tagGroups ?? []).map((g) => {
      const rawItems = g.tags.map((t) => {
        assigned.add(t);
        return { key: t, count: countMap.get(t) ?? 0 };
      });
      return {
        group: g,
        items: filterAndSortTags(rawItems, { search: sidebarTagSearch, sortBy: sidebarTagSort }),
      };
    });
    const ungroupedRaw = allTags.filter((t) => !assigned.has(t.key));
    return {
      groupedTags: groups.filter((g) => !sidebarTagSearch.trim() || g.items.length > 0),
      ungroupedTags: filterAndSortTags(ungroupedRaw, { search: sidebarTagSearch, sortBy: sidebarTagSort }),
    };
  }, [desktop, facets?.tags, facets?.tagGroups, store.tags, sidebarTagSearch, sidebarTagSort]);

  const toggleTagChip = (tagKey: string, altKey: boolean) => {
    if (altKey) {
      vault.setQuery((q) => {
        const prev = q.excludeTags ?? [];
        const next = prev.includes(tagKey) ? prev.filter((t) => t !== tagKey) : [...prev, tagKey];
        return { ...q, excludeTags: next };
      });
      return;
    }
    vault.setQuery((q) => {
      const prev = q.tags ?? [];
      const next = prev.includes(tagKey) ? prev.filter((t) => t !== tagKey) : [...prev, tagKey];
      return { ...q, tags: next, tagMode };
    });
  };

  const renderTagButton = (tag: SidebarTag) => {
    const activeTag = Boolean(vault.query.tags?.includes(tag.key));
    const excluded = Boolean(vault.query.excludeTags?.includes(tag.key));
    const dotColor = tagColorMap.get(tag.key);
    const dropKey = `tag:${tag.key}`;
    return (
      <button
        type="button"
        key={tag.key}
        className={`fl-bw-btn${excluded ? ' is-excluded' : ''}${dropTargetKey === dropKey ? ' is-drop-target' : ''}`}
        aria-pressed={activeTag}
        title={`${tag.key} · 点击筛选，Alt+点击排除，拖入资产快速打标`}
        onClick={(e) => toggleTagChip(tag.key, e.altKey)}
        onDragOver={(e) => {
          if (desktop && e.dataTransfer.types.includes('application/x-filelane-asset-ids')) {
            e.preventDefault();
            setDropTargetKey(dropKey);
          }
        }}
        onDragLeave={() => {
          if (dropTargetKey === dropKey) setDropTargetKey(null);
        }}
        onDrop={(e) => {
          setDropTargetKey(null);
          const ids = readDraggedAssetIds(e);
          if (ids.length && desktop) {
            e.preventDefault();
            void run(() => vault.batchMutate({ ids, addTags: [tag.key] }));
            ctx.ui.pushToast(`已为 ${ids.length} 项添加标签「${tag.key}」`, 'success');
          }
        }}
      >
        {dotColor && <span className="fl-vault-dot" style={{ backgroundColor: dotColor }} />}
        <span className="fl-vault-tag-label">{tag.key}</span>
        {tag.count > 0 ? ` ${tag.count}` : ''}
      </button>
    );
  };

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

      {desktop && (
        <EagleImportMenu disabled={busy || !vault.activeVaultId} begin={(mode) => void eagle.begin(mode)} />
      )}
      <button type="button" className="fl-bw-btn" disabled={!desktop || busy} onClick={handlePasteImport}>
        <LayersIcon size={14} />
        粘贴导入
      </button>

      <button
        type="button"
        className="fl-bw-btn"
        disabled={busy || !ready}
        onClick={() => {
          if (desktop) {
            setShowTagManager(true);
          } else {
            setRight(true);
            setEditor('labels');
          }
        }}
      >
        <TagIcon size={14} />
        标签管理
      </button>

      {desktop && (
        <button
          type="button"
          className="fl-bw-btn"
          disabled={busy || !ready}
          onClick={() => setShowDuplicates(true)}
          title="扫描重复素材并合并元数据"
        >
          <CopyIcon size={14} />
          查重
        </button>
      )}

      {desktop && (
        <button
          type="button"
          className={`fl-bw-btn${ai.status?.running ? ' fl-bw-btn-accent' : ''}`}
          disabled={!ready}
          onClick={() => { setAiReviewEntry(undefined); setShowAiModal(true); }}
          aria-label="AI 助手"
          title="打开 AI 助手，配置模型、建立索引或审核整理建议"
        >
          <SparklesIcon size={14} />
          AI 助手
          {ai.status?.running ? (
            <span className="fl-vault-ai-badge" aria-hidden="true">
              {ai.status.paused ? '已暂停' : '索引中'}
            </span>
          ) : (ai.status?.counts?.pendingSuggestions ?? 0) > 0 ? (
            <span className="fl-vault-ai-badge" aria-hidden="true">
              {ai.status?.counts?.pendingSuggestions}
            </span>
          ) : null}
        </button>
      )}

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
        onClick={() =>
          void run(async () => {
            if (!desktop) return service.reload();
            if (vault.activeVaultId) await vault.rescanSource();
            await vault.refreshAll();
            setRetryEpoch((n) => n + 1);
          })
        }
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
          <VaultNavSection id="status" nav={navSections} label="资产状态"
            filtered={!!(vault.query.unclassified || vault.query.untagged || vault.query.status || vault.query.trashed)}>
          <button
            type="button"
            className="fl-archive-link"
            aria-pressed={Boolean(vault.query.unclassified)}
            onClick={() =>
              vault.setQuery((q) => ({
                ...q,
                trashed: null,
                unclassified: q.unclassified ? null : true,
              }))
            }
          >
            <InboxIcon size={14} />
            <span>未分类</span>
            <small>{facets?.unclassifiedCount ?? 0}</small>
          </button>

          <button
            type="button"
            className="fl-archive-link"
            aria-pressed={Boolean(vault.query.untagged)}
            onClick={() =>
              vault.setQuery((q) => ({
                ...q,
                trashed: null,
                untagged: q.untagged ? null : true,
              }))
            }
          >
            <TagIcon size={14} />
            <span>未打标签</span>
            <small>{facets?.untaggedCount ?? 0}</small>
          </button>

          <button
            type="button"
            className="fl-archive-link"
            aria-pressed={vault.query.status === 'offline'}
            onClick={() =>
              vault.setQuery((q) => ({
                ...q,
                trashed: null,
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
                trashed: null,
                status: q.status === 'missing' ? null : 'missing',
              }))
            }
          >
            <TriangleAlertIcon size={14} />
            <span>缺失待重连</span>
            <small>{facets?.statuses.find((s) => s.key === 'missing')?.count ?? 0}</small>
          </button>

          <button
            type="button"
            className="fl-archive-link"
            aria-pressed={Boolean(vault.query.trashed)}
            onClick={() =>
              vault.setQuery((q) => (q.trashed ? {} : { trashed: true }))
            }
          >
            <TrashIcon size={14} />
            <span>回收站</span>
            <small>{facets?.trashedCount ?? 0}</small>
          </button>

          </VaultNavSection>
          <VaultNavSection id="sources" nav={navSections} label="来源 / 索引目录"
            count={facets?.sources.length ?? 0} filtered={!!vault.query.sourceId}>
          {facets?.sources.map((src) => (
            <div key={src.id} className="fl-vault-sidebar-row" data-drop-archive="" data-drop-source={src.id}>
              <button
                type="button"
                className="fl-archive-link"
                title={src.kind === 'eagle_library' ? `Eagle 原地索引 · ${src.rootPath ?? src.name}` : src.rootPath ?? src.name}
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
                <button
                  type="button"
                  className="fl-vault-mini-btn"
                  disabled={busy}
                  title={`重新定位 Eagle 资源库：${src.rootPath ?? src.name}`}
                  aria-label={`重新定位 ${src.name}`}
                  onClick={() => void eagle.begin('relink', { source: src, folderId: null })}
                >
                  <FolderOpenIcon size={13} />
                </button>
              )}
              {src.mode === 'indexed' && src.rootPath && (
                <button
                  type="button"
                  className="fl-vault-mini-btn"
                  aria-label={`重新扫描 ${src.name}`}
                  title="重新扫描"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await vault.rescanSource(src.id);
                      setRetryEpoch((n) => n + 1);
                    })
                  }
                >
                  <RotateCwIcon size={12} />
                </button>
              )}
              {src.mode === 'indexed' && vault.activeVaultId && (
                <button type="button" className="fl-vault-mini-btn fl-index-remove-btn"
                  aria-label={`移除索引目录 ${src.name}`} title={`移除索引目录：${src.rootPath ?? src.name}（不删除原文件）`}
                  disabled={busy} onClick={e => {
                    sourceRemovalTrigger.current = e.currentTarget;
                    if (vault.activeVaultId) setSourceRemoval({vaultId: vault.activeVaultId, source: src});
                  }}>
                  <MinusIcon size={13}/><span>移除</span>
                </button>
              )}
            </div>
          ))}

          </VaultNavSection>
          <VaultNavSection id="folders" nav={navSections} label="虚拟文件夹"
            count={facets?.virtualFolders.length ?? 0} filtered={!!vault.query.folderId} actions={
            <div style={{ display: 'flex', gap: 2 }}>
              {vault.query.folderId && (
                <button
                  type="button"
                  className="fl-vault-mini-btn"
                  aria-pressed={vault.query.includeSubfolders !== false}
                  title="切换是否包含子文件夹内容"
                  onClick={() =>
                    vault.setQuery((q) => ({
                      ...q,
                      includeSubfolders: q.includeSubfolders === false ? true : false,
                    }))
                  }
                >
                  {vault.query.includeSubfolders === false ? '仅本级' : '含子项'}
                </button>
              )}
              <button
                type="button"
                className="fl-vault-mini-btn"
                aria-label="新建虚拟文件夹"
                onClick={() => setShowNewFolder((v) => !v)}
              >
                <FolderPlusIcon size={13} />
              </button>
            </div>
          }>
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
          {visibleFolders.map(({ folder: vf, depth, breadcrumb, hasChildren }) => {
            const dropKey = `folder:${vf.id}`;
            const collapsed = collapsedFolders.has(vf.id);
            return (
              <div key={vf.id}>
                <div
                  className={`fl-vault-sidebar-row${dropTargetKey === dropKey ? ' is-drop-target' : ''}`}
                  data-drop-archive=""
                  data-drop-folder={vf.id}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('application/x-filelane-asset-ids')) {
                      e.preventDefault();
                      setDropTargetKey(dropKey);
                    }
                  }}
                  onDragLeave={() => {
                    if (dropTargetKey === dropKey) setDropTargetKey(null);
                  }}
                  onDrop={(e) => {
                    setDropTargetKey(null);
                    const ids = readDraggedAssetIds(e);
                    if (ids.length) {
                      e.preventDefault();
                      void run(() => vault.batchMutate({ ids, addFolderIds: [vf.id] }));
                      ctx.ui.pushToast(`已将 ${ids.length} 项加入「${vf.name}」`, 'success');
                    }
                  }}
                >
                  {hasChildren && (
                    <button
                      type="button"
                      className="fl-vault-mini-btn"
                      aria-label={collapsed ? `展开 ${vf.name}` : `折叠 ${vf.name}`}
                      onClick={() =>
                        setCollapsedFolders((prev) => {
                          const next = new Set(prev);
                          if (next.has(vf.id)) next.delete(vf.id);
                          else next.add(vf.id);
                          return next;
                        })
                      }
                    >
                      {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`fl-archive-link${depth ? ' is-child' : ''}`}
                    title={vf.autoTags?.length ? `${breadcrumb} · 自动标签: ${vf.autoTags.join(', ')}` : breadcrumb}
                    style={depth ? { paddingInlineStart: 8 + Math.min(8, depth) * 12 } : undefined}
                    aria-pressed={vault.query.folderId === vf.id}
                    onClick={() =>
                      vault.setQuery((q) => ({
                        ...q,
                        folderId: q.folderId === vf.id ? null : vf.id,
                      }))
                    }
                  >
                    {vf.color ? (
                      <span className="fl-vault-dot" style={{ backgroundColor: vf.color }} />
                    ) : (
                      <FolderIcon size={14} />
                    )}
                    <span>{vf.name}</span>
                    <small>{vf.count}</small>
                  </button>
                  <button
                    type="button"
                    className="fl-vault-mini-btn"
                    aria-label={`设置文件夹 ${vf.name}`}
                    onClick={() =>
                      setEditingFolder(
                        editingFolder?.id === vf.id
                          ? null
                          : {
                              id: vf.id,
                              name: vf.name,
                              color: vf.color ?? '',
                              autoTags: (vf.autoTags ?? []).join(', '),
                            },
                      )
                    }
                  >
                    <PencilIcon size={11} />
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
                {editingFolder?.id === vf.id && (
                  <div className="fl-vault-folder-edit">
                    <input
                      aria-label="重命名文件夹"
                      value={editingFolder.name}
                      onChange={(e) => setEditingFolder({ ...editingFolder, name: e.target.value })}
                    />
                    <div className="fl-archive-row">
                      <input
                        type="color"
                        aria-label="文件夹颜色"
                        value={editingFolder.color || '#e99b26'}
                        onChange={(e) => setEditingFolder({ ...editingFolder, color: e.target.value })}
                      />
                      <input
                        aria-label="自动标签（逗号分隔）"
                        placeholder="自动标签，如 参考,UI"
                        value={editingFolder.autoTags}
                        onChange={(e) => setEditingFolder({ ...editingFolder, autoTags: e.target.value })}
                      />
                    </div>
                    <div className="fl-archive-row">
                      <button
                        type="button"
                        className="fl-bw-btn fl-bw-btn-accent"
                        onClick={() =>
                          void run(async () => {
                            await vault.manageFolders({
                              action: 'update',
                              id: vf.id,
                              name: editingFolder.name.trim() || vf.name,
                              color: editingFolder.color,
                              autoTags: editingFolder.autoTags
                                .split(/[,，、]/)
                                .map((t) => t.trim())
                                .filter(Boolean),
                            });
                            setEditingFolder(null);
                          })
                        }
                      >
                        保存
                      </button>
                      <button type="button" className="fl-bw-btn" onClick={() => setEditingFolder(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          </VaultNavSection>
          <VaultNavSection id="smart" nav={navSections} label="智能文件夹"
            count={facets?.smartFolders.length ?? 0} filtered={!!vault.query.smartFolderId} actions={
            <button
              type="button"
              className="fl-vault-mini-btn"
              aria-label="新建智能文件夹"
              onClick={() => setSmartModal({ open: true, initial: null })}
            >
              <PlusIcon size={13} />
            </button>
          }>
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
                {sf.count !== undefined && <small>{sf.count}</small>}
              </button>
              <button
                type="button"
                className="fl-vault-mini-btn"
                aria-label={`编辑智能文件夹 ${sf.name}`}
                onClick={() => setSmartModal({ open: true, initial: sf })}
              >
                <PencilIcon size={11} />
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
          </VaultNavSection>
        </>
      )}

      <VaultNavSection id="categories" nav={navSections} label="分组"
        count={(desktop ? facets?.categories : store.groups)?.length ?? 0} filtered={vault.query.category != null}>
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

      </VaultNavSection>
      <VaultNavSection id="tags" nav={navSections} label="标签"
        count={(desktop ? facets?.tags : store.tags)?.length ?? 0} filtered={!!vault.query.tags?.length} actions={
        <div style={{ display: 'flex', gap: 2 }}>
          <button
            type="button"
            className="fl-vault-mini-btn"
            aria-label="切换标签排序"
            title={sidebarTagSort === 'count' ? '当前按数量排序，点击改为按名称' : '当前按名称排序，点击改为按数量'}
            onClick={() => setSidebarTagSort((s) => (s === 'count' ? 'name' : 'count'))}
          >
            {sidebarTagSort === 'count' ? '量' : '名'}
          </button>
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
          {desktop && (
            <button
              type="button"
              className="fl-vault-mini-btn"
              aria-label="打开标签管理"
              title="管理标签与群组"
              onClick={() => setShowTagManager(true)}
            >
              <PencilIcon size={11} />
            </button>
          )}
        </div>
      } tools={
      <div className="fl-vault-sidebar-tag-tools">
        <input
          type="search"
          aria-label="筛选侧栏标签"
          placeholder="搜索标签…"
          value={sidebarTagSearch}
          onChange={(e) => setSidebarTagSearch(e.target.value)}
        />
      </div>
      }>
      <div
        className="fl-vault-sidebar-tags"
        key={JSON.stringify([vault.activeVaultId, sidebarTagSearch, sidebarTagSort])}
      >
        {groupedTags.map(({ group, items }) => {
          const collapsed = collapsedTagGroups.has(group.id);
          return (
            <div key={group.id}>
              <div className="fl-vault-sidebar-row">
                <button
                  type="button"
                  className="fl-vault-tag-group-header"
                  onClick={() =>
                    setCollapsedTagGroups((prev) => {
                      const next = new Set(prev);
                      if (next.has(group.id)) next.delete(group.id);
                      else next.add(group.id);
                      return next;
                    })
                  }
                >
                  {collapsed ? <ChevronRightIcon size={11} /> : <ChevronDownIcon size={11} />}
                  <span className="fl-vault-dot" style={{ backgroundColor: group.color ?? '#3b82f6' }} />
                  <span>{group.name}</span>
                  <small>{items.length}</small>
                </button>
                {group.tags.length > 0 && (
                  <button
                    type="button"
                    className="fl-vault-mini-btn"
                    aria-label={`按群组 ${group.name} 筛选`}
                    title={`筛选群组「${group.name}」内任一标签`}
                    onClick={() => {
                      setTagMode('or');
                      vault.setQuery((q) => ({ ...q, tags: [...group.tags], tagMode: 'or' }));
                    }}
                  >
                    <FilterIcon size={11} />
                  </button>
                )}
              </div>
              {!collapsed && <SidebarTags items={items} renderTag={renderTagButton} />}
            </div>
          );
        })}
        <SidebarTags items={ungroupedTags} renderTag={renderTagButton} />
        {sidebarTagSearch.trim() && !groupedTags.length && !ungroupedTags.length && (
          <div className="fl-archive-tags-empty">没有匹配的标签</div>
        )}
      </div>

      </VaultNavSection>

      <WorkspaceOutlet region="left" />
    </aside>
  );

  const canDeleteDiskSelection =
    selectedIds.size > 0 &&
    selectedEntries.length === selectedIds.size &&
    selectedEntries.every((entry) => {
      if (entry.storageMode !== 'indexed') return true;
      const source = facets?.sources.find((s) => s.id === entry.sourceId);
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
              推荐先「移入回收站」（可随时还原）。仅移除索引不会删除磁盘原件。
              {canDeleteDiskSelection ? '删除磁盘原文件是下方独立操作。' : '此选区不提供磁盘删除。'}
            </p>
            <div className="fl-archive-row">
              {desktop && !vault.query.trashed && (
                <button
                  type="button"
                  className="fl-bw-btn fl-bw-btn-accent"
                  disabled={!selectedIds.size || busy}
                  onClick={() =>
                    void run(async () => {
                      await vault.batchMutate({ ids: [...selectedIds], trash: true });
                      setSelectedIds(new Set());
                      setEditor(null);
                      ctx.ui.pushToast('已移入回收站', 'info');
                    })
                  }
                >
                  移入回收站
                </button>
              )}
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
          <AssetAiDetailActionsContext.Provider
            value={
              desktop
                ? {
                    findSimilar: findAiSimilar,
                    reviewEntry: (id, title) => {
                      setAiReviewEntry({ id, title });
                      setShowAiModal(true);
                    },
                  }
                : null
            }
          >
            <ArchiveInspector
              key={[...selectedIds].join('|')}
              ctx={ctx}
              selected={selectedBrowserItems}
              ids={[...selectedIds]}
              vaultId={vault.activeVaultId}
              virtualFolders={facets?.virtualFolders ?? []}
              allTags={facets?.tags ?? []}
              tagGroups={facets?.tagGroups ?? []}
              selectedEntries={selectedEntries}
              onBatchMutate={
                desktop
                  ? (patch) => run(() => vault.batchMutate({ ids: [...selectedIds], ...patch }))
                  : undefined
              }
              onFilterColor={(hex) => {
                setColorHex(hex);
                vault.setQuery((q) => ({
                  ...q,
                  colorHex: hex,
                  colorTolerance: colorTol,
                  sortBy: 'color',
                  sortDir: 'asc',
                }));
              }}
              onFilterTag={(tag) => vault.setQuery((q) => ({ ...q, tags: [tag] }))}
              onFindSimilar={desktop ? handleFindSimilar : undefined}
              onBatchRename={desktop ? () => setShowBatchRename(true) : undefined}
              onCompare={() => setShowCompare(true)}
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
          </AssetAiDetailActionsContext.Provider>
        )}
        <WorkspaceOutlet region="right" />
      </div>
    </aside>
  );

  const locationName =
    [
      vault.query.trashed && '回收站',
      vault.query.unclassified && '未分类',
      vault.query.untagged && '未打标签',
      facets?.sources.find((source) => source.id === vault.query.sourceId)?.name,
      facets?.virtualFolders.find((folder) => folder.id === vault.query.folderId)?.name,
      facets?.smartFolders.find((folder) => folder.id === vault.query.smartFolderId)?.name,
      vault.query.category === '' ? '未分组' : vault.query.category,
      vault.query.status === 'offline' && '离线资产',
      vault.query.status === 'missing' && '缺失待重连',
    ]
      .filter(Boolean)
      .join(' · ') || '全部资产';

  function findAiSimilar(id: string, mode: 'image' | import('@shared/protocol').AssetSimilarityFacet | 'semantic') {
    setRemoteDraft(null);
    setColorHex('');
    vault.setQuery((q) => ({
      ...clearAssetSimilarity(q),
      query: '',
      ...(mode === 'image'
        ? { imageSimilarToEntryId: id }
        : mode === 'semantic'
          ? { semanticSimilarToEntryId: id }
          : { styleSimilarToEntryId: id, similarityFacet: mode }),
    }));
  }
  function updateSearchText(query: string) {
    if (remoteTextSearch) {
      setRemoteDraft(query);
      if (
        vault.query.query ||
        vault.query.similarToEntryId ||
        vault.query.semanticSimilarToEntryId ||
        vault.query.imageSimilarToEntryId ||
        vault.query.styleSimilarToEntryId ||
        vault.query.referenceImageBase64
      ) {
        vault.setQuery((q) => ({ ...prepareTextSearch(q), query: '' }));
      }
      return;
    }
    setRemoteDraft(null);
    vault.setQuery((q) => ({
      ...prepareTextSearch(q),
      query,
      searchMode: q.searchMode ?? (desktop ? 'hybrid' : 'keyword'),
    }));
  }
  function updateSearchMode(searchMode: 'keyword' | 'hybrid' | 'semantic') {
    if ((remoteService || !ai.status) && searchMode !== 'keyword') {
      setRemoteDraft(remoteDraft ?? vault.query.query ?? '');
      vault.setQuery((q) => ({ ...prepareTextSearch(q), query: '', searchMode }));
      return;
    }
    const query = remoteDraft ?? vault.query.query;
    setRemoteDraft(null);
    vault.setQuery((q) => ({ ...prepareTextSearch(q), query, searchMode }));
  }
  function resetSearch() {
    setRemoteDraft(null);
    setColorHex('');
    vault.setQuery(clearSearchRefinements);
  }

  const center = (
    <div className="fl-bw-center fl-vault-center">
      <div className="fl-asset-search-controls">
        <div className="fl-vault-heading fl-asset-search-primary">
          <div className="fl-vault-search">
            <SearchIcon size={14} />
            <input
              type="search"
              aria-label="搜索资产"
              placeholder="搜索文件、画面内容、图片文字…"
              value={
                remoteTextSearch
                  ? (remoteDraft ?? vault.query.query ?? '')
                  : (vault.query.query ?? '')
              }
              onKeyDown={(e) => {
                if (
                  remoteTextSearch &&
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  e.nativeEvent.keyCode !== 229
                ) {
                  e.preventDefault();
                  submitRemoteText();
                }
              }}
              onChange={(e) => updateSearchText(e.target.value)}
            />
            {remoteTextSearch && remoteDraft !== null && (
              <button
                type="button"
                className="fl-bw-btn"
                aria-label="发送搜索词到配置的模型"
                title="搜索词将发送到配置的模型"
                onClick={submitRemoteText}
              >
                <SearchIcon size={14} />
              </button>
            )}
          </div>
          {desktop && vault.activeVaultId && (
            <ReferenceImageSearch
              key={vault.activeVaultId}
              toAssetUrl={(path) => ctx.bridge.toAssetUrl(path)}
              hasImageModel={Boolean(ai.config.imageModel?.trim())}
              onOpenAiSettings={() => {
                setAiReviewEntry(undefined);
                setShowAiModal(true);
              }}
              onSearch={(referenceImageBase64) => {
                setRemoteDraft(null);
                setColorHex('');
                vault.setQuery((q) => ({
                  ...clearAssetSimilarity(q),
                  query: '',
                  referenceImageBase64,
                }));
              }}
            />
          )}
          <button
            type="button"
            className="fl-bw-btn"
            aria-label="筛选资产"
            aria-expanded={showFilters}
            aria-controls="fl-asset-filter-panel"
            onClick={() => setShowFilters((v) => !v)}
          >
            <FilterIcon size={14} />
            筛选
          </button>
        </div>
        <div className="fl-asset-browse-row">
          {desktop && (
            <AssetSearchTypes
              value={vault.query.mediaCategory ?? ''}
              onChange={(mediaCategory) =>
                vault.setQuery((q) => ({ ...q, mediaCategory: mediaCategory || null }))
              }
            />
          )}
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
        </div>
      </div>
      {showFilters && (
        <section
          className="fl-asset-filter-panel"
          id="fl-asset-filter-panel"
          aria-label="资产筛选条件"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setShowFilters(false);
              document
                .querySelector<HTMLButtonElement>('[aria-controls="fl-asset-filter-panel"]')
                ?.focus();
            }
          }}
        >
          {desktop && (
            <div className="fl-vault-filterbar fl-asset-ai-filters">
              <label title="仅影响标签和分组筛选，排除未经确认的自动写入项">
                <input type="checkbox" checked={!!vault.query.confirmedOnly}
                  onChange={(e) => vault.setQuery((q) => ({ ...q, confirmedOnly: e.target.checked }))} />
                仅已确认标签和分组
              </label>
              <span>内容检索</span>
              <select
                aria-label="搜索模式"
                className="archive-ai-mode-select"
                value={vault.query.searchMode ?? 'hybrid'}
                onChange={(e) =>
                  updateSearchMode(e.target.value as 'keyword' | 'hybrid' | 'semantic')
                }
              >
                <option value="keyword">关键词</option>
                <option value="hybrid">智能混合</option>
                <option value="semantic">纯语义</option>
              </select>
              <select
                aria-label="AI 索引筛选"
                className="archive-ai-mode-select"
                value={vault.query.aiStatus ?? 'all'}
                onChange={(e) =>
                  vault.setQuery((q) => ({
                    ...q,
                    aiStatus:
                      e.target.value === 'all'
                        ? null
                        : (e.target.value as typeof vault.query.aiStatus),
                  }))
                }
              >
                <option value="all">全部 AI 状态</option>
                <option value="indexed">已识别</option>
                <option value="image_ready">有图片向量</option>
                <option value="text_ready">有文本向量</option>
                <option value="ocr_ready">有详细 OCR</option>
                <option value="review">有待审核建议</option>
                <option value="stale">素材变更待更新</option>
                <option value="l2_ready">深度分析 (L2)</option>
                <option value="l1_only">快速识别 (L1)</option>
                <option value="unindexed">未识别</option>
                <option value="failed">有失败阶段</option>
              </select>
              <label className="fl-vault-field fl-vault-attribute">
                <span>属性</span>
                <input
                  aria-label="AI 属性筛选"
                  placeholder="风格、构图、材质…"
                  value={vault.query.aiAttribute ?? ''}
                  onChange={(e) => {
                    const aiAttribute = e.target.value;
                    vault.setQuery((q) => ({ ...prepareTextSearch(q), aiAttribute }));
                  }}
                />
              </label>
            </div>
          )}
          <VaultFilterBar
            query={vault.query}
            facets={facets}
            colorHex={colorHex}
            colorTol={colorTol}
            hasFilters={hasFilters}
            onColorChange={(hex, tol) => {
              setColorHex(hex);
              setColorTol(tol);
              vault.setQuery((q) => ({
                ...clearAssetSimilarity(q),
                colorHex: hex || null,
                colorTolerance: hex ? tol : null,
                sortBy: hex ? 'color' : q.sortBy === 'color' ? 'updatedAt' : q.sortBy,
              }));
            }}
            onUpdateQuery={(updater) => vault.setQuery(updater)}
            onClear={resetSearch}
          />
        </section>
      )}
      {desktop && (
        <AssetSearchChips
          query={vault.query}
          parsed={vault.parsedFilters}
          onText={updateSearchText}
          onPatch={(patch) =>
            patch.searchMode
              ? updateSearchMode(patch.searchMode)
              : vault.setQuery((q) => ({ ...q, ...patch }))
          }
          onClear={resetSearch}
        />
      )}
      {((vault.query.tags?.length ?? 0) > 0 || (vault.query.excludeTags?.length ?? 0) > 0) && (
        <div className="fl-vault-active-tags" role="region" aria-label="当前标签筛选">
          {(vault.query.tags ?? []).map((t) => {
            const dot = tagColorMap.get(t);
            return (
              <button
                key={`inc-${t}`}
                type="button"
                className="fl-vault-tag-pill is-included"
                onClick={() => toggleTagChip(t, false)}
                title="点击移除筛选"
              >
                {dot && <span className="fl-vault-dot" style={{ backgroundColor: dot }} />}
                <span>{t}</span>
                <XIcon size={10} />
              </button>
            );
          })}
          {(vault.query.excludeTags ?? []).map((t) => (
            <button
              key={`exc-${t}`}
              type="button"
              className="fl-vault-tag-pill is-excluded"
              onClick={() => toggleTagChip(t, true)}
              title="点击取消排除"
            >
              <span>− {t}</span>
              <XIcon size={10} />
            </button>
          ))}
          {(vault.query.tags?.length ?? 0) > 1 && (
            <button
              type="button"
              className="fl-bw-btn"
              onClick={() => {
                const next = tagMode === 'and' ? 'or' : 'and';
                setTagMode(next);
                vault.setQuery((q) => ({ ...q, tagMode: next }));
              }}
            >
              {tagMode === 'and' ? '满足全部 (AND)' : '满足任一 (OR)'}
            </button>
          )}
        </div>
      )}

      {desktop && vault.query.trashed && (
        <div className="fl-vault-banner">
          <span>
            <TrashIcon size={13} /> 当前位于回收站（移除的索引记录可随时还原）
          </span>
          <div className="fl-vault-banner-actions">
            {selectedIds.size > 0 && (
              <button
                type="button"
                className="fl-bw-btn fl-bw-btn-accent"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await vault.batchMutate({ ids: [...selectedIds], restore: true });
                    setSelectedIds(new Set());
                    ctx.ui.pushToast('已还原所选资产', 'success');
                  })
                }
              >
                <RotateCcwIcon size={13} />
                还原所选 ({selectedIds.size})
              </button>
            )}
            <button
              type="button"
              className="fl-bw-btn is-danger"
              disabled={busy || (facets?.trashedCount ?? 0) === 0}
              onClick={() =>
                void run(async () => {
                  const removed = await vault.emptyTrash();
                  setSelectedIds(new Set());
                  ctx.ui.pushToast(`已清空回收站，移除 ${removed} 条记录`, 'info');
                })
              }
            >
              清空回收站
            </button>
          </div>
        </div>
      )}

      {desktop && vault.query.similarToEntryId && (
        <div className="fl-vault-banner">
          <span>
            <ScanSearchIcon size={13} /> 正在查找与「
            {similarRefEntry?.title ?? vault.query.similarToEntryId}」近似重复的资产
          </span>
          <div className="fl-vault-banner-actions">
            <label className="fl-vault-color-tol">
              <span>宽松度</span>
              <input
                type="range"
                min={4}
                max={24}
                step={2}
                value={vault.query.similarMaxDistance ?? 14}
                onChange={(e) =>
                  vault.setQuery((q) => ({ ...q, similarMaxDistance: Number(e.target.value) }))
                }
              />
            </label>
            <button
              type="button"
              className="fl-bw-btn"
              onClick={() => vault.setQuery(clearAssetSimilarity)}
            >
              <XIcon size={13} />
              退出相似搜索
            </button>
          </div>
        </div>
      )}

      {desktop &&
        (vault.query.semanticSimilarToEntryId ||
          vault.query.imageSimilarToEntryId ||
          vault.query.styleSimilarToEntryId ||
          vault.query.referenceImageBase64) && (
          <div className="fl-vault-banner">
            <span>
              <ScanSearchIcon size={13} />{' '}
              {vault.query.referenceImageBase64
                ? '参考图片搜索'
                : vault.query.styleSimilarToEntryId
                  ? ({ style: '风格', subject: '主体', materials: '材质', composition: '构图', palette: '配色' }[vault.query.similarityFacet ?? 'style'] + '相似搜索')
                  : vault.query.imageSimilarToEntryId
                    ? '视觉相似搜索'
                    : '内容相似搜索'}
              {(() => {
                const id =
                  vault.query.styleSimilarToEntryId ??
                  vault.query.imageSimilarToEntryId ??
                  vault.query.semanticSimilarToEntryId;
                return id ? ` · ${resolveEntry(id)?.title ?? id}` : '';
              })()}
            </span>
            <button
              type="button"
              className="fl-bw-btn"
              onClick={() => vault.setQuery(clearAssetSimilarity)}
            >
              <XIcon size={13} /> 退出相似搜索
            </button>
          </div>
        )}
      {desktop && vault.searchNotice && (
        <div className="fl-vault-banner" role="status">
          {vault.searchNotice}
        </div>
      )}

      {desktop && vault.diagnostics && (
        <details className="fl-asset-diagnostics">
          <summary>搜索诊断 · {vault.diagnostics.candidates} 个候选 · {vault.elapsedMs} ms</summary>
          范围 {vault.diagnostics.scope} · 关键词 {vault.diagnostics.lexical} · 主向量 {vault.diagnostics.vector}
          {' '}· 图文补充 {vault.diagnostics.aligned} · {vault.diagnostics.reranked ? '模型重排' : '本地排序'}
          <div>低相关向量已移除 {vault.diagnostics.weak} 次 · 最终条件过滤 {vault.diagnostics.filtered} 项</div>
          <ol>
            {vault.layout.slice(0, 10).map(({ id }) => (
              <li key={id}>{resolveEntry(id)?.title ?? id} · {vault.matchReasons[id]?.join('、') || '相似度'}</li>
            ))}
          </ol>
        </details>
      )}
      {/* Main virtualized viewport */}
      <div className="fl-vault-viewport" ref={viewportRef}>
        {!ready && desktop ? (
          <div className="fl-vault-empty">
            <FolderOpenIcon size={40} />
            <strong>选择或新建资产库</strong>
            <p>
              一库一目录，同时支持「索引式」订阅目录与「托管拷贝式」素材库。可自动导入旧版档案。
            </p>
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
                selectedIds={selectedIds}
                mediaHeight={rect.mediaHeight}
                retryEpoch={retryEpoch}
                matchReasons={vault.matchReasons[item.id]}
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
                    draggable
                    onDragStart={(e) => {
                      const ids = selectedIds.has(item.id) ? [...selectedIds] : [item.id];
                      e.dataTransfer.setData(
                        'application/x-filelane-asset-ids',
                        JSON.stringify(ids),
                      );
                      e.dataTransfer.effectAllowed = 'copyMove';
                    }}
                    onContextMenu={(e) => handleCardContextMenu(index, item, e)}
                    onClick={(e) => handleCardSelect(index, item, e)}
                    onDoubleClick={() => handleCardOpen(item)}
                  >
                    <span
                      className="fl-vault-list-name"
                      title={vault.matchReasons[item.id]?.join('、')}
                    >
                      {entry?.title ?? item.id}
                      {vault.matchReasons[item.id]?.length ? (
                        <small className="fl-vault-match">{vault.matchReasons[item.id][0]}</small>
                      ) : null}
                    </span>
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
                  selectedIds={selectedIds}
                  mediaHeight={Math.round(cardSize * 0.82)}
                  retryEpoch={retryEpoch}
                  matchReasons={vault.matchReasons[item.id]}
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

      {active &&
        assetMenu &&
        assetMenu.vaultId === vault.activeVaultId &&
        assetMenu.ids === selectedIds && (
          <AssetContextMenu
            anchor={assetMenu}
            desktop={desktop}
            layout={effectiveLayout}
            entries={selectedEntries}
            onClose={closeAssetMenu}
            onInspect={() => {
              setRight(true);
              setEditor(null);
            }}
            onPreview={(id) => setLightboxId(id)}
            onRemove={() => {
              setRight(true);
              setEditor('remove');
            }}
            onFindSimilar={desktop ? handleFindSimilar : undefined}
            onFindSemanticSimilar={desktop ? (id) => findAiSimilar(id, 'semantic') : undefined}
            onFindImageSimilar={desktop ? findAiSimilar : undefined}
            onFindColor={
              desktop
                ? (hex) => {
                    setRemoteDraft(null);
                    setColorHex(hex);
                    setColorTol(0.22);
                    vault.setQuery((q) => ({
                      ...clearAssetSimilarity(q),
                      query: '',
                      colorHex: hex,
                      colorTolerance: 0.22,
                      sortBy: 'color',
                      sortDir: 'asc',
                    }));
                  }
                : undefined
            }
            onAiIndex={
              desktop
                ? (mode, ids) => {
                    void ai
                      .startIndex(mode, ids, true)
                      .then(() => {
                        ctx.ui.pushToast(
                          mode === 'full' ? '已加入 AI 深度精标队列' : '已加入 AI 轻量识别队列',
                          'info',
                        );
                      })
                      .catch((err) => ctx.ui.pushToast(String(err), 'error'));
                  }
                : undefined
            }
            onBatchRename={desktop ? () => setShowBatchRename(true) : undefined}
            onCompare={() => setShowCompare(true)}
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
          onOpenExternal={(p) => void ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: p })}
          onQuickLook={(e) => ops.handleQuickLook(archiveItem(e))}
          onMutate={
            desktop
              ? (patch) => vault.batchMutate({ ids: [lightboxEntry.id], ...patch })
              : undefined
          }
          onFindSimilar={desktop ? handleFindSimilar : undefined}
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

      {showQuickTag && desktop && (
        <QuickTagPopover
          allTags={facets?.tags ?? []}
          tagGroups={facets?.tagGroups ?? []}
          selectedCount={selectedIds.size}
          selectedEntries={selectedEntries}
          existingTags={selectedEntries.length === 1 ? selectedEntries[0]!.tags : []}
          onApply={(change) => vault.batchMutate({ ids: [...selectedIds], ...change })}
          onClose={() => setShowQuickTag(false)}
        />
      )}

      {showQuickFolder && desktop && (
        <QuickFolderPopover
          folders={eagle.folders}
          selectedCount={selectedIds.size}
          existingFolderIds={
            selectedEntries.length === 1 ? (selectedEntries[0]!.folderIds ?? []) : []
          }
          onApply={(change) => vault.batchMutate({ ids: [...selectedIds], ...change })}
          onCreateFolder={async (name) => {
            await vault.manageFolders({ action: 'create', name, parentId: null });
          }}
          onClose={() => setShowQuickFolder(false)}
        />
      )}

      {showQuickSwitcher && (
        <QuickSwitcherModal
          items={quickSwitcherItems}
          onSelect={(it) => {
            if (it.kind === 'vault') {
              void run(() => vault.switchVault(it.id.slice('vault:'.length)));
            } else if (it.kind === 'folder') {
              vault.setQuery({ folderId: it.id.slice('folder:'.length) });
            } else if (it.kind === 'smart-folder') {
              vault.setQuery({ smartFolderId: it.id.slice('smart:'.length) });
            } else if (it.kind === 'tag') {
              vault.setQuery({ tags: [it.id.slice('tag:'.length)] });
            } else if (it.id === 'inbox:all') {
              clearFilters();
            } else if (it.id === 'inbox:unclassified') {
              vault.setQuery({ unclassified: true });
            } else if (it.id === 'inbox:untagged') {
              vault.setQuery({ untagged: true });
            } else if (it.id === 'inbox:offline') {
              vault.setQuery({ status: 'offline' });
            } else if (it.id === 'inbox:missing') {
              vault.setQuery({ status: 'missing' });
            } else if (it.id === 'inbox:trashed') {
              vault.setQuery({ trashed: true });
            }
          }}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}

      {showTagManager && desktop && (
        <TagManagerModal
          tagGroups={facets?.tagGroups ?? []}
          allTags={facets?.tags ?? []}
          onManage={(req) => vault.manageTagGroups(req)}
          onFilterTag={(tag) => vault.setQuery((q) => ({ ...q, tags: [tag] }))}
          onNotify={(msg, level) => ctx.ui.pushToast(msg, level ?? 'info')}
          onClose={() => setShowTagManager(false)}
        />
      )}

      {showAiModal && desktop && (
        <AssetAiModal
          selectedIds={[...selectedIds]}
          facets={facets}
          ctx={ctx}
          ai={ai}
          open={showAiModal}
          reviewEntry={aiReviewEntry}
          onClose={() => {
            setAiReviewEntry(undefined);
            setShowAiModal(false);
          }}
        />
      )}

      {showDuplicates && desktop && (
        <DuplicateFinderModal
          vaultId={vault.activeVaultId}
          onFind={() => vault.findDuplicates()}
          onMerge={async (keeperId, removeIds, trashRemoved) => {
            await vault.mergeDuplicates({ keeperId, removeIds, trashRemoved });
          }}
          onNotify={(msg, level) => ctx.ui.pushToast(msg, level ?? 'info')}
          onClose={() => setShowDuplicates(false)}
        />
      )}

      {showBatchRename && desktop && selectedEntries.length > 0 && (
        <BatchRenameModal
          entries={selectedEntries}
          onRename={async (req) => {
            const res = await vault.batchRename(req);
            const failed = res.filter((r) => r.error).length;
            ctx.ui.pushToast(
              `已完成 ${res.length - failed} 项重命名${failed ? `，失败 ${failed} 项` : ''}`,
              failed ? 'warning' : 'success',
            );
          }}
          onClose={() => setShowBatchRename(false)}
        />
      )}

      {showCompare && selectedEntries.length >= 2 && (
        <AssetCompareModal
          ctx={ctx}
          vaultId={vault.activeVaultId}
          entries={selectedEntries}
          isDesktop={desktop}
          onClose={() => setShowCompare(false)}
        />
      )}
    </div>
  );

  return (
    <div
      className="fl-bw-shell fl-archive"
      data-drop-archive=""
      aria-busy={busy}
      tabIndex={-1}
      onKeyDown={handleWorkspaceKeyDown}
    >
      <WorkspaceFrame
        layout="browser"
        getSelectedItems={() => assetFileSelection(selectedIds, desktop, effectiveLayout, selectedEntries)?.items ?? null}
        dialogs={
          desktop &&
          active && (
            <>
              <ArchiveDrop
                ctx={ctx}
                vault={vault}
                busy={busy}
                onEagleDrop={(mode, path, folderId) => {
                  void eagle.begin(mode, { path, folderId });
                }}
                copyToFolder={(paths, dir) => ops.handleTransferPaths(paths, dir, 'copy')}
              />
              {sourceRemoval && <IndexedSourceRemoval target={sourceRemoval} returnFocusTo={sourceRemovalTrigger.current}
                onRemove={confirmRemoveSource} onCancel={() => setSourceRemoval(null)}/>}
              {eagle.target && (
                <EagleImportConfirm
                  target={eagle.target}
                  saving={eagle.pending === 'writing'}
                  error={eagle.error}
                  cancel={eagle.cancel}
                  confirm={() => void eagle.confirm()}
                />
              )}
            </>
          )
        }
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
            {desktop && ai.status?.running && (
              <button
                type="button"
                className="archive-ai-status-btn"
                onClick={() => { setAiReviewEntry(undefined); setShowAiModal(true); }}
              >
                <SparklesIcon size={12} />
                {`AI ${ai.status.paused ? '已暂停' : '索引中'} ${ai.status.processed}/${ai.status.total}`}
              </button>
            )}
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
