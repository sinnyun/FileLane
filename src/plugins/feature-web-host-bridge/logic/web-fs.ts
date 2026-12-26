import type { ArchiveEntry, CanvasItemKind } from '@shared/domain';
import type { WebDirectoryPickerResult, WebIndexEntry } from '../types';

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'svg',
  'avif',
  'ico',
  'tif',
  'tiff',
]);

const ARCHIVE_EXTENSIONS = new Set(['zip', 'cbz', 'rar', '7z', 'tar', 'gz']);

const NOTE_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'csv', 'log']);

const IGNORED_ENTRY_NAMES = new Set([
  '.lane',
  '.git',
  'node_modules',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
]);

export function isIgnoredEntryName(name: string): boolean {
  return IGNORED_ENTRY_NAMES.has(name);
}

function getExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) {
    return '';
  }
  return filename.slice(dot + 1).toLowerCase();
}

export function inferItemKind(filename: string, isDir: boolean): CanvasItemKind {
  if (isDir) {
    return 'folder';
  }
  const ext = getExtension(filename);
  if (IMAGE_EXTENSIONS.has(ext)) {
    return 'image';
  }
  if (ARCHIVE_EXTENSIONS.has(ext)) {
    return 'archive';
  }
  if (NOTE_EXTENSIONS.has(ext)) {
    return 'note';
  }
  return 'file';
}

export function inferMimeType(filename: string, fileType?: string): string | null {
  if (fileType && fileType.trim().length > 0) {
    return fileType;
  }
  const ext = getExtension(filename);
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'svg':
      return 'image/svg+xml';
    case 'pdf':
      return 'application/pdf';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    case 'txt':
      return 'text/plain';
    case 'json':
      return 'application/json';
    case 'zip':
    case 'cbz':
      return 'application/zip';
    default:
      return null;
  }
}

interface FsDirectoryHandleLike {
  name: string;
  entries: () => AsyncIterableIterator<[string, FsHandleLike]>;
}

interface FsFileHandleLike {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
}

type FsHandleLike =
  | FsFileHandleLike
  | (FsDirectoryHandleLike & { kind: 'directory' });

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: { mode?: 'read' }) => Promise<FsDirectoryHandleLike>;
}

function createObjectUrlSafe(blob: Blob): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  try {
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/**
 * Generates a downscaled thumbnail blob URL for a local browser File on demand
 * (avoiding eager full-resolution decoding of hundreds of images during import).
 */
export async function generateWebThumbnailUrl(
  file: File,
  maxDim = 180,
): Promise<string | null> {
  if (file.type === 'image/svg+xml' || maxDim <= 0) {
    return createObjectUrlSafe(file);
  }
  if (typeof createImageBitmap !== 'function') {
    return createObjectUrlSafe(file);
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const longest = Math.max(bitmap.width, bitmap.height, 1);
      if (longest <= maxDim) {
        return createObjectUrlSafe(file);
      }
      const scale = maxDim / longest;
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));
      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(targetW, targetH);
        const ctx2d = canvas.getContext('2d');
        if (ctx2d) {
          ctx2d.drawImage(bitmap, 0, 0, targetW, targetH);
          const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.78 });
          return createObjectUrlSafe(blob);
        }
      }
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx2d = canvas.getContext('2d');
        if (ctx2d) {
          ctx2d.drawImage(bitmap, 0, 0, targetW, targetH);
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, 'image/webp', 0.78),
          );
          if (blob) {
            return createObjectUrlSafe(blob);
          }
        }
      }
    } finally {
      bitmap.close();
    }
  } catch {
    // Fall back to direct object URL when createImageBitmap fails (e.g. unsupported format).
  }
  return createObjectUrlSafe(file);
}

function makeEntryId(path: string, index: number): string {
  return `web:${index}:${path}`;
}

async function collectFromDirectoryHandle(
  handle: FsDirectoryHandleLike,
  prefix: string,
  out: WebIndexEntry[],
  maxEntries: number,
): Promise<void> {
  if (out.length >= maxEntries) {
    return;
  }
  for await (const [name, child] of handle.entries()) {
    if (out.length >= maxEntries) {
      return;
    }
    if (isIgnoredEntryName(name)) {
      continue;
    }
    const childPath = prefix ? `${prefix}/${name}` : name;
    if (child.kind === 'directory') {
      out.push({
        id: makeEntryId(childPath, out.length),
        path: childPath,
        name,
        kind: 'folder',
        size: 0,
        mtimeMs: Date.now(),
        mimeType: null,
        previewUrl: null,
        file: null,
      });
      await collectFromDirectoryHandle(child, childPath, out, maxEntries);
    } else {
      const kind = inferItemKind(name, false);
      const mimeType = inferMimeType(name);
      // Avoid calling `await child.getFile()` during scan (700+ serial FS IPC calls).
      // Keep the lightweight handle and materialize File bytes lazily only when
      // a thumbnail or QuickLook preview is actually requested for this entry.
      out.push({
        id: makeEntryId(childPath, out.length),
        path: childPath,
        name,
        kind,
        size: 0,
        mtimeMs: 0,
        mimeType,
        previewUrl: null,
        file: null,
        fileHandle: kind === 'image' ? child : null,
      });
    }
  }
}

