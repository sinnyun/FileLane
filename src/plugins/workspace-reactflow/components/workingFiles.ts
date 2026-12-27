import type { CanvasItem, IndexedEntrySummary, Size2D } from '@shared/domain';

export const DEFAULT_WORKING_PANE_WIDTH = 220;
export const MIN_WORKING_PANE_WIDTH = 132;
export const MAX_WORKING_PANE_WIDTH = 420;
export const MIN_MAIN_PANE_WIDTH = 156;
export const MIN_FOLDER_COLLAPSED_WIDTH = 180;

export function clampWorkingPaneWidth(raw: unknown): number {
  const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : DEFAULT_WORKING_PANE_WIDTH;
  return Math.max(MIN_WORKING_PANE_WIDTH, Math.min(MAX_WORKING_PANE_WIDTH, num));
}

export function getWorkingToggleSize(
  currentSize: Size2D,
  open: boolean,
  metadata: Readonly<Record<string, unknown>> | undefined,
): Size2D {
  const paneWidth = clampWorkingPaneWidth(metadata?.workingWidth);
  const nextWidth = open
    ? Math.max(currentSize.width + paneWidth, MIN_MAIN_PANE_WIDTH + paneWidth)
    : Math.max(MIN_FOLDER_COLLAPSED_WIDTH, currentSize.width - paneWidth);
  return {
    width: Math.round(nextWidth),
    height: Math.round(currentSize.height),
  };
}

export function workingPath(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase();
}

export function readWorkingFiles(raw: unknown): IndexedEntrySummary[] {
  if (typeof raw !== 'string') return [];
  try {
    const entries = JSON.parse(raw);
    const seen = new Set<string>();
    return Array.isArray(entries)
      ? entries.filter(e => e && typeof e.id === 'string' && typeof e.path === 'string' &&
          typeof e.name === 'string' && ['image', 'file', 'archive', 'note'].includes(e.kind)).filter(e => {
            const key = e.path ? workingPath(e.path) : e.id;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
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
    e => e.id !== entry.id && (!entry.path || workingPath(e.path) !== workingPath(entry.path)),
  );
  return { workingOpen: true, workingFiles: JSON.stringify([entry, ...rest]) };
}
