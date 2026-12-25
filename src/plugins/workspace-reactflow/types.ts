import type { Edge, Node } from '@xyflow/react';
import type { CanvasItem } from '@shared/domain';

export type ExpandArchiveHandler = (itemId: string, archivePath: string) => void;

export interface CanvasItemNodeData extends Record<string, unknown> {
  item: CanvasItem;
  onExpandArchive: ExpandArchiveHandler;
}

export type CanvasFlowNode = Node<CanvasItemNodeData, 'canvasItem'>;

export type CanvasFlowEdge = Edge;

export interface RfViewportInput {
  x: number;
  y: number;
  zoom: number;
}

export interface ContainerSize {
  width: number;
  height: number;
}
