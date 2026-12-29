import type { CanvasItem, IndexedEntrySummary, Size2D } from '@shared/domain';

export const DEFAULT_FOCUS_HEIGHT = 188;
export const MIN_FOCUS_HEIGHT = 80;
export const MAX_FOCUS_HEIGHT = 420;
export const MIN_FREE_FOLDER_OPEN_HEIGHT = 220;
export function clampFocusHeight(raw: unknown): number {
  const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : DEFAULT_FOCUS_HEIGHT;
  return Math.max(MIN_FOCUS_HEIGHT, Math.min(MAX_FOCUS_HEIGHT, num));
}
/** Read the legacy width as a one-time height fallback; do not overwrite historical metadata. */
export function preferredFocusHeight(meta: Readonly<Record<string,unknown>>): number {
  const explicit = typeof meta.workingHeight==='number' && Number.isFinite(meta.workingHeight);
  const legacy = typeof meta.workingWidth==='number' && Number.isFinite(meta.workingWidth);
  return explicit ? clampFocusHeight(meta.workingHeight)
    : legacy ? clampFocusHeight(Number(meta.workingWidth)*0.75) : DEFAULT_FOCUS_HEIGHT;
}
export function effectiveFocusHeight(preferred:number,total:number):number {
  // In tiny constrained workbench cells, allow the visible pane to shrink below
  // its preferred minimum instead of expanding the entire canvas.
  const max=Math.max(20,Math.floor(total*.56));
  return Math.max(Math.min(MIN_FOCUS_HEIGHT,max),Math.min(max,clampFocusHeight(preferred)));
}
export function getWorkingToggleSize(currentSize:Size2D,open:boolean):Size2D {
  return {width:currentSize.width,height:open?Math.max(MIN_FREE_FOLDER_OPEN_HEIGHT,currentSize.height):currentSize.height};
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

export function unmarkWorkingFile(folder:CanvasItem,child:CanvasItem) {
  const current=readWorkingFiles(folder.metadata.workingFiles);
  const keep=current.filter(e=>child.sourcePath&&e.path
    ? workingPath(e.path)!==workingPath(child.sourcePath)
    : e.id!==child.id);
  return keep.length===current.length?null:{workingFiles:JSON.stringify(keep)};
}
export function resolveWorkingFiles(workingFiles:readonly IndexedEntrySummary[],previews:readonly CanvasItem[],
  resolvePreview:(entry:IndexedEntrySummary)=>CanvasItem|undefined) {
  const byPath=new Map<string,CanvasItem>(),byId=new Map<string,CanvasItem>();
  for(const child of previews){if(child.sourcePath)byPath.set(workingPath(child.sourcePath),child);byId.set(child.id,child);}
  const items:CanvasItem[]=[], missingEntries:IndexedEntrySummary[]=[],entryByItemId=new Map<string,IndexedEntrySummary>();
  for(const entry of workingFiles){
    const matched=(entry.path?byPath.get(workingPath(entry.path)):byId.get(entry.id))??resolvePreview(entry);
    if(matched){items.push(matched);entryByItemId.set(matched.id,entry);}else missingEntries.push(entry);
  }
  return {items,missingEntries,entryByItemId};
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
