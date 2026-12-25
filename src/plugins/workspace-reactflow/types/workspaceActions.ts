import { createContext, useContext } from 'react';
import type { CanvasItem, CanvasRelation, CanvasRelationKind, Point2D } from '@shared/domain';

export type QuickPeekMode = 'folder' | 'version';

export interface QuickPeekRequest {
  itemId: string;
  mode: QuickPeekMode;
  anchorX: number;
  anchorY: number;
}

/**
 * Handlers shared by custom edge renderers and node cards. React Flow renders
 * both inside the `<ReactFlow>` React tree, so a context provider wrapping
 * `<ReactFlow>` reaches every custom edge/node.
 */
export interface WorkspaceActions {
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
  /** Advances a node to the next canonical Lattice stage track with a linked orthogonal edge. */
  advanceStage: (itemId: string) => void;
  /** Duplicates a node as a parallel branch connected by a `derived` edge. */
  branchItem: (itemId: string) => void;
  /** Enters Focus Mode on a folder / container (recedes siblings). */
  focusContainer: (itemId: string) => void;
  /** Exits Focus Mode and restores the global canvas view. */
  exitFocus: () => void;
  /** Currently focused container ID, if any. */
  focusedContainerId: string | null;
  /** Folder currently targeted by a dragged node (soft blue halo). */
  dropTargetFolderId: string | null;
  /** Opens the unified QuickPeekPopover (folder peek or version cover picker). */
  openQuickPeek: (request: QuickPeekRequest) => void;
  /** Opens / toggles the side-by-side expanded FolderBrowseFrame for a stack card. */
  toggleSideExpand: (folderId: string) => void;
  /** Opens the frameless Lightbox viewer for an image / file item. */
  openLightbox: (item: CanvasItem) => void;
  /** Creates an independent reference card on the canvas while keeping the original inside the folder. */
  pinRefCard: (sourceFolderId: string, childItem: CanvasItem, worldPos?: Point2D) => void;
  /** Lists direct children of a folder item (used for recursive nested expansion). */
  getChildItems: (folderId: string) => CanvasItem[];
  /** Current relations, used by `setRelationKind` to build the replaced list. */
  getRelations: () => readonly CanvasRelation[];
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
  advanceStage: () => {},
  branchItem: () => {},
  focusContainer: () => {},
  exitFocus: () => {},
  focusedContainerId: null,
  dropTargetFolderId: null,
  openQuickPeek: () => {},
  toggleSideExpand: () => {},
  openLightbox: () => {},
  pinRefCard: () => {},
  getChildItems: () => [],
  getRelations: () => [],
};

export const WorkspaceActionsContext = createContext<WorkspaceActions>(EMPTY_WORKSPACE_ACTIONS);

export function useWorkspaceActions(): WorkspaceActions {
  return useContext(WorkspaceActionsContext);
}
