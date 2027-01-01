import { useCallback, useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import {
  IPC_COMMANDS,
  type AssetAiConfig,
  type AssetAiFolderMaintenanceRequest,
  type AssetAiFolderMaintenancePreview,
  type AssetAiIndexMode,
  type AssetAiSelfTestRequest,
  type AssetAiSelfTestReport,
  type AssetAiProbeResponse,
  type AssetAiProgressPayload,
  type AssetAiRollbackRequest,
  type AssetAiStatusSnapshot,
} from '@shared/protocol';

export function runAssetAiSelfTest(ctx: Context, request: AssetAiSelfTestRequest): Promise<AssetAiSelfTestReport> {
  return ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_SELF_TEST, request);
}

export const DEFAULT_AI_CONFIG: AssetAiConfig = {
  endpoint: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  lightVisionModel: '',
  fullVisionModel: '',
  embeddingModel: '',
  imageModel: '',
  rerankModel: '',
  compactText: false,
  imageTextSearch: false,
  imageEmbeddingProtocol: 'data-url',
  imageQueryPrefix: '',
  imageEndpoint: '',
  imageApiKey: '',
  autoIndex: false,
  resourceMode: 'balanced',
  organizeMode: 'search',
  deepFavorites: false,
  ocrDetail: false,
  concurrency: 2,
  autoStartLmStudio: true,
  autoWriteTags: true,
  autoWriteCategory: true,
  autoWriteFolders: true,
  allowNewTags: false,
  minConfidence: 0.65,
  maxTagsPerEntry: 8,
  lightThumbSize: 384,
  fullThumbSize: 512,
};

export function isRemoteAiEndpoint(endpoint: string): boolean {
  if (!endpoint.trim()) return false;
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    return !['localhost', '127.0.0.1', '[::1]'].includes(host);
  } catch {
    return false;
  }
}

export function applyAiProgress(
  status: AssetAiStatusSnapshot,
  payload: AssetAiProgressPayload,
): AssetAiStatusSnapshot {
  return {
    ...status,
    vaultId: payload.vaultId,
    running: payload.phase === 'running' || payload.phase === 'paused',
    paused: payload.phase === 'paused',
    mode: payload.mode,
    runId: payload.runId,
    processed: payload.processed,
    total: payload.total,
    succeeded: payload.succeeded,
    failed: payload.failed,
    skipped: payload.skipped,
    currentEntryTitle: payload.currentEntryTitle ?? null,
    message: payload.message ?? undefined,
  };
}

export interface AssetAiController {
  vaultId: string | null;
  isDesktop: boolean;
  config: AssetAiConfig;
  status: AssetAiStatusSnapshot | null;
  progress: AssetAiProgressPayload | null;
  probe: AssetAiProbeResponse | null;
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  saveConfig: (next: AssetAiConfig) => Promise<AssetAiConfig>;
  probeLmStudio: (
    autoStart?: boolean,
    override?: { endpoint?: string; apiKey?: string },
  ) => Promise<AssetAiProbeResponse>;
  startIndex: (
    mode: AssetAiIndexMode,
    entryIds?: string[],
    force?: boolean,
  ) => Promise<AssetAiStatusSnapshot>;
  control: (action: 'pause' | 'resume' | 'cancel') => Promise<AssetAiStatusSnapshot>;
  rollback: (req: AssetAiRollbackRequest) => Promise<number>;
  maintainFolders: (req: AssetAiFolderMaintenanceRequest) => Promise<AssetAiFolderMaintenancePreview>;
  review: (
    action: 'list' | 'accept' | 'reject' | 'edit',
    ids?: number[],
    entryId?: string,
    options?: import('@shared/protocol').AssetAiReviewOptions,
  ) => Promise<import('@shared/protocol').AssetAiReviewResponse>;
}

