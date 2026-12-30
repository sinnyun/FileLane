import type { CanvasItemKind, FsChangeEvent, IndexedEntrySummary } from '@shared/domain';
import type { FolderListingEntry } from './folderListing';

const ROOT_LABEL = '\u6839\u76ee\u5f55';

export function normalizeFsPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function parentFsPath(raw: string): string {
  const norm = normalizeFsPath(raw);
  const slash = norm.lastIndexOf('/');
  return slash > 0 ? norm.slice(0, slash) : '';
}

function childSortRank(kind: CanvasItemKind): number {
  switch (kind) {
    case 'folder':
    case 'group':
      return 0;
    case 'image':
      return 1;
    case 'note':
      return 2;
    case 'archive':
      return 3;
    case 'file':
      return 4;
  }
}

function compareEntries(a: IndexedEntrySummary, b: IndexedEntrySummary): number {
  const rankDiff = childSortRank(a.kind) - childSortRank(b.kind);
  if (rankDiff !== 0) {
    return rankDiff;
  }
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
}

function isSameEntry(a: FolderListingEntry, b: FolderListingEntry): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.path === b.path &&
    a.kind === b.kind &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.mimeType === b.mimeType &&
    a.folderDisplayPath === b.folderDisplayPath
  );
}

/**
 * Reuses existing entry object references for unchanged items when merging a
 * background directory refresh, avoiding unnecessary child re-renders.
 */
export function mergePreservingEntries(
  previous: readonly FolderListingEntry[],
  incoming: readonly FolderListingEntry[],
): FolderListingEntry[] {
  if (previous.length === 0) {
    return [...incoming];
  }
  const prevById = new Map<string, FolderListingEntry>();
  for (const entry of previous) {
    prevById.set(entry.id, entry);
  }
  let changed = previous.length !== incoming.length;
  const merged = incoming.map((entry, idx) => {
    const prev = prevById.get(entry.id);
    if (prev && isSameEntry(prev, entry)) {
      if (!changed && previous[idx] !== prev) {
        changed = true;
      }
      return prev;
    }
    changed = true;
    return entry;
  });
  return changed ? merged : (previous as FolderListingEntry[]);
}

export interface FolderIncrementalInput {
  entries: readonly FolderListingEntry[];
  totalCount: number;
  recursiveCount: number;
}

export interface FolderIncrementalResult {
  changed: boolean;
  needsSilentReload: boolean;
  entries: FolderListingEntry[];
  totalCount: number;
  recursiveCount: number;
  updatedImageEntries: IndexedEntrySummary[];
}

/**
 * Applies a live `fs:items-changed` batch incrementally to a folder's loaded
 * entries without wiping the list or re-fetching unchanged siblings.
 */
