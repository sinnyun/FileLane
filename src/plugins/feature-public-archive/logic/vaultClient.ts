import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Context } from 'cordis';
import type { PublicArchiveEntry, SmartFolder, TagGroup, VirtualFolder } from '@shared/domain';
import { persistentAssetFilter } from './assetSearch';
import {
  IPC_COMMANDS,
  type AssetBatchMutation,
  type AssetLayoutItem,
  type AssetParsedFilter,
  type AssetVaultFacets,
  type AssetVaultInfo,
  type AssetVaultQuery,
  type AssetVaultScanProgressPayload,
  type BatchRenameRequest,
  type BatchRenameResultItem,
  type DuplicateGroup,
  type ImportClipboardImageRequest,
  type ManageFoldersRequest,
  type ManageSmartFoldersRequest,
  type ManageTagGroupsRequest,
  type MergeDuplicatesRequest,
} from '@shared/protocol';

const DEFAULT_MAX_CACHE = 4000;

export interface VaultController {
  isDesktop: boolean;
  vaults: AssetVaultInfo[];
  activeVaultId: string | null;
  facets: AssetVaultFacets | null;
  layout: AssetLayoutItem[];
  totalCount: number;
  elapsedMs: number;
  diagnostics: import('@shared/protocol').AssetSearchDiagnostics | null;
  searchNotice: string | null;
  parsedFilters: AssetParsedFilter[];
  matchReasons: Record<string, string[]>;
  scanProgress: AssetVaultScanProgressPayload | null;
  error: string | null;
  loading: boolean;
  query: AssetVaultQuery;
  setQuery: (updater: AssetVaultQuery | ((prev: AssetVaultQuery) => AssetVaultQuery)) => void;
  getEntry: (id: string) => PublicArchiveEntry | undefined;
  entriesVersion: number;
  invalidateEntries: () => void;
  ensureWindow: (ids: string[]) => void;
  refreshAll: () => Promise<void>;
  refreshLayout: () => Promise<void>;
  createOrOpenVault: (dir: string, name?: string) => Promise<boolean>;
  switchVault: (vaultId: string) => Promise<void>;
  removeVaultFromList: (vaultId: string) => Promise<void>;
  addIndexSource: (path: string, name?: string, watchEnabled?: boolean) => Promise<void>;
  removeSource: (vaultId: string, sourceId: string) => Promise<number>;
  rescanSource: (sourceId?: string) => Promise<void>;
  batchMutate: (mutation: AssetBatchMutation) => Promise<void>;
  manageFolders: (req: ManageFoldersRequest) => Promise<VirtualFolder[]>;
  manageSmartFolders: (req: ManageSmartFoldersRequest) => Promise<SmartFolder[]>;
  relinkMissing: (
    searchDirs?: string[],
  ) => Promise<{ checked: number; relinked: number; offlineUpdated: number }>;
  importManaged: (
    paths?: string[],
    group?: string,
    tags?: string[],
    folderIds?: string[],
  ) => Promise<number>;
  deleteFilesDangerous: (
    ids: string[],
  ) => Promise<{ deleted: number; failed: Array<{ id: string; error: string }> }>;
  manageTagGroups: (
    req: ManageTagGroupsRequest,
  ) => Promise<{ tagGroups: TagGroup[]; affected: number }>;
  findDuplicates: () => Promise<DuplicateGroup[]>;
  mergeDuplicates: (req: MergeDuplicatesRequest) => Promise<{ merged: number; removed: number }>;
  batchRename: (req: BatchRenameRequest) => Promise<BatchRenameResultItem[]>;
  importClipboardImage: (req: ImportClipboardImageRequest) => Promise<PublicArchiveEntry>;
  emptyTrash: () => Promise<number>;
}

/**
 * Frontend controller for the Unified Asset Vault (`asset-vault:*` IPC).
 * Maintains the compact layout skeleton in memory and an LRU window cache
 * populated in batches via `asset-vault:fetch-window`.
 */
