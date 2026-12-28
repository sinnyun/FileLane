import { describe, expect, it, vi } from 'vitest';
import { checkFileIdentity } from '../shell/fileIdentity';
import type { FrontendKernel } from '../kernel/kernel';
import type { ObjectGraph } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';

function kernel(values: Array<string | null>, native = true) {
  const invoke = vi.fn().mockResolvedValue(values);
  return {
    instance: { bridge: { isTauri: () => native, invoke } } as unknown as FrontendKernel,
    invoke,
  };
}

describe('file identity validation', () => {
  it('retains unchanged identities, marks replacement and missing files for confirmation', async () => {
    const graph: ObjectGraph = {
      paths: { a: 'C:/p/a.psd', b: 'C:/p/b.psd', c: 'C:/p/c.psd', d: 'C:/p/d.psd' },
      identities: { a: 'one', b: 'two', c: 'three' },
      links: [{ from: 'a', to: 'b', type: 'uses' }],
    };
    const { instance, invoke } = kernel(['one', 'replacement', null, 'new']);
    const result = await checkFileIdentity(instance, graph);
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.HOST_FILE_IDENTITIES, {
      paths: Object.values(graph.paths),
    });
    expect(result.missing).toEqual(['b', 'c']);
    expect(result.identities).toEqual({ a: 'one', b: 'two', c: 'three', d: 'new' });
    expect(result.links).toEqual(graph.links);
    expect(graph.missing).toBeUndefined();
  });
  it('does not bind unavailable identities or recheck already missing files', async () => {
    const graph: ObjectGraph = {
      paths: { a: 'a', b: 'b' },
      identities: { a: 'old' },
      missing: ['b'],
      links: [],
    };
    const { instance, invoke } = kernel(['']);
    expect(await checkFileIdentity(instance, graph)).toBe(graph);
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.HOST_FILE_IDENTITIES, { paths: ['a'] });
  });
  it('rejects incomplete native responses and leaves web graphs unchanged', async () => {
    const graph: ObjectGraph = { paths: { a: 'a' }, links: [] };
    await expect(checkFileIdentity(kernel([]).instance, graph)).rejects.toThrow();
    const { instance, invoke } = kernel([], false);
    expect(await checkFileIdentity(instance, graph)).toBe(graph);
    expect(invoke).not.toHaveBeenCalled();
  });
});
