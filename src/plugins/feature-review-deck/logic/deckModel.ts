import type { ReviewPageSlot } from '../types';

export function fileBaseName(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, '');
  return cleaned.split(/[\\/]/).pop() ?? cleaned;
}

function stripExt(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function parseVersionNumber(stem: string): number {
  const m = /(?:[_\-\s]?v|ver|第)(\d+)(?:版)?$/i.exec(stem);
  if (m) return Number(m[1]);
  const paren = /\((\d+)\)$/.exec(stem);
  if (paren) return Number(paren[1]);
  return 0;
}

export function extractReviewGroupKey(filePath: string): string {
  const stem = stripExt(fileBaseName(filePath));
  const stripped = stem
    .replace(/(?:[_\-\s]?v\d+|[_\-\s]?ver\d+|_?final|_?定稿|_?修改\d*|_?审阅\d*|\(\d+\))$/i, '')
    .trim();
  return (stripped || stem).toLowerCase();
}

export function buildReviewSlotsFromPaths(paths: readonly string[]): ReviewPageSlot[] {
  const groups = new Map<string, { title: string; paths: string[] }>();

  for (const rawPath of paths) {
    const p = rawPath.trim();
    if (!p) continue;
    const key = extractReviewGroupKey(p);
    const stem = stripExt(fileBaseName(p)).replace(
      /(?:[_\-\s]?v\d+|[_\-\s]?ver\d+|_?final|_?定稿|_?修改\d*|_?审阅\d*|\(\d+\))$/i,
      '',
    ).trim();
    const existing = groups.get(key);
    if (existing) {
      if (!existing.paths.includes(p)) existing.paths.push(p);
    } else {
      groups.set(key, { title: stem || stripExt(fileBaseName(p)), paths: [p] });
    }
  }

  return Array.from(groups.entries()).map(([groupKey, group]) => {
    const sorted = [...group.paths].sort((a, b) => {
      const va = parseVersionNumber(stripExt(fileBaseName(a)));
      const vb = parseVersionNumber(stripExt(fileBaseName(b)));
      if (va !== vb) return vb - va;
      return b.localeCompare(a, 'zh-CN');
    });
    return {
      id: `slot-${groupKey}`,
      groupKey,
      title: group.title,
      enabled: true,
      activePath: sorted[0]!,
      versions: sorted,
    };
  });
}

export function replaceSlotCover(
  slots: readonly ReviewPageSlot[],
  slotId: string,
  newPath: string,
): ReviewPageSlot[] {
  return slots.map((slot) => {
    if (slot.id !== slotId) return slot;
    const versions = [newPath, ...slot.versions.filter((v) => v !== newPath)];
    return { ...slot, activePath: newPath, versions };
  });
}

export function switchSlotVersion(
  slots: readonly ReviewPageSlot[],
  slotId: string,
  versionPath: string,
): ReviewPageSlot[] {
  return slots.map((slot) => {
    if (slot.id !== slotId) return slot;
    if (!slot.versions.includes(versionPath)) return slot;
    return { ...slot, activePath: versionPath };
  });
}

export function reorderSlots(
  slots: readonly ReviewPageSlot[],
  fromIndex: number,
  toIndex: number,
): ReviewPageSlot[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= slots.length ||
    toIndex >= slots.length ||
    fromIndex === toIndex
  ) {
    return [...slots];
  }
  const next = [...slots];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}
