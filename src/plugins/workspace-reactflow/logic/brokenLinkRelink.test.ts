import { describe, expect, it } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { relinkPathPrefix } from './brokenLinkRelink';

function makeItem(id: string, sourcePath: string | null): CanvasItem {
  return {
    id,
    kind: 'file',
    title: id,
    sourcePath,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 100, height: 80 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
  };
}

describe('relinkPathPrefix', () => {
  it('replaces matching prefixes case-insensitively and skips unrelated paths', () => {
    const map = new Map<string, CanvasItem>([
      ['a', makeItem('a', 'D:\\Assets\\Logo\\main.psd')],
      ['b', makeItem('b', 'd:/assets/banner.png')],
      ['c', makeItem('c', 'C:\\Other\\doc.pdf')],
      ['d', makeItem('d', null)],
    ]);
    const patches = relinkPathPrefix(map, 'D:\\assets', 'E:\\NewAssets');
    expect(patches).toEqual([
      { id: 'a', sourcePath: 'E:\\NewAssets\\Logo\\main.psd' },
      { id: 'b', sourcePath: 'E:\\NewAssets\\banner.png' },
    ]);
  });
});
