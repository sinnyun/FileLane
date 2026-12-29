import type { CanvasItem } from '@shared/domain';
import {
  collator,
  defaultNormalizePath,
  getFileExtension,
  groupItemsByCategory,
  groupItemsByNameInitial,
  groupItemsByTime,
  mediaCategoryOf,
  type FileBrowserSortDir,
  type FileBrowserSortField,
  type MediaCategory,
} from '@core/file-browser';

export type FolderGroupBy = 'none' | 'folder' | 'type' | 'time' | 'name';
export type FolderSortField = FileBrowserSortField;
export type FolderSortDir = FileBrowserSortDir;

export const FOLDER_GROUP_BY_KEY = 'groupBy';
export const FOLDER_SORT_BY_KEY = 'sortBy';
export const FOLDER_SORT_DIR_KEY = 'sortDir';

export const DEFAULT_FOLDER_GROUP_BY: FolderGroupBy = 'none';
export const DEFAULT_FOLDER_SORT_BY: FolderSortField = 'name';
export const DEFAULT_FOLDER_SORT_DIR: FolderSortDir = 'asc';

export const FOLDER_GROUP_OPTIONS: readonly FolderGroupBy[] = [
  'none',
  'folder',
  'type',
  'time',
  'name',
];

export const FOLDER_GROUP_LABELS: Readonly<Record<FolderGroupBy, string>> = {
  none: '不分组',
  folder: '按文件夹分组',
  type: '按类型分组',
  time: '按时间分组',
  name: '按名称分组',
};

export const FOLDER_SORT_OPTIONS: readonly FolderSortField[] = [
  'name',
  'mtime',
  'type',
  'size',
];

export const FOLDER_SORT_LABELS: Readonly<Record<FolderSortField, string>> = {
  name: '名称',
  mtime: '时间',
  type: '类型',
  size: '大小',
};

export interface FolderItemGroup {
  readonly key: string;
  readonly title: string;
  readonly items: readonly CanvasItem[];
  readonly totalBytes: number;
}

export function isFolderGroupBy(value: unknown): value is FolderGroupBy {
  return (
    value === 'none' ||
    value === 'folder' ||
    value === 'type' ||
    value === 'time' ||
    value === 'name'
  );
}

export function isFolderSortField(value: unknown): value is FolderSortField {
  return value === 'name' || value === 'mtime' || value === 'type' || value === 'size';
}

export function isFolderSortDir(value: unknown): value is FolderSortDir {
  return value === 'asc' || value === 'desc';
}

export function readFolderGroupBy(metadata: CanvasItem['metadata']): FolderGroupBy {
  const raw = metadata[FOLDER_GROUP_BY_KEY];
  return isFolderGroupBy(raw) ? raw : DEFAULT_FOLDER_GROUP_BY;
}

export function readFolderSortBy(metadata: CanvasItem['metadata']): FolderSortField {
  const raw = metadata[FOLDER_SORT_BY_KEY];
  return isFolderSortField(raw) ? raw : DEFAULT_FOLDER_SORT_BY;
}

export function readFolderSortDir(metadata: CanvasItem['metadata']): FolderSortDir {
  const raw = metadata[FOLDER_SORT_DIR_KEY];
  return isFolderSortDir(raw) ? raw : DEFAULT_FOLDER_SORT_DIR;
}

export function hasExplicitFolderSort(metadata: CanvasItem['metadata']): boolean {
  return (
    isFolderSortField(metadata[FOLDER_SORT_BY_KEY]) ||
    isFolderSortDir(metadata[FOLDER_SORT_DIR_KEY])
  );
}

export function isFolderEntryItem(item: Pick<CanvasItem, 'kind'>): boolean {
  return item.kind === 'folder' || item.kind === 'group';
}

export function getFolderItemSize(item: Pick<CanvasItem, 'kind' | 'metadata'>): number {
  if (isFolderEntryItem(item)) return 0;
  const size = item.metadata.size;
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 0;
}

export function getFolderItemMtimeMs(item: Pick<CanvasItem, 'metadata'>): number {
  const mtimeMs = item.metadata.mtimeMs;
  return typeof mtimeMs === 'number' && Number.isFinite(mtimeMs) && mtimeMs > 0 ? mtimeMs : 0;
}

export function getFolderItemExt(item: Pick<CanvasItem, 'kind' | 'title' | 'sourcePath'>): string {
  if (isFolderEntryItem(item)) return '';
  return getFileExtension(item.title || item.sourcePath || '');
}

