import type { DiskChange } from '@shared/protocol';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import type { StateService, GraphCommit, HistorySlice } from '../services/state.service';

const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const dir = (p: string) => norm(p).split('/').slice(0, -1).join('/');
const leaf = (p: string) => p.split(/[\\/]/).pop() ?? p;

function diskPathMapper(changes: DiskChange[]) {
  const map = new Map(changes.map((c) => [norm(c.from), c.to]));
  return function rewrite(path: string) {
    let key = norm(path);
    while (key) {
      const target = map.get(key);
      if (target !== undefined) return target ? target + path.slice(key.length) : '';
      key = key.slice(0, Math.max(0, key.lastIndexOf('/')));
    }
    return path;
  };
}

// Apply the final mapping simultaneously so swaps never cascade through temporary names.
export function diskPatches(
  items: ReadonlyMap<string, CanvasItem>,
  changes: DiskChange[],
  refresh: string[] = [],
  alreadyRefreshed = false,
): GraphCommit {
  const changed = new Set(changes.map((c) => norm(c.from)));
  const dirs = new Set([...changes.flatMap((c) => [dir(c.from), dir(c.to)]), ...refresh.map(norm)]);
  const rewrite = diskPathMapper(changes);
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
        if (dir(old) !== dir(path) && changed.has(norm(old))) {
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
  const live = state.getState();
  const rewrite = diskPathMapper(changes);
  const root = live.rootPath?.replace(/[\\/]+$/, '');
  const relative = (path: string) => {
    if (!root) return path;
    const next = rewrite(root + '/' + path);
    return next && norm(next).startsWith(norm(root) + '/')
      ? next.slice(root.length + 1).replaceAll('\\', '/')
      : path;
  };
  const edge = (
    e: NonNullable<HistorySlice['intelligence']>['overrides']['confirmedEdges'][number],
  ) => ({
    ...e,
    sourceRelPath: relative(e.sourceRelPath),
    targetRelPath: relative(e.targetRelPath),
  });
  const cache = new Map<HistorySlice['items'], HistorySlice['items']>();
  const rebase = (slice: Partial<HistorySlice>): Partial<HistorySlice> => {
    if (!slice.items) return slice;
    let items = cache.get(slice.items);
    if (!items) {
      const { patches } = diskPatches(slice.items, changes, refresh, alreadyRefreshed);
      const updated = new Map(slice.items);
      for (const patch of patches ?? [])
        updated.set(patch.id, { ...slice.items.get(patch.id)!, ...patch });
      items = patches?.length ? updated : slice.items;
      cache.set(slice.items, items);
    }
    let { objectGraph, intelligence } = slice;
    if (objectGraph) {
      const paths = { ...objectGraph.paths };
      const missing = new Set(objectGraph.missing);
      for (const [id, path] of Object.entries(paths)) {
        if (missing.has(id)) continue;
        const next = rewrite(path);
        if (next === path) continue;
        paths[id] = next || path;
        if (!next) missing.add(id);
        objectGraph = { ...objectGraph, paths, missing: [...missing] };
      }
    }
    if (intelligence && root && changes.length) {
      const overrides = intelligence.overrides;
      const fileMaterials = Object.fromEntries(
        Object.entries(overrides.fileMaterials).map(([p, names]) => [relative(p), names]),
      );
      const updated = {
        ...overrides,
        fileMaterials,
        confirmedEdges: overrides.confirmedEdges.map(edge),
        rejectedEdges: overrides.rejectedEdges.map(edge),
      };
      const expandedFoldKeys = intelligence.expandedFoldKeys?.map(relative);
      const separateMembers = intelligence.separateMembers?.map(relative);
      if (
        JSON.stringify(updated) !== JSON.stringify(overrides) ||
        expandedFoldKeys?.some(
          (path, index) => path !== slice.intelligence?.expandedFoldKeys?.[index],
        ) ||
        separateMembers?.some(
          (path, index) => path !== slice.intelligence?.separateMembers?.[index],
        )
      )
        intelligence = { ...intelligence, overrides: updated, expandedFoldKeys, separateMembers };
    }
    return { items, objectGraph, intelligence, relations: slice.relations };
  };
  // Disk changes already happened. Canvas undo must never point back to the old disk location.
  const history = state.temporal.getState();
  const next = rebase(live);
  if (history.isTracking) history.pause();
  try {
    if (changes.length)
      state.temporal.setState({
        pastStates: history.pastStates.map(rebase),
        futureStates: history.futureStates.map(rebase),
      });
    const graph = diskPatches(live.items, changes, refresh, alreadyRefreshed);
    if (next.objectGraph !== live.objectGraph) graph.objectGraph = next.objectGraph;
    if (graph.patches?.length || graph.objectGraph) state.commitGraph(graph);
    if (next.intelligence !== undefined && next.intelligence !== live.intelligence)
      state.setIntelligenceConfig(next.intelligence);
  } finally {
    if (history.isTracking) history.resume();
  }
}
