import type { ExtensionFileTarget } from '@shared/extensionHost';
import type { FileBrowserItem } from '../file-browser';
import type { FileToolSlot } from '../services/ui.service';
import { fileExtensionOf } from '../services/assetMedia.service';

export const MAX_EXTENSION_INPUTS = 16;
export const MAX_EXTENSION_INPUT_BYTES = 512 * 1024 * 1024;
export function isLocalExtensionPath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+|\/(?!\/))/i.test(path);
}

type ToolItem = Pick<FileBrowserItem, 'path' | 'name' | 'offline' | 'blob' | 'isDir' | 'size'>;

/** No silent subset execution. Every selected item must be a real, supported local file. */
export function toolSelection(items: readonly ToolItem[], tool: Pick<FileToolSlot, 'extensions' | 'selectionPolicy'>): ExtensionFileTarget[] | null {
  if (!items.length || (tool.selectionPolicy !== 'native-local-files' && (
    items.length > MAX_EXTENSION_INPUTS ||
    items.reduce((size, item) => size + Math.max(0, item.size || 0), 0) > MAX_EXTENSION_INPUT_BYTES))) return null;
  const seen = new Set<string>();
  const targets: ExtensionFileTarget[] = [];
  for (const item of items) {
    if (item.isDir || item.offline || item.blob || !isLocalExtensionPath(item.path)) return null;
    const ext = fileExtensionOf(item.path);
    if (tool.extensions.length && !tool.extensions.includes(ext)) return null;
    const normalized = item.path.replace(/\\/g, '/');
    const key = /^[a-z]:|^\/\//i.test(normalized) ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) return null;
    seen.add(key);
    targets.push({ path: item.path, name: item.name });
  }
  return targets;
}
