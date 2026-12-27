import type { CanvasItem, Point2D } from '@shared/domain';
import { indexedEntryToPreviewItem } from '../components/nodes/helpers';

function key(path: string) {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

// Resolve against the live graph on release. A panel may show indexed files
// whose parent has never been placed on the canvas.
export function resolveFileSource(
  items: ReadonlyMap<string, CanvasItem>,
  sourceId: string,
  child: CanvasItem,
  drop?: Point2D,
): CanvasItem | undefined {
  if (sourceId) return items.get(sourceId);
  const parent = child.parentGroupId && items.get(child.parentGroupId);
  if (parent && !parent.parentGroupId) return parent;
  const path = child.sourcePath;
  const original = items.get(child.id);
  if (!path) return original;
  const fileKey = key(path);
  let folder: CanvasItem | undefined;
  for (const candidate of items.values()) {
    if (candidate.parentGroupId || !candidate.sourcePath || candidate.metadata.isRef) continue;
    const prefix = key(candidate.sourcePath);
    if (candidate.kind !== 'folder' && candidate.kind !== 'group') continue;
    if (
      fileKey.startsWith(prefix + '/') &&
      (!folder || prefix.length > key(folder.sourcePath!).length)
    ) {
      folder = candidate;
    }
  }
  if (folder) return folder;
  if (original && !original.parentGroupId) return original;
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (slash < 0 || !drop) return undefined;
  const dir = path.slice(0, slash === 0 || (slash === 2 && path[1] === ':') ? slash + 1 : slash);
  const source = indexedEntryToPreviewItem(
    {
      id: 'folder-' + crypto.randomUUID(),
      name: dir.split(/[\\/]/).pop() || dir,
      path: dir,
      kind: 'folder',
      size: 0,
      mtimeMs: 0,
      mimeType: null,
    },
    null,
  );
  source.position = { x: drop.x - source.size.width - 96, y: drop.y };
  return source;
}
