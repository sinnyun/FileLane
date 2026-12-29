import { isDiskEntry } from '@shared/diskEntry';
import type { CanvasItem } from '@shared/domain';

export interface FocusedFolderRequest {
  itemId: string;
  path: string;
  name: string;
  epoch: number;
}
export function folderBrowserRequest(item: CanvasItem | undefined, epoch: number): FocusedFolderRequest | null {
  if (!item || item.kind !== 'folder' || !isDiskEntry(item)) return null;
  return { itemId: item.id, path: item.sourcePath, name: item.title, epoch };
}
export function isFocusedFolderCurrent(request: FocusedFolderRequest, item: CanvasItem | undefined, epoch: number) {
  const latest = folderBrowserRequest(item, epoch);
  return latest?.itemId === request.itemId && latest.path === request.path && latest.epoch === request.epoch;
}
