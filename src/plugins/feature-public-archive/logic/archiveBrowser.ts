import {
  CATEGORY_LABELS,
  getFileExtension,
  matchQuery,
  resolveMediaFormat,
  tryParseQueryExpression,
  type FileBrowserItem,
} from '@core/file-browser';
import type { PublicArchiveEntry } from '@shared/domain';

export const LIBRARY = '资料库';
export const ALL = '全部素材';
export const TYPES = [
  '平面设计',
  '3D 模型与工程',
  'PDF',
  '图片',
  '视频',
  '音频',
  '文档',
  '压缩包',
  '配色方案',
  '其他',
];
const modelProjects = new Set([
  'blend',
  'c4d',
  'max',
  'ma',
  'mb',
  '3ds',
  'skp',
  'abc',
  'usd',
  'usda',
  'usdc',
  'usdz',
  'dae',
  'ply',
  '3dm',
  'step',
  'stp',
  'dwg',
  'dxf',
  '3mf',
  'hip',
  'zpr',
  'ztl',
  'spp',
]);
const designs = new Set(['afdesign', 'afphoto', 'afpub', 'clip', 'procreate', 'xcf', 'kra', 'svg']);

export function archiveItem(entry: PublicArchiveEntry): FileBrowserItem {
  const path = entry.sourcePath ?? '';
  const isDir = entry.fileMeta?.isDirectory === true;
  const ext = isDir ? '' : getFileExtension(path);
  const format = resolveMediaFormat(path);
  const category =
    modelProjects.has(ext) || designs.has(ext) ? 'design' : (format?.category ?? 'other');
  const name =
    ext && !entry.title.toLowerCase().endsWith('.' + ext) ? entry.title + '.' + ext : entry.title;
  const relPath =
    entry.collection && entry.collectionPath !== undefined
      ? [entry.collection, entry.collectionPath].filter(Boolean).join('/')
      : name;
  return {
    id: entry.id,
    name,
    path,
    relPath,
    ext,
    category: isDir ? 'folder' : category,
    isDir,
    tags: entry.tags,
    size: entry.fileMeta?.sizeBytes ?? 0,
    mtimeMs: entry.fileMeta?.mtimeMs ?? (Date.parse(entry.updatedAt) || 0),
    previewRevision: entry.updatedAt,
    badge:
      entry.kind === 'palette'
        ? '配色'
        : entry.kind === 'template'
          ? ext === 'tdraw' ? 'TraceDraw 模板' : 'CDR 模板'
          : ext.toUpperCase(),
    folderDisplayPath: entry.collection
      ? relPath.slice(0, relPath.lastIndexOf('/'))
      : entry.category || '未分组',
    raw: entry,
  };
}

export function assetType(item: FileBrowserItem) {
  if (item.isDir) return '文件夹';
  if ((item.raw as PublicArchiveEntry).kind === 'palette') return '配色方案';
  if (item.ext === 'pdf') return 'PDF';
  if (modelProjects.has(item.ext) || resolveMediaFormat(item.path)?.kind === 'model')
    return '3D 模型与工程';
  if (item.category === 'design') return '平面设计';
  return item.category === 'code' ? '其他' : CATEGORY_LABELS[item.category];
}

export interface ArchiveFilter {
  directory: string;
  type: string;
  group: string | null;
  tag: string;
  ext: string;
  query: string;
}

export function archiveListing(files: FileBrowserItem[], filter: ArchiveFilter) {
  const { directory, type, group, tag, ext, query } = filter;
  const { expression, error } = tryParseQueryExpression(query);
  const prefix = directory.split('/').slice(1).join('/');
  const folders = new Map<string, FileBrowserItem>();
  const items: FileBrowserItem[] = [];
  for (const item of files) {
    const entry = item.raw as PublicArchiveEntry;
    const rel = item.relPath!;
    if (directory && (!entry.collection || (prefix && !rel.startsWith(prefix + '/')))) continue;
    if (
      (group !== null && entry.category !== group) ||
      (tag && !entry.tags.includes(tag)) ||
      (type && assetType(item) !== type) ||
      (ext && item.ext !== ext)
    )
      continue;
    if (
      !matchQuery(expression, {
        filename: item.name,
        folder_path: rel,
        tags: entry.tags,
        description: entry.note ?? '',
        metadata_text: [
          assetType(item),
          item.ext,
          entry.category,
          entry.originProject,
          entry.note,
          rel,
          ...(entry.paletteColors ?? []),
          ...(entry.templateSlots?.map((slot) => slot.key) ?? []),
        ].join(' '),
      })
    )
      continue;
    // Filters search the entire selected branch, including nested plans and photos.
    if (directory && !query.trim() && !type && !ext && !tag && group === null) {
      const rest = rel.slice(prefix ? prefix.length + 1 : 0);
      const slash = rest.indexOf('/');
      if (slash !== -1) {
        const name = rest.slice(0, slash);
        const target = directory + '/' + name;
        const prev = folders.get(target);
        const path = item.path.slice(0, -(rest.length - name.length));
        folders.set(target, {
          id: 'folder:' + target,
          name,
          path,
          relPath: target,
          ext: '',
          category: 'folder',
          isDir: true,
          itemCount: (prev?.itemCount ?? 0) + (item.isDir ? 0 : 1),
          size: (prev?.size ?? 0) + item.size,
          mtimeMs: Math.max(prev?.mtimeMs ?? 0, item.mtimeMs),
        });
        continue;
      }
    }
    if (item.isDir && entry.collection) {
      const target = LIBRARY + '/' + rel;
      folders.set(target, {
        ...item,
        id: 'folder:' + target,
        name: rel.split('/').at(-1)!,
        relPath: target,
        itemCount: 0,
        raw: undefined,
      });
    } else items.push(item);
  }
  return { items: [...folders.values(), ...items], error };
}

export function entryIdsFor(items: FileBrowserItem[], files: FileBrowserItem[]) {
  const ids = new Set(items.filter((i) => !i.isDir).map((i) => i.id));
  const dirs = items.filter((i) => i.isDir).map((i) => i.relPath!.slice(LIBRARY.length + 1));
  if (dirs.length)
    for (const file of files) {
      if (
        (file.raw as PublicArchiveEntry).collection &&
        dirs.some((dir) => file.relPath === dir || file.relPath?.startsWith(dir + '/'))
      )
        ids.add(file.id);
    }
  return [...ids];
}
