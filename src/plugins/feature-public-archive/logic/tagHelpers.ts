import type { PublicArchiveEntry, TagGroup } from '@shared/domain';

const RECENT_TAGS_KEY = 'filelane.archive.recentTags.v1';
const MAX_RECENT_TAGS = 12;

export function buildTagColorMap(tagGroups: readonly TagGroup[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const g of tagGroups) {
    if (!g.color) continue;
    for (const t of g.tags) {
      if (!map.has(t)) map.set(t, g.color);
    }
  }
  return map;
}

export function getRecentTags(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_TAGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, MAX_RECENT_TAGS)
      : [];
  } catch {
    return [];
  }
}

export function recordRecentTags(tags: readonly string[]): string[] {
  const cleaned = tags.map((t) => t.trim()).filter(Boolean);
  if (!cleaned.length) return getRecentTags();
  const prev = getRecentTags();
  const next = [...new Set([...cleaned, ...prev])].slice(0, MAX_RECENT_TAGS);
  try {
    localStorage.setItem(RECENT_TAGS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function filterAndSortTags<T extends { key: string; count: number }>(
  tags: readonly T[],
  options: { search?: string; sortBy?: 'count' | 'name' } = {},
): T[] {
  const needle = (options.search ?? '').trim().toLowerCase();
  const filtered = needle
    ? tags.filter((t) => t.key.toLowerCase().includes(needle))
    : [...tags];
  const sortBy = options.sortBy ?? 'count';
  filtered.sort((a, b) => {
    if (sortBy === 'name') return a.key.localeCompare(b.key, 'zh-CN');
    return b.count - a.count || a.key.localeCompare(b.key, 'zh-CN');
  });
  return filtered;
}

export function computeSelectionTagSummary(
  entries: ReadonlyArray<Pick<PublicArchiveEntry, 'tags'>>,
): {
  common: string[];
  partial: Array<{ tag: string; count: number }>;
} {
  if (entries.length === 0) return { common: [], partial: [] };
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const unique = new Set(entry.tags);
    for (const tag of unique) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  const common: string[] = [];
  const partial: Array<{ tag: string; count: number }> = [];
  for (const [tag, count] of counts.entries()) {
    if (count === entries.length) common.push(tag);
    else partial.push({ tag, count });
  }
  common.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  partial.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
  return { common, partial };
}
