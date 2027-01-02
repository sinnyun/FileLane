import { isDiskEntry } from '@shared/diskEntry';
import type { CanvasItem } from '@shared/domain';
import {
  defaultNormalizePath,
  getFileExtension,
  mediaCategoryOf,
  type FileBrowserItem,
} from '../file-browser';
import type { FileContextMenuRequest } from '../file-tools/FileContextMenu';
import { toPhysicalScreenPos } from '../file-tools/nativeMenu';
import type { OpenContextMenuState } from '../services/ui.service';
import { getParentPath, getPathBaseName } from './projectStore';

function diskItem(item: CanvasItem): FileBrowserItem | null {
  if (!isDiskEntry(item)) return null;
  const path = item.sourcePath;
  const name = getPathBaseName(path);
  const isDir = item.kind === 'folder';
  const ext = isDir ? '' : getFileExtension(name);
  return {
    id: item.id,
    name,
    path,
    isDir,
    ext,
    category: isDir ? 'folder' : mediaCategoryOf(ext),
    size: Number(item.metadata.size ?? 0),
    mtimeMs: Number(item.metadata.mtimeMs ?? 0),
  };
}

/** Resolve the same complete, distinct physical selection for toolbar and file
 * menu. A missing/virtual node invalidates the whole selection, not just itself. */
export function canvasFileSelection(targets: readonly (CanvasItem | undefined)[]): FileBrowserItem[] | null {
  const paths = new Map<string, FileBrowserItem>();
  for (const target of targets) {
    const entry = target && diskItem(target);
    if (!entry) return null;
    const key = defaultNormalizePath(entry.path);
    if (!paths.has(key)) paths.set(key, entry);
  }
  return [...paths.values()];
}

// Never silently operate on just the physical subset of a mixed selection.
export function fileRequest(
  menu: OpenContextMenuState,
  nodes: readonly CanvasItem[],
  rootPath: string | null | undefined,
  owner?: CanvasItem,
) {
  const folder = menu.folderTarget;
  const targets = folder?.items ?? nodes;
  if (!folder && (!targets.length || targets.length !== menu.targetIds.length)) return null;
  if (folder && (!owner || owner.metadata.diskMissing || (!targets.length && !isDiskEntry(owner))))
    return null;
  const items = canvasFileSelection(targets);
  if (!items) return null;
  const parents = new Set<string>();
  const root = rootPath && defaultNormalizePath(rootPath);
  let protectTarget = false;
  let readOnly = owner?.metadata.locked === true;
  if (targets.some(target => target.metadata.locked)) readOnly = true;
  for (const entry of items) {
    const key = defaultNormalizePath(entry.path);
    const parent = getParentPath(entry.path);
    if (!parent || (root && (key === root || root.startsWith(key + '/')))) protectTarget = true;
    if (parent) parents.add(parent);
  }
  const currentPath = items.length
    ? parents.size === 1
      ? [...parents][0]!
      : ''
    : (folder?.path ?? '');
  if (!items.length && !currentPath) return null;
  const request: FileContextMenuRequest = {
    classic: menu.shiftKey,
    x: menu.x,
    y: menu.y,
    ...toPhysicalScreenPos({
      clientX: menu.x,
      clientY: menu.y,
      screenX: menu.screenX ?? 0,
      screenY: menu.screenY ?? 0,
    }),
    items,
    selectionCount:targets.length,
    targetKind: items.length ? 'items' : 'background',
    currentPath,
  };
  request.refreshPaths = [
    ...parents,
    ...items.filter((i) => i.isDir).map((i) => i.path),
    ...(folder ? [folder.path, owner?.sourcePath ?? ''].filter(Boolean) : []),
  ];
  return { request, readOnly, protectTarget };
}
