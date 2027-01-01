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

describe('indexed source removal', () => {
  it('scopes the removal to the approved vault and retains query on failed removal', async () => {
    let removed = false;
    const source = {
      id: 's1',
      mode: 'indexed',
      name: 'sample',
      kind: 'watch_folder',
      rootPath: 'D:/fixture',
      count: 2,
    };
    const invoke = vi.fn(async (command: string) => {
      if (command === IPC_COMMANDS.ASSET_VAULT_LIST) return { vaults: [], activeVaultId: 'v1' };
      if (command === IPC_COMMANDS.ASSET_VAULT_GET_FACETS)
        return { vaultId: 'v1', sources: removed ? [] : [source] };
      if (command === IPC_COMMANDS.ASSET_VAULT_QUERY_LAYOUT)
        return { vaultId: 'v1', items: [], totalCount: 0, elapsedMs: 0 };
      if (command === IPC_COMMANDS.ASSET_VAULT_REMOVE_SOURCE)
        return { removed, removedEntries: removed ? 2 : 0 };
      return {};
    });
    const ctx = {
      bridge: { isTauri: () => true, invoke },
      assetMedia: { getFileMediaVersion: () => 0, subscribe: () => () => {} },
      on: () => () => {},
    } as unknown as Context;
    const { result } = renderHook(() => useAssetVault(ctx));
    await act(async () => {});
    expect(result.current.activeVaultId).toBe('v1');
    act(() => result.current.setQuery({ sourceId: 's1', query: '海报', mediaCategory: 'image' }));
    await expect(result.current.removeSource('v2', 's1')).rejects.toThrow('资产库已切换');
    expect(invoke).not.toHaveBeenCalledWith(
      IPC_COMMANDS.ASSET_VAULT_REMOVE_SOURCE,
      expect.anything(),
    );
    await expect(result.current.removeSource('v1', 's1')).rejects.toThrow('未移除');
    expect(result.current.query.sourceId).toBe('s1');
    expect(result.current.facets?.sources).toHaveLength(1);
    removed = true;
    await act(async () => {
      expect(await result.current.removeSource('v1', 's1')).toBe(2);
    });
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.ASSET_VAULT_REMOVE_SOURCE, {
      vaultId: 'v1',
      sourceId: 's1',
      removeEntries: true,
    });
    expect(result.current.query).toEqual({ sourceId: null, query: '海报', mediaCategory: 'image' });
    expect(result.current.facets?.sources).toHaveLength(0);
  });
});
