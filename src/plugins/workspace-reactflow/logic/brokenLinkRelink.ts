import type { CanvasItem } from '@shared/domain';

function normalizePrefix(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function relinkPathPrefix(
  items: ReadonlyMap<string, CanvasItem>,
  oldPrefix: string,
  newPrefix: string,
): Array<{ id: string; sourcePath: string }> {
  const cleanOld = normalizePrefix(oldPrefix.trim());
  const cleanNew = newPrefix.trim().replace(/[\\/]+$/, '');
  if (!cleanOld || !cleanNew) return [];
  const sep = cleanNew.includes('\\') ? '\\' : '/';
  const patches: Array<{ id: string; sourcePath: string }> = [];

  for (const item of items.values()) {
    if (!item.sourcePath) continue;
    const normItem = item.sourcePath.replace(/\\/g, '/');
    const lowerItem = normItem.toLowerCase();
    if (lowerItem === cleanOld) {
      patches.push({ id: item.id, sourcePath: cleanNew });
    } else if (lowerItem.startsWith(`${cleanOld}/`)) {
      const rest = normItem.slice(cleanOld.length + 1).replace(/\//g, sep);
      patches.push({ id: item.id, sourcePath: `${cleanNew}${sep}${rest}` });
    }
  }
  return patches;
}
