import { createContext, useContext } from 'react';
import type { CanvasRelation, CanvasRelationKind, Point2D } from '@shared/domain';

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
  getRelations: () => [],
};

export const WorkspaceActionsContext = createContext<WorkspaceActions>(EMPTY_WORKSPACE_ACTIONS);

export function useWorkspaceActions(): WorkspaceActions {
  return useContext(WorkspaceActionsContext);
}
