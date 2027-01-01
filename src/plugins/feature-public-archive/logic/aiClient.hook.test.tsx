import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { Context } from 'cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_COMMANDS, type AssetAiProgressPayload } from '@shared/protocol';
import { DEFAULT_AI_CONFIG, useAssetAi } from './aiClient';

afterEach(cleanup);

describe('asset AI controller', () => {
  it('scopes commands and ignores progress from other vaults and runs', async () => {
    let emitProgress: (payload: AssetAiProgressPayload) => void = () => {};
    const status = {
      vaultId: 'v1',
      runId: 'r1',
      running: true,
      paused: false,
      processed: 0,
      total: 4,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      counts: {},
      recentRuns: [],
    };
    const invoke = vi.fn(async (command: string) => {
      if (command === IPC_COMMANDS.ASSET_VAULT_AI_GET_CONFIG) return DEFAULT_AI_CONFIG;
      return status;
    });
    const ctx = {
      bridge: { isTauri: () => true, invoke },
      on: (_event: string, listener: typeof emitProgress) => {
        emitProgress = listener;
        return () => {};
      },
    } as unknown as Context;
    const { result } = renderHook(() => useAssetAi(ctx, 'v1'));
    await waitFor(() => expect(result.current.status?.runId).toBe('r1'));
    const payload: AssetAiProgressPayload = {
      vaultId: 'v1',
      runId: 'r1',
      mode: 'image',
      phase: 'running',
      processed: 2,
      total: 4,
      succeeded: 2,
      failed: 0,
      skipped: 0,
    };
    act(() => {
      emitProgress({ ...payload, vaultId: 'v2' });
      emitProgress({ ...payload, runId: 'old' });
    });
    expect(result.current.status?.processed).toBe(0);
    act(() => emitProgress(payload));
    expect(result.current.status?.processed).toBe(2);
    await act(async () => {
      await result.current.control('pause');
    });
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.ASSET_VAULT_AI_CONTROL, {
      vaultId: 'v1',
      runId: 'r1',
      action: 'pause',
    });
    await act(async () => {
      await result.current.startIndex('image', ['a'], true);
    });
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.ASSET_VAULT_AI_START_INDEX, {
      vaultId: 'v1',
      mode: 'image',
      entryIds: ['a'],
      force: true,
    });
  });
});
