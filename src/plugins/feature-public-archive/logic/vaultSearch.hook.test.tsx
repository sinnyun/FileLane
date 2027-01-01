import { act, cleanup, renderHook } from '@testing-library/react';
import type { Context } from 'cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_COMMANDS } from '@shared/protocol';
import { useAssetVault } from './vaultClient';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('vault search', () => {
  it('debounces text and ignores stale layout responses', async () => {
    vi.useFakeTimers();
    const old = deferred<unknown>();
    const invoke = vi.fn(async (command: string, req?: { query?: { query?: string } }) => {
      if (command === IPC_COMMANDS.ASSET_VAULT_LIST) return { vaults: [], activeVaultId: 'v1' };
      if (command === IPC_COMMANDS.ASSET_VAULT_GET_FACETS) return { vaultId: 'v1' };
      if (command === IPC_COMMANDS.ASSET_VAULT_QUERY_LAYOUT) {
        if (req?.query?.query === 'chair') return old.promise;
        return {
          vaultId: 'v1',
          items: [],
          totalCount: req?.query?.query === 'desk' ? 2 : 0,
          parsedFilters:
            req?.query?.query === 'desk'
              ? [{ kind: 'format', label: 'psd', ranges: [[0, 3]] }]
              : [],
          elapsedMs: 1,
        };
      }
      return {};
    });
    const ctx = {
      bridge: { isTauri: () => true, invoke },
      assetMedia: { getFileMediaVersion: () => 0, subscribe: () => () => {} },
      on: () => () => {},
    } as unknown as Context;
    const { result } = renderHook(() => useAssetVault(ctx));
    await act(async () => {});
    invoke.mockClear();
    act(() => result.current.setQuery({ query: 'cha' }));
    act(() => result.current.setQuery({ query: 'chair' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    act(() => result.current.setQuery({ query: 'desk' }));
    await act(async () => {
      old.resolve({
        vaultId: 'v1',
        items: [],
        totalCount: 99,
        elapsedMs: 1,
        parsedFilters: [{ kind: 'color', label: '红色', ranges: [[0, 2]] }],
      });
    });
    expect(result.current.totalCount).not.toBe(99);
    expect(result.current.parsedFilters).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(result.current.totalCount).toBe(2);
    expect(result.current.parsedFilters[0]?.label).toBe('psd');
    act(() => result.current.setQuery({ query: 'next' }));
    expect(result.current.parsedFilters).toEqual([]);
  });
});
