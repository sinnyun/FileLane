import { describe, expect, it, vi } from 'vitest';
import { BridgeService } from '../../services/bridge.service';
import { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import { transferFile } from '../transfer';

function makeBridge() {
  const ctx = new Context();
  return new BridgeService(ctx);
}

describe('transferFile conflict resolution', () => {
  it('supports keepBoth choice without overwriting target', async () => {
    const bridge = makeBridge();
    const calls: string[] = [];
    bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS, (req) => {
      calls.push(req.query ?? 'initial');
      if (!req.query) {
        return {
          conflict: true,
          canReplace: true,
          canMerge: false,
          isDir: false,
          text: 'C:/dir/a.txt',
          srcSize: 120,
          dstSize: 80,
        };
      }
      return { changed: true, newPath: 'C:/dir/a - 副本.txt', changes: [] };
    });
    const res = await transferFile(
      bridge,
      'job-1',
      'C:/src/a.txt',
      'C:/dir',
      'copy',
      () => false,
      async (info) => {
        expect(info.srcSize).toBe(120);
        expect(info.dstSize).toBe(80);
        return 'keepBoth';
      },
      2,
    );
    expect(calls).toEqual(['initial', 'keepBoth']);
    expect(res.newPath).toBe('C:/dir/a - 副本.txt');
  });

  it('supports merge choice for conflicting directories', async () => {
    const bridge = makeBridge();
    bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS, (req) => {
      if (!req.query) {
        return { conflict: true, canReplace: false, canMerge: true, isDir: true, text: 'C:/dst/sub' };
      }
      expect(req.query).toBe('merge');
      return { changed: true, newPath: 'C:/dst/sub', changes: [{ from: 'C:/src/sub', to: 'C:/dst/sub' }] };
    });
    const res = await transferFile(
      bridge,
      'job-2',
      'C:/src/sub',
      'C:/dst',
      'move',
      () => false,
      async (info) => {
        expect(info.canMerge).toBe(true);
        expect(info.canReplace).toBe(false);
        return 'merge';
      },
    );
    expect(res.changed).toBe(true);
  });

  it('throws AbortError on cancel choice and Error on skip choice', async () => {
    const bridge = makeBridge();
    bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS, () => ({
      conflict: true,
      canReplace: true,
      text: 'C:/dst/a.txt',
    }));
    await expect(
      transferFile(bridge, 'j1', 'C:/src/a.txt', 'C:/dst', 'copy', () => false, vi.fn(async () => 'cancel' as const)),
    ).rejects.toThrow(/已取消/);
    await expect(
      transferFile(bridge, 'j2', 'C:/src/a.txt', 'C:/dst', 'copy', () => false, vi.fn(async () => 'skip' as const)),
    ).rejects.toThrow(/同名冲突/);
  });
});