export function getFolderItemCategory(
  item: Pick<CanvasItem, 'kind' | 'title' | 'sourcePath'>,
): MediaCategory | 'folder' {
  if (isFolderEntryItem(item)) return 'folder';
  const fromName = mediaCategoryOf(item.title || item.sourcePath || '');
  if (fromName !== 'other') return fromName;
  if (item.kind === 'image') return 'image';
  if (item.kind === 'archive') return 'archive';
  if (item.kind === 'note') return 'document';
  return 'other';
}

export function resolveItemFolderDisplayPath(
  item: Pick<CanvasItem, 'sourcePath' | 'metadata'>,
  rootPath?: string | null,
): string {
  const explicit = item.metadata.folderDisplayPath;
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit;
  }
  if (!rootPath || !item.sourcePath) {
    return '根目录';
  }
  const normalizedRoot = defaultNormalizePath(rootPath);
  const rawItem = item.sourcePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedItem = rawItem.toLowerCase();
  const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`;
  if (!normalizedItem.startsWith(prefix)) {
    return '根目录';
  }
  const relative = rawItem.slice(prefix.length);
  const lastSlash = relative.lastIndexOf('/');
  return lastSlash > 0 ? relative.slice(0, lastSlash) : '根目录';
}

export function compareFolderItems(
  a: CanvasItem,
  b: CanvasItem,
  sortBy: FolderSortField,
  sortDir: FolderSortDir,
): number {
  const aDir = isFolderEntryItem(a);
  const bDir = isFolderEntryItem(b);
  if (aDir !== bDir) {
    return aDir ? -1 : 1;
  }
  const factor = sortDir === 'asc' ? 1 : -1;
  const nameCmp = collator.compare(a.title, b.title);
  let cmp = 0;
  if (sortBy === 'size') {
    cmp = getFolderItemSize(a) - getFolderItemSize(b);
  } else if (sortBy === 'mtime') {
    cmp = getFolderItemMtimeMs(a) - getFolderItemMtimeMs(b);
  } else if (sortBy === 'type') {
    cmp =
      getFolderItemCategory(a).localeCompare(getFolderItemCategory(b)) ||
      getFolderItemExt(a).localeCompare(getFolderItemExt(b));
  } else {
    cmp = nameCmp;
  }
  return factor * cmp || nameCmp;
}

export function sortFolderItems(
  items: readonly CanvasItem[],
  sortBy: FolderSortField,
  sortDir: FolderSortDir,
): CanvasItem[] {
  return [...items].sort((a, b) => compareFolderItems(a, b, sortBy, sortDir));
}

function sumItemBytes(items: readonly CanvasItem[]): number {
  let total = 0;
  for (const item of items) {
    total += getFolderItemSize(item);
  }
  return total;
}

export function groupFolderItems(
  items: readonly CanvasItem[],
  groupBy: FolderGroupBy,
  rootPath?: string | null,
  now: Date = new Date(),
): FolderItemGroup[] {
  if (items.length === 0) return [];
  if (groupBy === 'none') {
    return [
      {
        key: '__all__',
        title: '',
        items: [...items],
        totalBytes: sumItemBytes(items),
      },
    ];
  }
  if (groupBy === 'time') {
    return groupItemsByTime(items, getFolderItemMtimeMs, now).map((bucket) => ({
      key: bucket.key,
      title: bucket.title,
      items: bucket.items,
      totalBytes: sumItemBytes(bucket.items),
    }));
  }
  if (groupBy === 'type') {
    return groupItemsByCategory(items, getFolderItemCategory).map((bucket) => ({
      key: bucket.key,
      title: bucket.title,
      items: bucket.items,
      totalBytes: sumItemBytes(bucket.items),
    }));
  }
  if (groupBy === 'name') {
    return groupItemsByNameInitial(items, (item) => item.title).map((bucket) => ({
      key: bucket.key,
      title: bucket.title,
      items: bucket.items,
      totalBytes: sumItemBytes(bucket.items),
    }));
  }
  const byFolder = new Map<string, CanvasItem[]>();
  for (const item of items) {
    const label = resolveItemFolderDisplayPath(item, rootPath);
    const existing = byFolder.get(label);
    if (existing) existing.push(item);
    else byFolder.set(label, [item]);
  }
  return Array.from(byFolder.entries()).map(([label, list]) => ({
    key: `folder:${label}`,
    title: label,
    items: list,
    totalBytes: sumItemBytes(list),
  }));
}
