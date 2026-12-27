import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';

export function readWorkingFiles(raw: unknown): IndexedEntrySummary[] {
  if (typeof raw !== 'string') return [];
  try {
    const entries = JSON.parse(raw);
    return Array.isArray(entries)
      ? entries.filter(e => e && typeof e.id === 'string' && typeof e.path === 'string' &&
          typeof e.name === 'string' && ['image', 'file', 'archive', 'note'].includes(e.kind))
      : [];
  } catch {
    return [];
  }
}

export function markWorkingFile(folder: CanvasItem, child: CanvasItem) {
  if (child.kind === 'folder' || child.kind === 'group') return null;
  const entry: IndexedEntrySummary = {
    id: child.id, path: child.sourcePath ?? '', name: child.title, kind: child.kind,
    size: Number(child.metadata.size) || 0, mtimeMs: Number(child.metadata.mtimeMs) || 0,
    mimeType: child.mimeType,
  };
  const rest = readWorkingFiles(folder.metadata.workingFiles).filter(
    e => e.id !== entry.id && (!entry.path || e.path !== entry.path),
  );
  return { workingOpen: true, workingFiles: JSON.stringify([entry, ...rest]) };
}
