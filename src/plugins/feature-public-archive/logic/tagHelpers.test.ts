import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildTagColorMap,
  computeSelectionTagSummary,
  filterAndSortTags,
  getRecentTags,
  recordRecentTags,
} from './tagHelpers';

describe('tagHelpers', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('builds a tag color map from tag groups', () => {
    const map = buildTagColorMap([
      { id: 'g1', name: '风格', color: '#3b82f6', order: 0, tags: ['极简', '赛博'] },
      { id: 'g2', name: '无色', color: null, order: 1, tags: ['未染色'] },
    ]);
    expect(map.get('极简')).toBe('#3b82f6');
    expect(map.get('赛博')).toBe('#3b82f6');
    expect(map.has('未染色')).toBe(false);
  });

  it('records and caps recent tags in order', () => {
    recordRecentTags(['A', 'B', 'C']);
    recordRecentTags(['B', 'D']);
    expect(getRecentTags()).toEqual(['B', 'D', 'A', 'C']);
    recordRecentTags(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12', 't13']);
    expect(getRecentTags()).toHaveLength(12);
    expect(getRecentTags()[0]).toBe('t1');
  });

  it('filters and sorts tags by count or name', () => {
    const tags = [
      { key: '海报', count: 3 },
      { key: 'UI', count: 10 },
      { key: '插画', count: 5 },
    ];
    expect(filterAndSortTags(tags, { sortBy: 'count' }).map((t) => t.key)).toEqual(['UI', '插画', '海报']);
    expect(filterAndSortTags(tags, { sortBy: 'name' }).map((t) => t.key)).toEqual(['插画', '海报', 'UI']);
    expect(filterAndSortTags(tags, { search: 'u' }).map((t) => t.key)).toEqual(['UI']);
  });

  it('computes common and partial tags across multi-selection', () => {
    const summary = computeSelectionTagSummary([
      { tags: ['共有', 'A'] },
      { tags: ['共有', 'A', 'B'] },
      { tags: ['共有', 'C'] },
    ]);
    expect(summary.common).toEqual(['共有']);
    expect(summary.partial).toEqual([
      { tag: 'A', count: 2 },
      { tag: 'B', count: 1 },
      { tag: 'C', count: 1 },
    ]);
  });
});
