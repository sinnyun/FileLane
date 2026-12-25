import type { CanvasItem, CanvasRelation, Viewport, ViewportBounds } from '@shared/domain';
import type {
  CanvasFlowEdge,
  CanvasFlowNode,
  ContainerSize,
  ExpandArchiveHandler,
  RfViewportInput,
} from '../types';

export function computeViewportBounds(
  viewport: RfViewportInput,
  container: ContainerSize,
): ViewportBounds {
  const safeZoom = viewport.zoom > 0 ? viewport.zoom : 1;
  const width = container.width > 0 ? container.width : 1280;
  const height = container.height > 0 ? container.height : 720;

  return {
    minX: -viewport.x / safeZoom,
    minY: -viewport.y / safeZoom,
    maxX: (width - viewport.x) / safeZoom,
    maxY: (height - viewport.y) / safeZoom,
  };
}

export function toViewport(viewport: RfViewportInput, container: ContainerSize): Viewport {
  const safeZoom = viewport.zoom > 0 ? viewport.zoom : 1;
  const width = container.width > 0 ? container.width : 1280;
  const height = container.height > 0 ? container.height : 720;

  return {
    x: viewport.x,
    y: viewport.y,
    zoom: safeZoom,
    width,
    height,
    bounds: computeViewportBounds(viewport, { width, height }),
  };
}

export function toFlowNodes(
  items: ReadonlyMap<string, CanvasItem>,
  selection: ReadonlySet<string>,
  onExpandArchive: ExpandArchiveHandler,
): CanvasFlowNode[] {
  const nodes: CanvasFlowNode[] = [];
  for (const item of items.values()) {
    nodes.push({
      id: item.id,
      type: 'canvasItem',
      position: { x: item.position.x, y: item.position.y },
      width: item.size.width,
      height: item.size.height,
      selected: selection.has(item.id),
      zIndex: item.zIndex,
      style: {
        width: item.size.width,
        height: item.size.height,
      },
      data: {
        item,
        onExpandArchive,
      },
    });
  }
  return nodes;
}

export function toFlowEdges(relations: ReadonlyMap<string, CanvasRelation>): CanvasFlowEdge[] {
  const edges: CanvasFlowEdge[] = [];
  for (const relation of relations.values()) {
    edges.push({
      id: relation.id,
      source: relation.sourceId,
      target: relation.targetId,
      type: 'default',
      label: relation.label ?? undefined,
      data: { kind: relation.kind },
    });
  }
  return edges;
}