export function applyIncrementalFolderChanges(
  current: FolderIncrementalInput,
  activeBrowsePath: string,
  folderGrouped: boolean,
  changes: readonly FsChangeEvent[],
): FolderIncrementalResult {
  const basePath = normalizeFsPath(activeBrowsePath);
  if (!basePath || changes.length === 0) {
    return {
      changed: false,
      needsSilentReload: false,
      entries: current.entries as FolderListingEntry[],
      totalCount: current.totalCount,
      recursiveCount: current.recursiveCount,
      updatedImageEntries: [],
    };
  }
  const subtreePrefix = `${basePath}/`;

  let nextEntries: FolderListingEntry[] | null = null;
  let totalCount = current.totalCount;
  let recursiveCount = current.recursiveCount;
  let needsSilentReload = false;
  const updatedImageEntries: IndexedEntrySummary[] = [];

  const ensureMutable = (): FolderListingEntry[] => {
    if (!nextEntries) {
      nextEntries = [...current.entries];
    }
    return nextEntries;
  };

  const findIndex = (list: readonly FolderListingEntry[], pathNorm: string, id?: string): number => {
    for (let i = 0; i < list.length; i += 1) {
      const candidate = list[i]!;
      if ((id && candidate.id === id) || normalizeFsPath(candidate.path) === pathNorm) {
        return i;
      }
    }
    return -1;
  };

  for (const change of changes) {
    const changePath = normalizeFsPath(change.path);
    const parentPath = parentFsPath(change.path);
    const isDirect = parentPath === basePath;
    const isSubtree = changePath.startsWith(subtreePrefix);

    if (!isDirect && !(folderGrouped && isSubtree)) {
      continue;
    }

    const list: readonly FolderListingEntry[] = nextEntries ?? current.entries;
    const existingIdx = findIndex(list, changePath, change.entry?.id);

    if (change.kind === 'removed') {
      if (existingIdx >= 0) {
        if (folderGrouped && list[existingIdx]?.kind === 'folder') {
          const childPrefix = changePath + '/';
          const remaining = list.filter(e => normalizeFsPath(e.path) !== changePath && !normalizeFsPath(e.path).startsWith(childPrefix));
          const removed = list.length - remaining.length;
          nextEntries = remaining;
          totalCount = Math.max(0, totalCount - removed);
          recursiveCount = Math.max(0, recursiveCount - removed);
          continue;
        }
        const mutable = ensureMutable();
        mutable.splice(existingIdx, 1);
        totalCount = Math.max(0, totalCount - 1);
        recursiveCount = Math.max(0, recursiveCount - 1);
      } else if (isDirect && list.length < totalCount) {
        needsSilentReload = true;
      } else if (folderGrouped && isSubtree) {
        needsSilentReload = true;
      }
      continue;
    }

    const incoming = change.entry;
    if (!incoming) {
      needsSilentReload = true;
      continue;
    }

    if (existingIdx >= 0) {
      const existing = list[existingIdx]!;
      const merged: FolderListingEntry =
        existing.folderDisplayPath !== undefined
          ? { ...incoming, folderDisplayPath: existing.folderDisplayPath }
          : incoming;
      if (!isSameEntry(existing, merged)) {
        const mutable = ensureMutable();
        mutable[existingIdx] = merged;
        if (merged.kind === 'image') {
          updatedImageEntries.push(merged);
        }
      }
      continue;
    }

    // Entry is new to our loaded slice.
    if (folderGrouped) {
      // A moved-in directory can already contain a whole subtree. For an
      // ordinary file, append under its existing group without walking the tree.
      const parent = isDirect ? null : list.find(e => e.kind === 'folder' && normalizeFsPath(e.path) === parentPath);
      if (incoming.kind === 'folder' || (!isDirect && !parent)) {
        needsSilentReload = true;
      } else {
        const parentLabel = parent?.folderDisplayPath;
        const folderDisplayPath = parent ? (!parentLabel || parentLabel === ROOT_LABEL ? parent.name : parentLabel + '/' + parent.name) : ROOT_LABEL;
        ensureMutable().push({ ...incoming, folderDisplayPath });
        totalCount++; recursiveCount++;
        if (incoming.kind === 'image') updatedImageEntries.push(incoming);
      }
      continue;
    }

    if (list.length >= totalCount) {
      // Full directory is already loaded: insert in sorted position with zero IPC.
      const mutable = ensureMutable();
      let insertAt = mutable.length;
      for (let i = 0; i < mutable.length; i += 1) {
        if (compareEntries(incoming, mutable[i]!) < 0) {
          insertAt = i;
          break;
        }
      }
      mutable.splice(insertAt, 0, incoming);
      totalCount += 1;
      recursiveCount += 1;
      if (incoming.kind === 'image') {
        updatedImageEntries.push(incoming);
      }
    } else {
      // Large paginated directory: refresh silently in the background without wiping UI.
      needsSilentReload = true;
    }
  }

  return {
    changed: nextEntries !== null,
    needsSilentReload,
    entries: nextEntries ?? (current.entries as FolderListingEntry[]),
    totalCount,
    recursiveCount,
    updatedImageEntries,
  };
}
