import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../../services/bridge.service';
import { defaultNormalizePath } from '../../file-browser';

export type FolderListingEntry = IndexedEntrySummary & { folderDisplayPath?: string };

// Project search exclusions must not suppress folders in the actual file browser.
export function listBrowserChildren(
  bridge: BridgeService, parentPath: string, includeHidden: boolean, offset = 0, limit = 500,
) {
  return bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
    parentPath, offset, limit, includeHidden, readFromDisk: true,
  });
}

export function summarizeListing(entries: readonly IndexedEntrySummary[]) {
  let folders = 0;
  let totalBytes = 0;
  for (const entry of entries) {
    if (entry.kind === 'folder') folders++;
    else totalBytes += entry.size;
  }
  return { folders, files: entries.length - folders, totalBytes };
}

export type FolderSummary = ReturnType<typeof summarizeListing>;

type ChildrenPage = { entries: IndexedEntrySummary[]; totalCount: number };

/** Collect entries with their parent folders for the shared folder-group view. */
export async function listFolderGroups(
  rootPath: string,
  listPage: (path: string, offset: number) => Promise<ChildrenPage>,
  isCancelled: () => boolean,
  onBatch?: (entries: FolderListingEntry[]) => void,
): Promise<FolderListingEntry[]> {
  const pending = [{ path: rootPath, label: '' }];
  const visited = new Set<string>();
  const entries: FolderListingEntry[] = [];

  while (pending.length && !isCancelled()) {
    const batch = pending.splice(0, 6).filter(({ path }) => {
      const key = defaultNormalizePath(path);
      if (visited.has(key)) return false;
      visited.add(key);
      return true;
    });
    const results = await Promise.all(
      batch.map(async (folder) => {
        const children: FolderListingEntry[] = [];
        let offset = 0;
        try {
          while (!isCancelled()) {
            const page = await listPage(folder.path, offset);
            if (isCancelled()) break;
            children.push(
              ...page.entries.map((entry) => ({
                ...entry,
                folderDisplayPath: folder.label || '根目录',
              })),
            );
            offset += page.entries.length;
            if (!page.entries.length || offset >= page.totalCount) break;
          }
        } catch (error) {
          if (folder.path === rootPath) throw error;
          // An inaccessible subfolder remains visible in its parent group.
        }
        return { children, label: folder.label };
      }),
    );
    if (isCancelled()) break;
    const batchEntries = results.flatMap(({ children }) => children);
    if (batchEntries.length) onBatch?.(batchEntries);
    for (const { children, label } of results) {
      entries.push(...children);
      for (const child of children) {
        if (child.kind === 'folder') {
          pending.push({ path: child.path, label: label ? `${label}/${child.name}` : child.name });
        }
      }
    }
  }
  return isCancelled() ? [] : entries;
}