function pickWithFileInput(): Promise<WebDirectoryPickerResult | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.style.display = 'none';

    let settled = false;
    const finish = (result: WebDirectoryPickerResult | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      input.remove();
      resolve(result);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      if (files.length === 0) {
        finish(null);
        return;
      }
      const firstRel = files[0]?.webkitRelativePath || '';
      const rootName = firstRel.split('/')[0] || 'local-folder';
      const seenFolders = new Set<string>();
      const entries: WebIndexEntry[] = [];

      for (const file of files) {
        const rel = file.webkitRelativePath || `${rootName}/${file.name}`;
        const parts = rel.split('/').filter(Boolean);
        if (parts.some((part, idx) => idx > 0 && isIgnoredEntryName(part))) {
          continue;
        }
        let acc = '';
        for (let i = 0; i < parts.length - 1; i += 1) {
          acc = acc ? `${acc}/${parts[i]}` : parts[i]!;
          if (i > 0 && !seenFolders.has(acc)) {
            seenFolders.add(acc);
            entries.push({
              id: makeEntryId(acc, entries.length),
              path: acc,
              name: parts[i]!,
              kind: 'folder',
              size: 0,
              mtimeMs: file.lastModified,
              mimeType: null,
              previewUrl: null,
              file: null,
            });
          }
        }
        const kind = inferItemKind(file.name, false);
        const mimeType = inferMimeType(file.name, file.type);
        entries.push({
          id: makeEntryId(rel, entries.length),
          path: rel,
          name: file.name,
          kind,
          size: file.size,
          mtimeMs: file.lastModified,
          mimeType,
          previewUrl: null,
          file: kind === 'image' ? file : null,
        });
      }

      finish({ rootName, entries });
    });

    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * Opens a real local directory in pure browser mode. Uses the native
 * File System Access API (`showDirectoryPicker`) when available, falling back
 * to `<input type="file" webkitdirectory>` otherwise.
 */
export async function pickLocalDirectory(maxEntries = 5000): Promise<WebDirectoryPickerResult | null> {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as WindowWithDirectoryPicker;
  if (typeof win.showDirectoryPicker === 'function') {
    try {
      const handle = await win.showDirectoryPicker({ mode: 'read' });
      const entries: WebIndexEntry[] = [];
      await collectFromDirectoryHandle(handle, handle.name, entries, maxEntries);
      return { rootName: handle.name, entries };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      // Fall back to webkitdirectory input if showDirectoryPicker fails.
    }
  }
  return pickWithFileInput();
}

/**
 * Builds deterministic virtual entries when scanning a path string in browser
 * mode without picking a local directory handle.
 */
export function buildSimulatedDirectoryEntries(rootPath: string): WebIndexEntry[] {
  const cleanRoot = rootPath.replace(/[\\/]+$/, '') || 'workspace';
  const sep = cleanRoot.includes('\\') ? '\\' : '/';
  const now = Date.now();
  const sampleSpecs: Array<{ name: string; kind: CanvasItemKind; size: number; mimeType: string | null }> = [
    { name: '01-主视觉', kind: 'folder', size: 0, mimeType: null },
    { name: '02-素材资料', kind: 'folder', size: 0, mimeType: null },
    { name: '主视觉-定稿.png', kind: 'image', size: 2_480_000, mimeType: 'image/png' },
    { name: '宣传海报-预览.jpg', kind: 'image', size: 1_120_000, mimeType: 'image/jpeg' },
    { name: '项目需求说明.md', kind: 'note', size: 8_420, mimeType: 'text/markdown' },
    { name: '设计源文件.psd', kind: 'file', size: 48_500_000, mimeType: 'image/vnd.adobe.photoshop' },
    { name: '参考图打包.zip', kind: 'archive', size: 16_200_000, mimeType: 'application/zip' },
  ];

  return sampleSpecs.map((spec, index) => {
    const fullPath = `${cleanRoot}${sep}${spec.name}`;
    return {
      id: makeEntryId(fullPath, index),
      path: fullPath,
      name: spec.name,
      kind: spec.kind,
      size: spec.size,
      mtimeMs: now - index * 60_000,
      mimeType: spec.mimeType,
      previewUrl: null,
    };
  });
}

export function buildSimulatedArchiveEntries(archivePath: string): ArchiveEntry[] {
  const baseName = archivePath.split(/[\\/]/).filter(Boolean).pop() || 'archive.zip';
  const stem = baseName.replace(/\.[^.]+$/, '');
  return [
    { entryPath: `${stem}/page-01.png`, name: 'page-01.png', size: 420_000, isDir: false, isImage: true, mimeType: 'image/png' },
    { entryPath: `${stem}/page-02.png`, name: 'page-02.png', size: 390_000, isDir: false, isImage: true, mimeType: 'image/png' },
    { entryPath: `${stem}/page-03.jpg`, name: 'page-03.jpg', size: 310_000, isDir: false, isImage: true, mimeType: 'image/jpeg' },
  ];
}
