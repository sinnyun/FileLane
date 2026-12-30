import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import type { FolderPaneExtension } from '@shared/folderPane';
import { createContext, useContext, type PointerEvent as ReactPointerEvent } from 'react';
import type {
  CanvasItem,
  CanvasRelation,
  CanvasRelationKind,
  IndexedEntrySummary,
  Point2D,
} from '@shared/domain';
import type { IpcEventMap } from '@shared/protocol';

import type { FileStatusLike, FolderFoldViewLike } from '../logic/services';

export type QuickPeekMode = 'folder' | 'version';

export interface QuickPeekRequest {
  itemId: string;
  mode: QuickPeekMode;
  anchorX: number;
  anchorY: number;
}

export interface FolderChildrenPage {
  parentPath: string;
  entries: IndexedEntrySummary[];
  totalCount: number;
  directFolderCount: number;
  directFileCount: number;
  totalRecursiveCount: number;
}

/**
 * Handlers shared by custom edge renderers and node cards. React Flow renders
 * both inside the `<ReactFlow>` React tree, so a context provider wrapping
 * `<ReactFlow>` reaches every custom edge/node.
 */
export interface WorkspaceActions {
  folderPane?: FolderPaneExtension;
  getGridProject?:()=>number;
  getCanvasRootPath?:()=>string|null;
  folderWorkbench?: FolderWorkbenchService;
  startWorkbenchDrag?: (item:CanvasItem,event:ReactPointerEvent<HTMLElement>)=>void;
  /** Inserts a new note on a relation (core splits source→note→target). */
  insertOnRelation: (relationId: string, center: Point2D) => void;
  /** Removes one relation. */
  removeRelation: (relationId: string) => void;
  /** Replaces the full relation list after changing one relation's kind. */
  setRelationKind: (relationId: string, kind: CanvasRelationKind) => void;
  /** Duplicates items with the default offset. */
  duplicateItems: (ids: string[]) => void;
  /** Removes items (and, in core, their relations). */
  removeItems: (ids: string[]) => void;
  /** Expands an archive item into entries. */
  expandArchive: (itemId: string, archivePath: string) => void;
  /** Collapses / expands a group or folder container. */
  toggleCollapse: (itemId: string) => void;
  /** Patches arbitrary metadata keys on an item (e.g. inline note edit, folder viewMode). */
  updateItemMetadata: (itemId: string, patch: Record<string, string | number | boolean | null | undefined>) => void;
  /** Toggles `metadata.locked` on one or more items (unlocks all if all are locked, otherwise locks all). */
  toggleLock: (ids: string[]) => void;
  /** Duplicates a node as a parallel branch connected by a `derived` edge. */
  branchItem: (itemId: string) => void;
  /** Enters Focus Mode on a folder / container (recedes siblings). */
  focusContainer: (itemId: string) => void;
  /** Exits Focus Mode and restores the global canvas view. */
  exitFocus: () => void;
  /** Currently focused container ID, if any. */
  focusedContainerId: string | null;
  /** A real folder opened in an independent browser overlay, without canvas focus geometry. */
  focusedFolderId?: string | null;
  /** Whether the current single selection can use the real folder focus overlay. */
  canFocusFolderBrowser?: (itemId:string)=>boolean;
  canOpenFolderInBrowser?: (itemId:string)=>boolean;
  openFolderInBrowser?: (itemId:string)=>void;
  /** Explicit Space preview of the physical file currently selected inside a folder. */
  quickLookOriginalFile?: (item:CanvasItem)=>void;
  /** Folder currently targeted by a dragged node (soft blue halo). */
  dropTargetFolderId: string | null;
  /** Opens the unified QuickPeekPopover (folder peek or version cover picker). */
  openQuickPeek: (request: QuickPeekRequest) => void;
  /** Opens / toggles the side-by-side expanded FolderBrowseFrame for a stack card. */
  toggleSideExpand: (folderId: string) => void;
  /** Opens the frameless Lightbox viewer for an image / file item. */
  openLightbox: (item: CanvasItem) => void;
  /** Starts a reliable pointer-event drag of a child card from inside a folder onto the canvas. */
  startChildDrag: (
    sourceFolderId: string,
    childItem: CanvasItem,
    event: ReactPointerEvent<HTMLElement>,
    onPlaced?: () => void,
    grid?: import('../logic/folderGrid').GridDragBatch,
  ) => void;
  exportOriginalFile?: (folderId: string, children: readonly CanvasItem[]) => void;
  openFolderMenu?: (ownerId:string,path:string,items:readonly CanvasItem[],event:React.MouseEvent<HTMLElement>)=>void;
  accessOriginalFile?: (folderId:string,child:CanvasItem,op:'open'|'reveal')=>void;
  /** Creates an independent reference card on the canvas while keeping the original inside the folder. */
  pinRefCard: (sourceFolderId: string, childItem: CanvasItem, worldPos?: Point2D) => void;
  /** Opens / expands a subfolder tile as a connected folder node directly to the right. */
  openSubFolderNode: (parentFolderId: string, subFolder: CanvasItem) => void;
  openSubFolderPath: (path: CanvasItem[]) => void;
  /** Closes an expanded subfolder node (and its spawned descendants) and reflows siblings. */
  collapseSubFolderNode: (subFolderId: string) => void;
  /** Toggles a folder's compact appearance without closing its connected branch. */
  toggleFolderCapsule: (itemId: string) => void;
  /** Persists a resized node's bounds and reflows any connected subfolder tree. */
  resizeItem: (itemId: string, position: Point2D, size: { width: number; height: number }) => void;
  /** Restores `sizePolicy: 'auto'` on a folder node and resizes it to fit its current direct item count. */
  fitFolderToContent: (itemId: string, itemCount: number) => void;
  /** Applies auto-tier sizing to a folder node only if its current `sizePolicy` is `'auto'`. */
  applyFolderAutoSize: (itemId: string, itemCount: number) => void;
  /** Transiently adjusts a node's box size (e.g. matching a loaded thumbnail's natural aspect ratio) without adding an undo entry. */
  fitItemSize: (itemId: string, size: { width: number; height: number }) => void;
  /** Lists direct children of a folder item. */
  getChildItems: (folderId: string) => CanvasItem[];
  /** Lazily queries direct children of a filesystem directory from the backend/web index. */
  listFolderChildren: (
    parentPath: string,
    offset?: number,
    limit?: number,
    options?: { silent?: boolean },
  ) => Promise<FolderChildrenPage>;
  /** Subscribes to live filesystem change batches for incremental folder updates. */
  subscribeFsChanges?: (listener: (payload: IpcEventMap['fs:items-changed']) => void) => () => void;
  /** Requests low-res thumbnails on demand for currently visible folder preview entries. */
  requestFolderThumbnails: (entries: readonly IndexedEntrySummary[], label?: string) => void;
  /** Returns immutable snapshot map of loaded lazy thumbnail URLs by entry id. */
  getLazyThumbMap: () => ReadonlyMap<string, string>;
  /** Looks up a cached lazy thumbnail URL by item id or sourcePath. */
  getLazyThumbUrl: (id: string, sourcePath?: string | null) => string | undefined;
  /** Subscribes to lazy thumbnail cache updates. */
  subscribeLazyThumbs: (listener: () => void) => () => void;
  /** Current relations, used by `setRelationKind` to build the replaced list. */
  getRelations: () => readonly CanvasRelation[];
  /** Subscribes to project intelligence snapshot/fold updates. */
  subscribeIntelligence: (listener: () => void) => () => void;
  /** Monotonic revision for useSyncExternalStore. */
  getIntelligenceRevision: () => number;
  /** Active project root path from the latest intelligence snapshot, if any. */
  getIntelligenceRootPath: () => string | null;
  /** Returns computed folding & role badge view for a folder path. */
  getFolderIntelligenceView: (folderAbsPath: string | null) => FolderFoldViewLike | null;
  getFileStatus: (path: string) => FileStatusLike | null;
  /** Whether a fold group or sequence atlas is currently expanded. */
  isFoldGroupExpanded: (key: string) => boolean;
  /** Toggles inline expansion of a fold group or sequence atlas. */
  toggleFoldGroup: (key: string) => void;
  /** Opens the folder rule modal (stage role / inference policy). */
  openFolderRuleModal: (folderAbsPath: string, title: string) => void;
  /** Opens the stacked version peek popover beside a folded card. */
  openVersionPeek: (
    primaryRelPath: string,
    memberRelPaths: string[],
    title: string,
    anchorX: number,
    anchorY: number,
    sourceId?: string,
  ) => void;
  /** Focuses a file inside the bottom lineage panel without dragging it onto the canvas. */
  inspectFileInLineage: (absPath: string | null, openPanel?: boolean) => void;
  /** Opens the bottom lineage panel to inspect cross-directory pairs. */
  openLineagePanel: (folder?:string) => void;
}

