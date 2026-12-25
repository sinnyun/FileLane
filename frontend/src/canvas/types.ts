import type { Edge, Node } from '@xyflow/react';
import type { FsEntry, FsPreviewResponse } from '../api/types';

export interface FolderNodeCallbacks {
  onToggleFolder: (parentNodeId: string, entry: FsEntry) => void;
  onPreviewFile: (parentNodeId: string, entry: FsEntry) => void;
  onRefreshFolder: (nodeId: string) => void;
  onCloseNode: (nodeId: string) => void;
  onCollapseChildren: (nodeId: string) => void;
  onNewFolder: (parentPath: string) => void;
  onOpenExternal: (path: string) => void;
  onRenameEntry: (entry: FsEntry) => void;
  onMoveEntry: (entry: FsEntry) => void;
  onDeleteEntry: (entry: FsEntry) => void;
  onContextMenu: (
    event: React.MouseEvent,
    payload: { kind: 'folder' | 'entry'; nodeId: string; path: string; entry?: FsEntry },
  ) => void;
  onTogglePin: (path: string, name: string) => void;
}

export interface FolderNodeData extends Record<string, unknown> {
  path: string;
  name: string;
  parentPath: string | null;
  parentNodeId: string | null;
  depth: number;
  entries: FsEntry[];
  totalCount: number;
  hiddenCount: number;
  truncated: boolean;
  loading: boolean;
  error: string | null;
  isRoot: boolean;
  isActive: boolean;
  isPinned: boolean;
  expandedPaths: string[];
  previewPaths: string[];
  hasOutgoingChildren: boolean;
  callbacks: FolderNodeCallbacks;
}

export interface PreviewNodeCallbacks {
  onCloseNode: (nodeId: string) => void;
  onOpenExternal: (path: string) => void;
  onRefreshPreview: (nodeId: string) => void;
}

export interface PreviewNodeData extends Record<string, unknown> {
  path: string;
  name: string;
  parentNodeId: string;
  depth: number;
  preview: FsPreviewResponse | null;
  loading: boolean;
  error: string | null;
  callbacks: PreviewNodeCallbacks;
}

export type FolderCanvasNode = Node<FolderNodeData, 'folderNode'>;
export type PreviewCanvasNode = Node<PreviewNodeData, 'previewNode'>;
export type CanvasNode = FolderCanvasNode | PreviewCanvasNode;

export interface CanvasEdgeData extends Record<string, unknown> {
  kind: 'folder' | 'preview';
}

export type CanvasEdge = Edge<CanvasEdgeData>;

export interface ContextMenuState {
  x: number;
  y: number;
  kind: 'folder' | 'entry';
  nodeId: string;
  path: string;
  entry?: FsEntry;
}

export interface PinnedFolder {
  path: string;
  name: string;
}