export function useAssetVault(ctx: Context): VaultController {
  const isDesktop = ctx.bridge.isTauri();
  const [vaults, setVaults] = useState<AssetVaultInfo[]>([]);
  const [activeVaultId, setActiveVaultId] = useState<string | null>(null);
  const [facets, setFacets] = useState<AssetVaultFacets | null>(null);
  const [layout, setLayout] = useState<AssetLayoutItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [diagnostics, setDiagnostics] = useState<
    import('@shared/protocol').AssetSearchDiagnostics | null
  >(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [parsedFilters, setParsedFilters] = useState<AssetParsedFilter[]>([]);
  const [matchReasons, setMatchReasons] = useState<Record<string, string[]>>({});
  const [scanProgress, setScanProgress] = useState<AssetVaultScanProgressPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQueryState] = useState<AssetVaultQuery>({});
  const [entriesVersion, setEntriesVersion] = useState(0);

  const cacheRef = useRef(new Map<string, PublicArchiveEntry>());
  const inFlightRef = useRef(new Map<string, symbol>());
  const layoutRequest = useRef(0);
  const facetsRequest = useRef(0);
  const activeVaultRef = useRef(activeVaultId);
  activeVaultRef.current = activeVaultId;
  const queryRef = useRef(query);
  queryRef.current = query;

  const setQuery = useCallback(
    (updater: AssetVaultQuery | ((prev: AssetVaultQuery) => AssetVaultQuery)) => {
      // Invalidate immediately, including during the debounce interval.
      layoutRequest.current++;
      const next = typeof updater === 'function' ? updater(queryRef.current) : updater;
      queryRef.current = next;
      setQueryState(next);
      setDiagnostics(null);
      setSearchNotice(null);
      setParsedFilters([]);
      setMatchReasons({});
    },
    [],
  );

  const clearCache = useCallback(() => {
    cacheRef.current.clear();
    inFlightRef.current.clear();
    setEntriesVersion((v) => v + 1);
  }, []);

  const resetVaultSearch = useCallback(() => {
    layoutRequest.current++;
    facetsRequest.current++;
    queryRef.current = {};
    setQueryState({});
    setLayout([]);
    setTotalCount(0);
    setDiagnostics(null);
    setSearchNotice(null);
    setParsedFilters([]);
    setMatchReasons({});
  }, []);

  const getEntry = useCallback((id: string) => cacheRef.current.get(id), []);

  const refreshLayout = useCallback(async () => {
    if (!isDesktop) return;
    const request = ++layoutRequest.current;
    try {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_QUERY_LAYOUT, {
        query: queryRef.current,
      });
      if (request !== layoutRequest.current) return;
      if (activeVaultRef.current && res.vaultId !== activeVaultRef.current) return;
      setLayout(res.items);
      setTotalCount(res.totalCount);
      setElapsedMs(res.elapsedMs);
      setDiagnostics(res.diagnostics ?? null);
      setSearchNotice(res.searchNotice ?? null);
      setParsedFilters(res.parsedFilters ?? []);
      setMatchReasons(res.matchReasons ?? {});
      setError(null);
    } catch (err) {
      if (request !== layoutRequest.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [ctx, isDesktop]);

  const refreshFacets = useCallback(async () => {
    if (!isDesktop) return;
    const request = ++facetsRequest.current;
    try {
      const f = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_GET_FACETS, {});
      if (request !== facetsRequest.current) return;
      setFacets(f);
      setActiveVaultId(f.vaultId);
    } catch {
      if (request === facetsRequest.current) setFacets(null);
    }
  }, [ctx, isDesktop]);

  const refreshAll = useCallback(async () => {
    if (!isDesktop) return;
    setLoading(true);
    try {
      const list = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_LIST, {});
      setVaults(list.vaults);
      setActiveVaultId(list.activeVaultId);
      if (list.activeVaultId) {
        await Promise.all([refreshFacets(), refreshLayout()]);
      } else {
        setFacets(null);
        setLayout([]);
        setTotalCount(0);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [ctx, isDesktop, refreshFacets, refreshLayout]);

  useEffect(() => {
    if (!isDesktop) return;
    void refreshAll();
  }, [isDesktop, refreshAll]);

  useEffect(() => {
    if (!isDesktop || !activeVaultId) return;
    if (!query.query?.trim() && !query.aiAttribute?.trim()) {
      void refreshLayout();
      return;
    }
    const timer = setTimeout(() => void refreshLayout(), 250);
    return () => clearTimeout(timer);
  }, [isDesktop, activeVaultId, query, refreshLayout]);

  // Subscribe to backend push events via Cordis event bus
  useEffect(() => {
    if (!isDesktop) return;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void refreshFacets();
        void refreshLayout();
      }, 120);
    };

    let fileMediaVersion = ctx.assetMedia.getFileMediaVersion();
    const offMedia = ctx.assetMedia.subscribe(() => {
      const version = ctx.assetMedia.getFileMediaVersion();
      if (version === fileMediaVersion) return;
      fileMediaVersion = version;
      clearCache();
      scheduleRefresh();
    });

    const offProgress = ctx.on('asset-vault:scan-progress', (payload) => {
      setScanProgress(payload.phase === 'done' ? null : payload);
      if (payload.phase === 'done') {
        scheduleRefresh();
      }
    });
    const offChanged = ctx.on('asset-vault:entries-changed', (payload) => {
      if (payload.ids?.length) {
        for (const id of payload.ids) {
          cacheRef.current.delete(id);
          inFlightRef.current.delete(id);
        }
      } else {
        clearCache();
      }
      scheduleRefresh();
    });
    const offSwitched = ctx.on('asset-vault:vault-switched', (payload) => {
      if (payload.vaultId !== activeVaultRef.current) resetVaultSearch();
      clearCache();
      setActiveVaultId(payload.vaultId);
      scheduleRefresh();
    });

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      offMedia();
      offProgress();
      offChanged();
      offSwitched();
    };
  }, [ctx, isDesktop, clearCache, refreshFacets, refreshLayout, resetVaultSearch]);

  const ensureWindow = useCallback(
    (ids: string[]) => {
      if (!isDesktop || !activeVaultId || ids.length === 0) return;
      const token = Symbol();
      const missing: string[] = [];
      for (const id of ids) {
        if (!cacheRef.current.has(id) && !inFlightRef.current.has(id)) {
          missing.push(id);
          inFlightRef.current.set(id, token);
        }
      }
      if (missing.length === 0) return;

      for (let offset = 0; offset < missing.length; offset += 200) {
        const batch = missing.slice(offset, offset + 200);
        void ctx.bridge
          .invoke(IPC_COMMANDS.ASSET_VAULT_FETCH_WINDOW, { ids: batch })
          .then((res) => {
            if (res.vaultId !== activeVaultId) return;
            const cache = cacheRef.current;
            for (const entry of res.entries) {
              if (inFlightRef.current.get(entry.id) === token) cache.set(entry.id, entry);
            }
            // Evict oldest keys if LRU exceeds cap
            if (cache.size > DEFAULT_MAX_CACHE) {
              const overflow = cache.size - DEFAULT_MAX_CACHE;
              const iter = cache.keys();
              for (let i = 0; i < overflow; i++) {
                const k = iter.next().value;
                if (k !== undefined) cache.delete(k);
              }
            }
            setEntriesVersion((v) => v + 1);
          })
          .catch(() => {})
          .finally(() => {
            for (const id of batch) {
              if (inFlightRef.current.get(id) === token) inFlightRef.current.delete(id);
            }
          });
      }
    },
    [ctx, isDesktop, activeVaultId],
  );

  const createOrOpenVault = useCallback(
    async (dir: string, name?: string) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_CREATE_OR_OPEN, {
        directory: dir,
        name,
      });
      if (res.vault.id !== activeVaultRef.current) resetVaultSearch();
      clearCache();
      setVaults(res.vaults);
      setActiveVaultId(res.vault.id);
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res.migratedLegacy;
    },
    [ctx, clearCache, refreshFacets, refreshLayout, resetVaultSearch],
  );

  const switchVault = useCallback(
    async (vaultId: string) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_SWITCH, { vaultId });
      if (res.vault.id !== activeVaultRef.current) resetVaultSearch();
      clearCache();
      setVaults(res.vaults);
      setActiveVaultId(res.vault.id);
      await Promise.all([refreshFacets(), refreshLayout()]);
    },
    [ctx, clearCache, refreshFacets, refreshLayout, resetVaultSearch],
  );

  const removeVaultFromList = useCallback(
    async (vaultId: string) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_REMOVE_FROM_LIST, { vaultId });
      if (res.activeVaultId !== activeVaultRef.current) resetVaultSearch();
      clearCache();
      setVaults(res.vaults);
      setActiveVaultId(res.activeVaultId);
      if (res.activeVaultId) {
        await Promise.all([refreshFacets(), refreshLayout()]);
      } else {
        setFacets(null);
        setLayout([]);
        setTotalCount(0);
      }
    },
    [ctx, clearCache, refreshFacets, refreshLayout, resetVaultSearch],
  );

  const addIndexSource = useCallback(
    async (path: string, name?: string, watchEnabled = true) => {
      await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_ADD_SOURCE, {
        mode: 'indexed',
        kind: 'watch_folder',
        path,
        name,
        watchEnabled,
      });
      await refreshFacets();
    },
    [ctx, refreshFacets],
  );

  const removeSource = useCallback(
    async (vaultId: string, sourceId: string) => {
      if (activeVaultRef.current !== vaultId) throw new Error('资产库已切换，请重新确认索引目录');
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_REMOVE_SOURCE, {
        vaultId,
        sourceId,
        removeEntries: true,
      });
      if (!res.removed) throw new Error('索引目录未移除，可能已变化，请刷新后重试');
      if (activeVaultRef.current !== vaultId) return res.removedEntries;
      clearCache();
      // Retain the current search/filters, but never leave an empty view scoped to a deleted source.
      if (queryRef.current.sourceId === sourceId) setQuery((q) => ({ ...q, sourceId: null }));
      setFacets((prev) =>
        prev?.vaultId === vaultId
          ? { ...prev, sources: prev.sources.filter((source) => source.id !== sourceId) }
          : prev,
      );
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res.removedEntries;
    },
    [ctx, clearCache, setQuery, refreshFacets, refreshLayout],
  );

  const rescanSource = useCallback(
    async (sourceId?: string) => {
      await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_RESCAN_SOURCE, { sourceId });
      clearCache();
    },
    [ctx, clearCache],
  );

  const batchMutate = useCallback(
    async (mutation: AssetBatchMutation) => {
      await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_BATCH_MUTATE, mutation);
      for (const id of mutation.ids) cacheRef.current.delete(id);
      setEntriesVersion((v) => v + 1);
      await Promise.all([refreshFacets(), refreshLayout()]);
    },
    [ctx, refreshFacets, refreshLayout],
  );

  const manageFolders = useCallback(
    async (req: ManageFoldersRequest) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_MANAGE_FOLDERS, req);
      await refreshFacets();
      return res.folders;
    },
    [ctx, refreshFacets],
  );

  const manageSmartFolders = useCallback(
    async (req: ManageSmartFoldersRequest) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_MANAGE_SMART_FOLDERS, {
        ...req,
        filter: req.filter ? persistentAssetFilter(req.filter) : undefined,
      });
      await refreshFacets();
      return res.smartFolders;
    },
    [ctx, refreshFacets],
  );

  const relinkMissing = useCallback(
    async (searchDirs?: string[]) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_RELINK_MISSING, { searchDirs });
      clearCache();
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res;
    },
    [ctx, clearCache, refreshFacets, refreshLayout],
  );

  const importManaged = useCallback(
    async (paths?: string[], group?: string, tags?: string[], folderIds?: string[]) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_IMPORT_MANAGED, {
        paths,
        group,
        tags,
        folderIds,
      });
      clearCache();
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res.count;
    },
    [ctx, clearCache, refreshFacets, refreshLayout],
  );

  const deleteFilesDangerous = useCallback(
    async (ids: string[]) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_DELETE_FILES, { ids });
      clearCache();
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res;
    },
    [ctx, clearCache, refreshFacets, refreshLayout],
  );

  const manageTagGroups = useCallback(
    async (req: ManageTagGroupsRequest) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_MANAGE_TAG_GROUPS, req);
      clearCache();
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res;
    },
    [ctx, clearCache, refreshFacets, refreshLayout],
  );

  const findDuplicates = useCallback(async () => {
    const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_FIND_DUPLICATES, {});
    return res.groups;
  }, [ctx]);

  const mergeDuplicates = useCallback(
    async (req: MergeDuplicatesRequest) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_MERGE_DUPLICATES, req);
      clearCache();
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res;
    },
    [ctx, clearCache, refreshFacets, refreshLayout],
  );

  const batchRename = useCallback(
    async (req: BatchRenameRequest) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_BATCH_RENAME, req);
      for (const id of req.ids) cacheRef.current.delete(id);
      setEntriesVersion((v) => v + 1);
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res.items;
    },
    [ctx, refreshFacets, refreshLayout],
  );

  const importClipboardImage = useCallback(
    async (req: ImportClipboardImageRequest) => {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_IMPORT_CLIPBOARD_IMAGE, req);
      clearCache();
      await Promise.all([refreshFacets(), refreshLayout()]);
      return res.entry;
    },
    [ctx, clearCache, refreshFacets, refreshLayout],
  );

  const emptyTrash = useCallback(async () => {
    const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_EMPTY_TRASH, {});
    clearCache();
    await Promise.all([refreshFacets(), refreshLayout()]);
    return res.removed;
  }, [ctx, clearCache, refreshFacets, refreshLayout]);

  return useMemo(
    () => ({
      isDesktop,
      vaults,
      activeVaultId,
      facets,
      layout,
      totalCount,
      elapsedMs,
      diagnostics,
      searchNotice,
      parsedFilters,
      matchReasons,
      scanProgress,
      error,
      loading,
      query,
      setQuery,
      getEntry,
      entriesVersion,
      invalidateEntries: clearCache,
      ensureWindow,
      refreshAll,
      refreshLayout,
      createOrOpenVault,
      switchVault,
      removeVaultFromList,
      addIndexSource,
      removeSource,
      rescanSource,
      batchMutate,
      manageFolders,
      manageSmartFolders,
      relinkMissing,
      importManaged,
      deleteFilesDangerous,
      manageTagGroups,
      findDuplicates,
      mergeDuplicates,
      batchRename,
      importClipboardImage,
      emptyTrash,
    }),
    [
      clearCache,
      isDesktop,
      vaults,
      activeVaultId,
      facets,
      layout,
      totalCount,
      elapsedMs,
      diagnostics,
      searchNotice,
      parsedFilters,
      matchReasons,
      scanProgress,
      error,
      loading,
      query,
      setQuery,
      getEntry,
      entriesVersion,
      ensureWindow,
      refreshAll,
      refreshLayout,
      createOrOpenVault,
      switchVault,
      removeVaultFromList,
      addIndexSource,
      removeSource,
      rescanSource,
      batchMutate,
      manageFolders,
      manageSmartFolders,
      relinkMissing,
      importManaged,
      deleteFilesDangerous,
      manageTagGroups,
      findDuplicates,
      mergeDuplicates,
      batchRename,
      importClipboardImage,
      emptyTrash,
    ],
  );
}
