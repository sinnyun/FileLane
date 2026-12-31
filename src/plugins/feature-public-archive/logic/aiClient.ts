import { useCallback, useEffect, useState } from 'react';
import type { Context } from 'cordis';
import {
  IPC_COMMANDS,
  type AssetAiConfig,
  type AssetAiIndexMode,
  type AssetAiProbeResponse,
  type AssetAiProgressPayload,
  type AssetAiRollbackRequest,
  type AssetAiStatusSnapshot,
} from '@shared/protocol';

export const DEFAULT_AI_CONFIG: AssetAiConfig = {
  endpoint: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  lightVisionModel: '',
  fullVisionModel: '',
  embeddingModel: '',
  concurrency: 2,
  autoStartLmStudio: true,
  autoWriteTags: true,
  autoWriteCategory: true,
  autoWriteFolders: true,
  allowNewTags: true,
  minConfidence: 0.65,
  maxTagsPerEntry: 8,
  lightThumbSize: 384,
  fullThumbSize: 512,
};

export interface AssetAiController {
  isDesktop: boolean;
  config: AssetAiConfig;
  status: AssetAiStatusSnapshot | null;
  progress: AssetAiProgressPayload | null;
  probe: AssetAiProbeResponse | null;
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  saveConfig: (next: AssetAiConfig) => Promise<AssetAiConfig>;
  probeLmStudio: (autoStart?: boolean, override?: { endpoint?: string; apiKey?: string }) => Promise<AssetAiProbeResponse>;
  startIndex: (mode: AssetAiIndexMode, entryIds?: string[], force?: boolean) => Promise<AssetAiStatusSnapshot>;
  control: (action: 'pause' | 'resume' | 'cancel') => Promise<AssetAiStatusSnapshot>;
  rollback: (req: AssetAiRollbackRequest) => Promise<number>;
}

export function useAssetAi(ctx: Context, activeVaultId: string | null): AssetAiController {
  const isDesktop = ctx.bridge.isTauri();
  const [config, setConfig] = useState<AssetAiConfig>(DEFAULT_AI_CONFIG);
  const [status, setStatus] = useState<AssetAiStatusSnapshot | null>(null);
  const [progress, setProgress] = useState<AssetAiProgressPayload | null>(null);
  const [probe, setProbe] = useState<AssetAiProbeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isDesktop) return;
    try {
      const [cfg, st] = await Promise.all([
        ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_GET_CONFIG, undefined),
        ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_STATUS, undefined),
      ]);
      setConfig(cfg);
      setStatus(st);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [ctx, isDesktop]);

  useEffect(() => {
    if (!isDesktop) return;
    void refresh();
  }, [isDesktop, activeVaultId, refresh]);

  useEffect(() => {
    if (!isDesktop) return;
    const unsub = ctx.on('asset-vault:ai-progress', (payload) => {
      setProgress(payload);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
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
            }
          : prev,
      );
      if (payload.phase === 'done' || payload.phase === 'cancelled' || payload.phase === 'error') {
        if (payload.phase === 'error' && payload.message) {
          setError(payload.message);
        }
        void refresh();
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
        const saved = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_SET_CONFIG, next);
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
      setBusy(true);
      setError(null);
      try {
        const st = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_START_INDEX, {
          mode,
          entryIds,
          force,
        });
        setStatus(st);
        return st;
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

  const control = useCallback(
    async (action: 'pause' | 'resume' | 'cancel') => {
      setError(null);
      const st = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_CONTROL, { action });
      setStatus(st);
      return st;
    },
    [ctx],
  );

  const rollback = useCallback(
    async (req: AssetAiRollbackRequest) => {
      setBusy(true);
      setError(null);
      try {
        const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_ROLLBACK, req);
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

  return {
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
  };
}
