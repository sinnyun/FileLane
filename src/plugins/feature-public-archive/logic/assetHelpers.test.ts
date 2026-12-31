import { describe, expect, it } from 'vitest';
import {
  buildQuickSwitcherItems,
  computeMoodboardPositions,
  filterQuickSwitcherItems,
  formatRenameTemplate,
} from './assetHelpers';

describe('assetHelpers', () => {
  it('formats batch rename templates with tokens', () => {
    const out = formatRenameTemplate(
      '{category}_{title}_{seq}_{date}.{ext}',
      { title: 'Banner', category: 'UI', fileMeta: { ext: 'png' } },
      2,
      1,
      3,
      '2027-01-01',
    );
    expect(out).toBe('UI_Banner_003_2027-01-01.png');
  });

  it('computes non-overlapping moodboard grid slots', () => {
    const slots = computeMoodboardPositions(
      { x: 100, y: 50 },
      [
        { kind: 'asset', fileMeta: { ext: 'png', aspectRatio: 16 / 9 } },
        { kind: 'asset', fileMeta: { ext: 'png', aspectRatio: 3 / 4 } },
        { kind: 'palette' },
      ],
      { columns: 2, cellWidth: 200, gap: 20 },
    );
    expect(slots).toHaveLength(3);
    expect(slots[0]!.x).toBe(100);
    expect(slots[1]!.x).toBe(320);
    // Third item should be placed under the shorter column (column 0)
    expect(slots[2]!.x).toBe(100);
    expect(slots[2]!.y).toBeGreaterThan(slots[0]!.y + slots[0]!.height);
  });

  it('builds and filters quick switcher items', () => {
    const items = buildQuickSwitcherItems({
      folders: [{ folder: { id: 'f1', parentId: null, name: 'UI参考', order: 0 }, breadcrumb: 'UI参考' }],
      smartFolders: [{ id: 's1', name: '高分图', filter: {}, count: 12 }],
      tags: [{ key: '极简', count: 5 }],
      tagGroups: [{ id: 'g1', name: '风格', order: 0, tags: ['极简'] }],
      vaults: [{ id: 'v1', name: '主库', entryCount: 100 }],
    });
    expect(filterQuickSwitcherItems(items, '高分')[0]?.id).toBe('smart:s1');
    expect(filterQuickSwitcherItems(items, 'UI')[0]?.id).toBe('folder:f1');
    expect(filterQuickSwitcherItems(items, '回收站')[0]?.id).toBe('inbox:trashed');
    expect(filterQuickSwitcherItems(items, '主库')[0]?.id).toBe('vault:v1');
  });
});
