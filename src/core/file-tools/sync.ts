import type { DiskChange } from '@shared/protocol';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import type { StateService, GraphCommit } from '../services/state.service';

const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const dir = (p: string) => norm(p).split('/').slice(0, -1).join('/');
const leaf = (p: string) => p.split(/[\\/]/).pop() ?? p;

// Apply the final mapping simultaneously so swaps never cascade through temporary names.
export function diskPatches(
  items: ReadonlyMap<string, CanvasItem>,
  changes: DiskChange[],
  refresh: string[] = [],
  alreadyRefreshed = false,
): GraphCommit {
  const map = new Map(changes.map((c) => [norm(c.from), c.to]));
  const dirs = new Set([...changes.flatMap((c) => [dir(c.from), dir(c.to)]), ...refresh.map(norm)]);
  function rewrite(path: string) {
    let key = norm(path);
    while (key) {
      const target = map.get(key);
      if (target !== undefined) return target ? target + path.slice(key.length) : '';
      key = key.slice(0, Math.max(0, key.lastIndexOf('/')));
    }
    return path;
  }
  const folders = new Map<string, string>();
  for (const item of items.values())
    if (item.kind === 'folder' && item.sourcePath)
      folders.set(norm(rewrite(item.sourcePath)), item.id);
  const patches: NonNullable<GraphCommit['patches']> = [];
  for (const item of items.values()) {
    const old = item.sourcePath ?? '';
    const path = rewrite(old);
    const patch: { id: string } & Partial<CanvasItem> = { id: item.id };
    const metadata = { ...item.metadata };
    if (path !== old) {
      if (path) {
        patch.sourcePath = path;
        if (item.title === leaf(old)) patch.title = leaf(path);
        if (dir(old) !== dir(path) && map.has(norm(old))) {
          if (item.parentGroupId && items.get(item.parentGroupId)?.kind === 'folder')
            patch.parentGroupId = folders.get(dir(path)) ?? null;
          if (metadata.refSourceFolder) metadata.refSourceFolder = folders.get(dir(path)) ?? null;
        }
      } else {
        metadata.diskMissing = true;
      }
      patch.metadata = metadata;
    }
    if (item.kind === 'folder') {
      if ((!alreadyRefreshed && dirs.has(norm(path))) || old !== path) {
        metadata.scanRevision = Number(metadata.scanRevision ?? 0) + 1;
        patch.metadata = metadata;
      }
      if (typeof metadata.workingFiles === 'string') {
        try {
          const entries = JSON.parse(metadata.workingFiles) as IndexedEntrySummary[];
          const next = entries.flatMap((e) => {
            if (!e.path) return [e];
            const dest = rewrite(e.path);
            if (dest === e.path) return [e];
            if (!dest || (old && dir(e.path) === norm(old) && dir(dest) !== norm(path))) return [];
            return [{ ...e, path: dest, name: leaf(dest) }];
          });
          const value = JSON.stringify(next);
          if (value !== metadata.workingFiles) {
            metadata.workingFiles = value;
            patch.metadata = metadata;
          }
        } catch {
          /* Keep unknown metadata intact. */
        }
      }
    }
    if (patch.metadata) patches.push(patch);
  }
  return { patches };
}
export function syncDisk(
  state: StateService,
  changes: DiskChange[],
  refresh: string[] = [],
  alreadyRefreshed = false,
) {
  const graph = diskPatches(state.getState().items, changes, refresh, alreadyRefreshed);
  if (graph.patches?.length) state.commitGraph(graph);
}
