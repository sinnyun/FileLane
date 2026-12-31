import type { PublicArchiveEntry, SmartFolder, TagGroup, VirtualFolder } from '@shared/domain';

export function formatRenameTemplate(
  template: string,
  entry: Pick<PublicArchiveEntry, 'title' | 'category' | 'fileMeta'>,
  index: number,
  startIndex = 1,
  padWidth = 3,
  dateStr = new Date().toISOString().slice(0, 10),
): string {
  const seq = String(startIndex + index).padStart(Math.max(1, Math.min(8, padWidth)), '0');
  const ext = entry.fileMeta?.ext ?? '';
  return template
    .replaceAll('{title}', entry.title)
    .replaceAll('{seq}', seq)
    .replaceAll('{date}', dateStr)
    .replaceAll('{ext}', ext)
    .replaceAll('{category}', entry.category)
    .trim();
}

export interface MoodboardSlot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Compute a clean multi-column moodboard grid layout starting at `origin`.
 * Preserves aspect ratio of each entry while clamping extremes.
 */
export function computeMoodboardPositions(
  origin: { x: number; y: number },
  entries: ReadonlyArray<Pick<PublicArchiveEntry, 'fileMeta' | 'kind'>>,
  options: { columns?: number; cellWidth?: number; gap?: number } = {},
): MoodboardSlot[] {
  if (entries.length === 0) return [];
  const columns = options.columns ?? Math.min(4, Math.max(2, Math.ceil(Math.sqrt(entries.length))));
  const cellWidth = options.cellWidth ?? 240;
  const gap = options.gap ?? 24;
  const colHeights = new Array<number>(columns).fill(origin.y);
  return entries.map((entry) => {
    let bestCol = 0;
    for (let i = 1; i < columns; i++) {
      if (colHeights[i]! < colHeights[bestCol]!) bestCol = i;
    }
    const aspect =
      entry.kind === 'palette'
        ? 1.6
        : Math.max(0.45, Math.min(2.4, entry.fileMeta?.aspectRatio ?? 4 / 3));
    const width = cellWidth;
    const height = Math.round(cellWidth / aspect);
    const x = origin.x + bestCol * (cellWidth + gap);
    const y = colHeights[bestCol]!;
    colHeights[bestCol] = y + height + gap;
    return { x, y, width, height };
  });
}

export interface QuickSwitcherItem {
  id: string;
  kind: 'inbox' | 'folder' | 'smart-folder' | 'tag' | 'tag-group' | 'vault';
  label: string;
  hint?: string;
  keywords: string;
}

export function buildQuickSwitcherItems(input: {
  folders: ReadonlyArray<{ folder: VirtualFolder; breadcrumb: string }>;
  smartFolders: readonly SmartFolder[];
  tags: ReadonlyArray<{ key: string; count: number }>;
  tagGroups: readonly TagGroup[];
  vaults: ReadonlyArray<{ id: string; name: string; entryCount: number }>;
}): QuickSwitcherItem[] {
  const items: QuickSwitcherItem[] = [
    { id: 'inbox:all', kind: 'inbox', label: '全部资产', keywords: 'all 全部' },
    { id: 'inbox:unclassified', kind: 'inbox', label: '未分类', hint: '收件箱', keywords: 'unclassified 未分类 inbox' },
    { id: 'inbox:untagged', kind: 'inbox', label: '未打标签', hint: '收件箱', keywords: 'untagged 未打标签 inbox' },
    { id: 'inbox:offline', kind: 'inbox', label: '离线资产', hint: '状态', keywords: 'offline 离线' },
    { id: 'inbox:missing', kind: 'inbox', label: '缺失待重连', hint: '状态', keywords: 'missing 缺失 断链' },
    { id: 'inbox:trashed', kind: 'inbox', label: '回收站', hint: '收件箱', keywords: 'trash 回收站' },
  ];
  for (const row of input.folders) {
    items.push({
      id: `folder:${row.folder.id}`,
      kind: 'folder',
      label: row.folder.name,
      hint: row.breadcrumb !== row.folder.name ? row.breadcrumb : '虚拟文件夹',
      keywords: `${row.folder.name} ${row.breadcrumb}`,
    });
  }
  for (const sf of input.smartFolders) {
    items.push({
      id: `smart:${sf.id}`,
      kind: 'smart-folder',
      label: sf.name,
      hint: sf.count !== undefined ? `智能文件夹 · ${sf.count}` : '智能文件夹',
      keywords: sf.name,
    });
  }
  for (const tg of input.tagGroups) {
    items.push({
      id: `tag-group:${tg.id}`,
      kind: 'tag-group',
      label: tg.name,
      hint: `标签群组 · ${tg.tags.length}`,
      keywords: `${tg.name} ${tg.tags.join(' ')}`,
    });
  }
  for (const t of input.tags) {
    items.push({
      id: `tag:${t.key}`,
      kind: 'tag',
      label: `#${t.key}`,
      hint: `标签 · ${t.count}`,
      keywords: t.key,
    });
  }
  for (const v of input.vaults) {
    items.push({
      id: `vault:${v.id}`,
      kind: 'vault',
      label: v.name,
      hint: `切换资产库 · ${v.entryCount}`,
      keywords: v.name,
    });
  }
  return items;
}

export function filterQuickSwitcherItems(
  items: readonly QuickSwitcherItem[],
  query: string,
): QuickSwitcherItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items.slice(0, 40);
  return items
    .filter(
      (it) =>
        it.label.toLowerCase().includes(needle) ||
        it.keywords.toLowerCase().includes(needle) ||
        (it.hint?.toLowerCase().includes(needle) ?? false),
    )
    .slice(0, 40);
}
