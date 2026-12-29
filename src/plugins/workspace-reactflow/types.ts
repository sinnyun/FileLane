import type { Edge, Node } from '@xyflow/react';
import type { CanvasItem, CanvasRelationKind } from '@shared/domain';
import type { ExplicitCanvasEdgeRoute } from '@shared/edgeAppearance';
import type { LineageNodeRole } from './logic/lineage';
import type { SchemaCardLayout } from './logic/schemaCards';

export type ExpandArchiveHandler = (itemId: string, archivePath: string) => void;

export interface CanvasItemNodeData extends Record<string, unknown> {
  item: CanvasItem;
  onExpandArchive: ExpandArchiveHandler;
  /**
   * Number of nodes whose `parentGroupId` points at this item (only set for
   * group/folder items that actually contain children).
   */
  childCount?: number;
  /** All child items (including ones referenced out onto the canvas) rendered inside folder/group nodes. */
  childPreviews?: CanvasItem[];
  /** Ids of child items that have been dragged out / referenced onto the canvas via a `contains` relation. */
  referencedChildIds?: string[];
  /** Ids and sourcePaths of subfolder items currently expanded as connected nodes to the right. */
  expandedChildKeys?: string[];
  /** Number of descendants hidden behind this collapsed container. */
  collapsedHiddenCount?: number;
  /** True when the item is a collapsed group/folder container. */
  collapsed?: boolean;
  /** Lineage highlight role under the active lineage view. */
  lineageRole?: LineageNodeRole;
  /** Schema card layout when the file-relation-card plugin is in schema mode. */
  schema?: SchemaCardLayout;
}

export type CanvasFlowNode = Node<CanvasItemNodeData, 'canvasItem'>;

export interface CanvasEdgeData extends Record<string, unknown> {
  kind: CanvasRelationKind;
  relationId: string;
  label: string | null;
  appearanceRoute?: ExplicitCanvasEdgeRoute;
}

export type CanvasFlowEdge = Edge<CanvasEdgeData>;

export interface RfViewportInput {
  x: number;
  y: number;
  zoom: number;
}

export interface ContainerSize {
  width: number;
  height: number;
}
