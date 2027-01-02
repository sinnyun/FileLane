import type { MediaCategory } from './media-formats';

export const collator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });

export const CATEGORY_LABELS: Readonly<Record<MediaCategory | 'folder', string>> = {
  folder: '文件夹',
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  design: '设计',
  code: '代码',
  archive: '压缩包',
  other: '其他',
};

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function formatFileDate(mtimeMs: number): string {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
    return '';
  }
  const d = new Date(mtimeMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hour = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${min}`;
}

export function formatFileShortDate(mtimeMs: number): string {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
    return '';
  }
  const d = new Date(mtimeMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getFileExtension(nameOrPath: string): string {
  const leaf = nameOrPath.split(/[\\/]/).pop() ?? nameOrPath;
  const dot = leaf.lastIndexOf('.');
  if (dot <= 0 || dot === leaf.length - 1) {
    return '';
  }
  return leaf.slice(dot + 1).toLowerCase();
}

/**
 * Returns the filename stem (without final extension) for inline rename selection.
 */
export function getFileStem(name: string, isDir = false): string {
  if (isDir) {
    return name;
  }
  const dot = name.lastIndexOf('.');
  if (dot <= 0) {
    return name;
  }
  return name.slice(0, dot);
}

export function joinFsPath(parent: string, child: string): string {
  const sep = parent.includes('\\') && !parent.startsWith('/') ? '\\' : '/';
  const trimmedParent = parent.replace(/[\\/]+$/, '');
  const trimmedChild = child.replace(/^[\\/]+/, '');
  if (!trimmedParent) {
    return trimmedChild;
  }
  if (!trimmedChild) {
    return parent;
  }
  const normalizedChild = sep === '\\' ? trimmedChild.replaceAll('/', '\\') : trimmedChild;
  return `${trimmedParent}${sep}${normalizedChild}`;
}

export function getPathLeaf(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '');
  if (!cleaned) {
    return rawPath;
  }
  const idx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
  return idx < 0 ? cleaned : cleaned.slice(idx + 1) || cleaned;
}

export function defaultNormalizePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Inputs are already normalized; a directory called alpha must not match alpha-old. */
export function inNormalizedDirectory(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory + '/');
}