export function useAssetAi(ctx: Context, activeVaultId: string | null): AssetAiController {
  const isDesktop = ctx.bridge.isTauri();
  const [config, setConfig] = useState<AssetAiConfig>(DEFAULT_AI_CONFIG);
  const [status, setStatus] = useState<AssetAiStatusSnapshot | null>(null);
  const [progress, setProgress] = useState<AssetAiProgressPayload | null>(null);
  const [probe, setProbe] = useState<AssetAiProbeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const vaultRef = useRef(activeVaultId);
  const refreshVersion = useRef(0);
  const statusRef = useRef<AssetAiStatusSnapshot | null>(null);
  const progressRef = useRef<AssetAiProgressPayload | null>(null);
  vaultRef.current = activeVaultId;
  statusRef.current = status;

  const refresh = useCallback(async () => {
    if (!isDesktop) return;
    const vaultId = activeVaultId;
    const version = ++refreshVersion.current;
    try {
      const [cfg, st] = await Promise.all([
        ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_GET_CONFIG, undefined),
        vaultId
          ? ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_STATUS, { vaultId })
          : Promise.resolve(null),
      ]);
      if (vaultRef.current !== vaultId || refreshVersion.current !== version) return;
      const normalized = { ...DEFAULT_AI_CONFIG, ...cfg };
      setConfig((prev) =>
        JSON.stringify(prev) === JSON.stringify(normalized) ? prev : normalized,
      );
      setStatus(st);
      setError(null);
    } catch (err) {
      if (vaultRef.current !== vaultId || refreshVersion.current !== version) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [ctx, isDesktop, activeVaultId]);

  useEffect(() => {
    if (!isDesktop) return;
    setStatus(null);
    setProgress(null);
    progressRef.current = null;
    setError(null);
    void refresh();
  }, [isDesktop, activeVaultId, refresh]);

  useEffect(() => {
    if (!isDesktop) return;
    const unsub = ctx.on('asset-vault:ai-progress', (payload) => {
      if (payload.vaultId !== vaultRef.current) return;
      const current = statusRef.current;
      if (
        current?.vaultId === payload.vaultId &&
        current.runId &&
        current.runId !== payload.runId &&
        (current.running || payload.phase !== 'running')
      )
        return;
      ++refreshVersion.current;
      progressRef.current = payload;
      setProgress(payload);
      setStatus((prev) => (prev ? applyAiProgress(prev, payload) : prev));
      if (payload.phase === 'done' || payload.phase === 'cancelled' || payload.phase === 'error') {
        void refresh();
        if (payload.phase === 'error' && payload.message) setError(payload.message);
      }
    });
    return () => {
      unsub();
    };
  }, [ctx, isDesktop, refresh]);

  const saveConfig = useCallback(
    async (next: AssetAiConfig) => {
      setBusy(true);
      setError(null);
      try {
        const vaultId = vaultRef.current;
        const saved = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_SET_CONFIG, {
          ...next,
          autoIndexVaultId: next.autoIndex ? vaultId : null,
        });
        if (vaultId !== vaultRef.current) return saved;
        ++refreshVersion.current;
        setConfig(saved);
        return saved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [ctx],
  );

  const probeLmStudio = useCallback(
    async (autoStart = false, override?: { endpoint?: string; apiKey?: string }) => {
      setBusy(true);
      setError(null);
      try {
        const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_PROBE_LMSTUDIO, {
          endpoint: override?.endpoint ?? config.endpoint,
          apiKey: override?.apiKey ?? config.apiKey,
          autoStart,
        });
        setProbe(res);
        if (!res.serverReachable && res.error) {
          setError(res.error);
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [ctx, config.endpoint, config.apiKey],
  );

  const startIndex = useCallback(
    async (mode: AssetAiIndexMode, entryIds?: string[], force = false) => {
      const vaultId = vaultRef.current;
      if (!vaultId) throw new Error('请先选择资产库');
      setBusy(true);
      setError(null);
      try {
        const st = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_START_INDEX, {
          vaultId,
          mode,
          entryIds,
          force,
        });
        if (vaultRef.current === vaultId) {
          ++refreshVersion.current;
          const latest = progressRef.current;
          if (latest && latest.runId === st.runId) {
            setStatus(applyAiProgress(st, latest));
            if (latest.phase === 'done' || latest.phase === 'cancelled' || latest.phase === 'error')
              void refresh();
          } else setStatus(st);
        }
        return st;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [ctx, refresh],
  );

  const control = useCallback(
    async (action: 'pause' | 'resume' | 'cancel') => {
      const vaultId = vaultRef.current;
      const runId = statusRef.current?.runId;
      if (
        !vaultId ||
        !runId ||
        (statusRef.current?.vaultId && statusRef.current.vaultId !== vaultId)
      ) {
        throw new Error('没有可控制的索引任务');
      }
      setError(null);
      try {
        const st = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_CONTROL, {
          vaultId,
          runId,
          action,
        });
        if (vaultRef.current === vaultId && statusRef.current?.runId === runId) {
          ++refreshVersion.current;
          const latest = progressRef.current;
          if (latest?.runId === runId && latest.phase !== 'running' && latest.phase !== 'paused') {
            setStatus(applyAiProgress(st, latest));
          } else setStatus(st);
        }
        return st;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [ctx],
  );

  const rollback = useCallback(
    async (req: AssetAiRollbackRequest) => {
      const vaultId = vaultRef.current;
      if (!vaultId) throw new Error('请先选择资产库');
      setBusy(true);
      setError(null);
      try {
        const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_ROLLBACK, {
          ...req,
          vaultId,
        });
        await refresh();
        return res.removed;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [ctx, refresh],
  );

  const maintainFolders = useCallback(
    async (req: AssetAiFolderMaintenanceRequest) => {
      if (req.vaultId !== vaultRef.current || !req.vaultId)
        throw new Error('资产库已切换，请重新选择');
      if (!req.folderIds.length && !req.sourceIds.length)
        throw new Error('请至少选择一个文件夹或索引目录');
      setBusy(true);
      try {
        const result = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_FOLDERS, req);
        if (req.vaultId !== vaultRef.current)
          throw new Error('资产库已切换，请重新选择');
        if (req.action !== 'preview') await refresh();
        return result;
      } finally {
        setBusy(false);
      }
    },
    [ctx, refresh],
  );

  const review = useCallback(
    async (action: 'list' | 'accept' | 'reject' | 'edit', ids?: number[], entryId?: string, options?: import('@shared/protocol').AssetAiReviewOptions) => {
      const vaultId = vaultRef.current;
      if (!vaultId) throw new Error('请先选择资产库');
      const result = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_REVIEW, {
        ...options,
        vaultId,
        action,
        ids,
        entryId,
      });
      if (action !== 'list' && vaultRef.current === vaultId) await refresh();
      return result;
    },
    [ctx, refresh],
  );

  return {
    vaultId: activeVaultId,
    isDesktop,
    config,
    status,
    progress,
    probe,
    busy,
    error,
    refresh,
    saveConfig,
    probeLmStudio,
    startIndex,
    control,
    rollback,
    maintainFolders,
    review,
  };
}