export const EMPTY_WORKSPACE_ACTIONS: WorkspaceActions = {
  insertOnRelation: () => {},
  removeRelation: () => {},
  setRelationKind: () => {},
  duplicateItems: () => {},
  removeItems: () => {},
  expandArchive: () => {},
  toggleCollapse: () => {},
  updateItemMetadata: () => {},
  toggleLock: () => {},
  branchItem: () => {},
  focusContainer: () => {},
  exitFocus: () => {},
  focusedContainerId: null,
  focusedFolderId: null,
  dropTargetFolderId: null,
  openQuickPeek: () => {},
  toggleSideExpand: () => {},
  openLightbox: () => {},
  startChildDrag: () => {},
  pinRefCard: () => {},
  openSubFolderNode: () => {},
  openSubFolderPath: () => {},
  collapseSubFolderNode: () => {},
  toggleFolderCapsule: () => {},
  resizeItem: () => {},
  fitFolderToContent: () => {},
  applyFolderAutoSize: () => {},
  fitItemSize: () => {},
  getChildItems: () => [],
  listFolderChildren: async (parentPath) => ({
    parentPath,
    entries: [],
    totalCount: 0,
    directFolderCount: 0,
    directFileCount: 0,
    totalRecursiveCount: 0,
  }),
  requestFolderThumbnails: () => {},
  getLazyThumbMap: () => EMPTY_THUMB_MAP,
  getLazyThumbUrl: () => undefined,
  subscribeLazyThumbs: () => () => {},
  getRelations: () => [],
  subscribeIntelligence: () => () => {},
  getIntelligenceRevision: () => 0,
  getIntelligenceRootPath: () => null,
  getFolderIntelligenceView: () => null,
  getFileStatus: () => null,
  isFoldGroupExpanded: () => false,
  toggleFoldGroup: () => {},
  openFolderRuleModal: () => {},
  openVersionPeek: () => {},
  inspectFileInLineage: () => {},
  openLineagePanel: () => {},
};

const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();

export const WorkspaceActionsContext = createContext<WorkspaceActions>(EMPTY_WORKSPACE_ACTIONS);

export function useWorkspaceActions(): WorkspaceActions {
  return useContext(WorkspaceActionsContext);
}
