import type { CanvasEdge, CanvasNode } from './types';

export const FOLDER_NODE_WIDTH = 312;
export const PREVIEW_NODE_WIDTH = 420;
const COLUMN_GAP = 108;
const ROW_GAP = 36;
const FOLDER_HEADER_HEIGHT = 76;
const FOLDER_SEARCH_HEIGHT = 44;
const FOLDER_FOOTER_HEIGHT = 32;
const FOLDER_ROW_HEIGHT = 36;
const MAX_VISIBLE_ROWS = 10;
const PREVIEW_ESTIMATED_HEIGHT = 468;

export function estimateNodeHeight(node: CanvasNode): number {
  if (typeof node.measured?.height === 'number' && node.measured.height > 40) {
    return node.measured.height;
  }
  if (node.type === 'previewNode') {
    if (node.data.preview?.isImage) {
      return 390;
    }
    return PREVIEW_ESTIMATED_HEIGHT;
  }
  const { entries, loading, error } = node.data;
  if (loading && entries.length === 0) {
    return 184;
  }
  if (error) {
    return 176;
  }
  const visibleRows = Math.max(1, Math.min(entries.length, MAX_VISIBLE_ROWS));
  const searchExtra = entries.length > 6 ? FOLDER_SEARCH_HEIGHT : 0;
  const footerExtra = node.data.truncated || node.data.hiddenCount > 0 ? FOLDER_FOOTER_HEIGHT : 10;
  return FOLDER_HEADER_HEIGHT + searchExtra + visibleRows * FOLDER_ROW_HEIGHT + footerExtra;
}

/**
 * Deterministic horizontal tree layout for folder & preview nodes.
 * Each parent node is vertically centered relative to the subtree it opens.
 */
export function layoutCanvasNodes(nodes: CanvasNode[], edges: CanvasEdge[]): CanvasNode[] {
  if (nodes.length === 0) {
    return nodes;
  }

  const nodeMap = new Map<string, CanvasNode>();
  for (const node of nodes) {
    nodeMap.set(node.id, node);
  }

  const childrenMap = new Map<string, string[]>();
  const hasParent = new Set<string>();

  for (const edge of edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      continue;
    }
    const list = childrenMap.get(edge.source) ?? [];
    list.push(edge.target);
    childrenMap.set(edge.source, list);
    hasParent.add(edge.target);
  }

  // Keep siblings ordered cleanly: folder nodes before preview nodes, then by their order in parent.
  for (const [parentId, childIds] of childrenMap) {
    const parent = nodeMap.get(parentId);
    const orderIndex = new Map<string, number>();
    if (parent?.type === 'folderNode') {
      parent.data.entries.forEach((entry, index) => {
        orderIndex.set(entry.path.toLowerCase(), index);
      });
    }
    childIds.sort((a, b) => {
      const nodeA = nodeMap.get(a);
      const nodeB = nodeMap.get(b);
      if (!nodeA || !nodeB) return 0;
      const idxA = orderIndex.get(nodeA.data.path.toLowerCase()) ?? 9999;
      const idxB = orderIndex.get(nodeB.data.path.toLowerCase()) ?? 9999;
      if (idxA !== idxB) return idxA - idxB;
      return nodeA.data.name.localeCompare(nodeB.data.name);
    });
  }

  const roots = nodes
    .filter((node) => !hasParent.has(node.id))
    .sort((a, b) => {
      if (a.type === 'folderNode' && b.type === 'folderNode') {
        if (a.data.isRoot !== b.data.isRoot) return a.data.isRoot ? -1 : 1;
      }
      return a.position.y - b.position.y;
    });

  const subtreeHeight = new Map<string, number>();
  const visiting = new Set<string>();

  function measure(nodeId: string): number {
    if (subtreeHeight.has(nodeId)) {
      return subtreeHeight.get(nodeId) ?? 0;
    }
    if (visiting.has(nodeId)) {
      return 200;
    }
    visiting.add(nodeId);
    const node = nodeMap.get(nodeId);
    if (!node) {
      visiting.delete(nodeId);
      return 0;
    }
    const ownHeight = estimateNodeHeight(node);
    const children = childrenMap.get(nodeId) ?? [];
    if (children.length === 0) {
      subtreeHeight.set(nodeId, ownHeight);
      visiting.delete(nodeId);
      return ownHeight;
    }
    const childrenTotal =
      children.reduce((sum, childId) => sum + measure(childId), 0) +
      ROW_GAP * (children.length - 1);
    const result = Math.max(ownHeight, childrenTotal);
    subtreeHeight.set(nodeId, result);
    visiting.delete(nodeId);
    return result;
  }

  const positions = new Map<string, { x: number; y: number }>();
  const placed = new Set<string>();

  function place(nodeId: string, x: number, topY: number) {
    if (placed.has(nodeId)) {
      return;
    }
    placed.add(nodeId);
    const node = nodeMap.get(nodeId);
    if (!node) {
      return;
    }
    const ownHeight = estimateNodeHeight(node);
    const span = subtreeHeight.get(nodeId) ?? ownHeight;
    const nodeWidth = node.type === 'previewNode' ? PREVIEW_NODE_WIDTH : FOLDER_NODE_WIDTH;
    const y = topY + (span - ownHeight) / 2;
    positions.set(nodeId, { x, y });

    const children = childrenMap.get(nodeId) ?? [];
    if (children.length === 0) {
      return;
    }

    const childrenTotal =
      children.reduce((sum, childId) => sum + (subtreeHeight.get(childId) ?? 0), 0) +
      ROW_GAP * (children.length - 1);
    let cursorY = topY + (span - childrenTotal) / 2;
    const childX = x + nodeWidth + COLUMN_GAP;

    for (const childId of children) {
      const childSpan = subtreeHeight.get(childId) ?? 0;
      place(childId, childX, cursorY);
      cursorY += childSpan + ROW_GAP;
    }
  }

  let rootCursorY = 0;
  for (const root of roots) {
    const span = measure(root.id);
    place(root.id, 0, rootCursorY);
    rootCursorY += span + ROW_GAP * 2;
  }

  // Fallback for any disconnected cycle nodes.
  for (const node of nodes) {
    if (!positions.has(node.id)) {
      positions.set(node.id, { x: 0, y: rootCursorY });
      rootCursorY += estimateNodeHeight(node) + ROW_GAP;
    }
  }

  return nodes.map((node) => {
    const nextPos = positions.get(node.id);
    if (!nextPos) return node;
    return { ...node, position: nextPos };
  });
}

/** Pick a clean initial position for a single newly spawned child node. */
export function computeChildPosition(
  parentNode: CanvasNode,
  existingNodes: CanvasNode[],
  kind: 'folder' | 'preview',
): { x: number; y: number } {
  const parentWidth = parentNode.type === 'previewNode' ? PREVIEW_NODE_WIDTH : FOLDER_NODE_WIDTH;
  const x = parentNode.position.x + parentWidth + COLUMN_GAP;
  const desiredHeight = kind === 'preview' ? PREVIEW_ESTIMATED_HEIGHT : 340;

  let y = parentNode.position.y;
  const sameColumn = existingNodes
    .filter((node) => node.id !== parentNode.id && Math.abs(node.position.x - x) < 120)
    .sort((a, b) => a.position.y - b.position.y);

  for (const sibling of sameColumn) {
    const sibHeight = estimateNodeHeight(sibling);
    const overlaps = y < sibling.position.y + sibHeight + ROW_GAP && y + desiredHeight + ROW_GAP > sibling.position.y;
    if (overlaps) {
      y = sibling.position.y + sibHeight + ROW_GAP;
    }
  }

  return { x, y };
}
