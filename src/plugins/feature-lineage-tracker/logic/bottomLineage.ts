import type { CanvasItem, CanvasRelation, CanvasRelationKind } from '@shared/domain';

export type LineageSemanticLayer = 'structural' | 'reference' | 'user' | 'production';

export interface BottomLineageEdge {
  id: string;
  sourceId: string;
  targetId: string;
  kind: CanvasRelationKind;
  layer: LineageSemanticLayer;
  label: string | null;
  isDirOrigin: boolean;
}

export interface BottomLineageNode {
  id: string;
  item: CanvasItem;
  /** Signed hop distance relative to center: negative = upstream, 0 = center, positive = downstream. */
  hop: number;
  isExpanded: boolean;
  /** Whether this node has additional hidden neighbors beyond the current snapshot. */
  hasMoreNeighbors: boolean;
  parentDirLabel: string | null;
}

export interface BottomLineageSnapshot {
  centerId: string | null;
  nodes: BottomLineageNode[];
  edges: BottomLineageEdge[];
  hiddenStructuralCount: number;
  totalSemanticEdgeCount: number;
  /** Nodes grouped by signed hop distance, sorted ascending (upstream -> center -> downstream). */
  columns: Array<{ hop: number; nodes: BottomLineageNode[] }>;
}

export interface DirectoryFilePair {
  relationId: string;
  sourceId: string;
  targetId: string;
  sourceTitle: string;
  targetTitle: string;
  kind: CanvasRelationKind;
  layer: LineageSemanticLayer;
  label: string | null;
}

export interface DirectoryPairGroup {
  key: string;
  sourceDirKey: string;
  targetDirKey: string;
  sourceDirLabel: string;
  targetDirLabel: string;
  pairs: DirectoryFilePair[];
}

export const LINEAGE_LAYER_META: Record<
  LineageSemanticLayer,
  { label: string; color: string; description: string }
> = {
  structural: {
    label: '结构线',
    color: '#34d399',
    description: '目录包含 / 分支展开结构线',
  },
  reference: {
    label: '引用线',
    color: '#fbbf24',
    description: '拖出引用 / 跨位置参考关系',
  },
  user: {
    label: '用户线',
    color: '#60a5fa',
    description: '手动建立的语义关联',
  },
  production: {
    label: '生产关系',
    color: '#c084fc',
    description: '衍生 / 拆分 / 加工 / 导出关系',
  },
};

export function classifyRelationLayer(kind: CanvasRelationKind): LineageSemanticLayer {
  switch (kind) {
    case 'contains':
      return 'structural';
    case 'reference':
      return 'reference';
    case 'derived':
      return 'production';
    case 'link':
    default:
      return 'user';
  }
}

export function extractParentDirLabel(item: CanvasItem | undefined): string | null {
  if (!item) {
    return null;
  }
  if (item.sourcePath) {
    const clean = item.sourcePath.replace(/[\\/]+$/, '');
    const parts = clean.split(/[\\/]/).filter(Boolean);
    if (item.kind === 'folder' || item.kind === 'group') {
      return parts[parts.length - 1] ?? item.title;
    }
    if (parts.length >= 2) {
      return parts[parts.length - 2] ?? null;
    }
  }
  return null;
}

function getDirIdentity(
  item: CanvasItem,
  items: ReadonlyMap<string, CanvasItem>,
): { key: string; label: string } | null {
  if (item.parentGroupId) {
    const parent = items.get(item.parentGroupId);
    if (parent) {
      return {
        key: parent.sourcePath ? `path:${parent.sourcePath.toLowerCase()}` : `id:${parent.id}`,
        label: parent.title,
      };
    }
  }
  if (typeof item.metadata.refSourceFolder === 'string' && item.metadata.refSourceFolder) {
    const parent = items.get(item.metadata.refSourceFolder);
    if (parent) {
      return {
        key: parent.sourcePath ? `path:${parent.sourcePath.toLowerCase()}` : `id:${parent.id}`,
        label: parent.title,
      };
    }
  }
  if (item.sourcePath) {
    const clean = item.sourcePath.replace(/[\\/]+$/, '');
    const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
    if (idx > 0) {
      const parentPath = clean.slice(0, idx);
      const label = parentPath.split(/[\\/]/).filter(Boolean).pop() ?? parentPath;
      return { key: `path:${parentPath.toLowerCase()}`, label };
    }
  }
  return null;
}

/**
 * Builds the bottom lineage panel snapshot:
 * - Default expands only 1-hop neighbors around `centerId`.
 * - Only nodes listed in `expandedBranches` expand further hops.
 * - Structural (`contains`) edges can be hidden without altering the main canvas.
 */
export function buildBottomLineageSnapshot(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  centerId: string | null,
  options?: {
    expandedBranches?: ReadonlySet<string>;
    showStructural?: boolean;
    expandAll?: boolean;
    maxHops?: number;
  },
): BottomLineageSnapshot {
  if (!centerId || !items.has(centerId)) {
    return {
      centerId: null,
      nodes: [],
      edges: [],
      hiddenStructuralCount: 0,
      totalSemanticEdgeCount: 0,
      columns: [],
    };
  }

  const expandedBranches = options?.expandedBranches ?? new Set<string>();
  const showStructural = options?.showStructural ?? false;
  const expandAll = options?.expandAll ?? false;
  const maxHops = options?.maxHops ?? 6;

  // Build candidate edges (filtering structural if toggled off).
  let hiddenStructuralCount = 0;
  const allEdges: BottomLineageEdge[] = [];
  const adj = new Map<string, Array<{ edge: BottomLineageEdge; other: string; dir: 1 | -1 }>>();

  const pushAdj = (id: string, entry: { edge: BottomLineageEdge; other: string; dir: 1 | -1 }) => {
    const list = adj.get(id);
    if (list) {
      list.push(entry);
    } else {
      adj.set(id, [entry]);
    }
  };

  for (const rel of relations.values()) {
    const src = items.get(rel.sourceId);
    const dst = items.get(rel.targetId);
    if (!src || !dst || src.id === dst.id) {
      continue;
    }
    const layer = classifyRelationLayer(rel.kind);
    const isDirOrigin =
      src.kind === 'folder' ||
      src.kind === 'group' ||
      dst.kind === 'folder' ||
      dst.kind === 'group';

    if (layer === 'structural' && !showStructural) {
      hiddenStructuralCount += 1;
      continue;
    }

    const edge: BottomLineageEdge = {
      id: rel.id,
      sourceId: rel.sourceId,
      targetId: rel.targetId,
      kind: rel.kind,
      layer,
      label: rel.label,
      isDirOrigin,
    };
    allEdges.push(edge);
    pushAdj(rel.sourceId, { edge, other: rel.targetId, dir: 1 });
    pushAdj(rel.targetId, { edge, other: rel.sourceId, dir: -1 });
  }

  // BFS: center always expands 1 hop; other nodes only expand if in `expandedBranches`.
  const hopById = new Map<string, number>([[centerId, 0]]);
  const expandedVisited = new Set<string>();
  const includedEdgeIds = new Set<string>();
  const includedEdges: BottomLineageEdge[] = [];
  const queue: string[] = [centerId];

  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (expandedVisited.has(curr)) {
      continue;
    }
    const currHop = hopById.get(curr) ?? 0;
    const shouldExpand = expandAll || curr === centerId || expandedBranches.has(curr);
    if (!shouldExpand || Math.abs(currHop) >= maxHops) {
      continue;
    }
    expandedVisited.add(curr);

    for (const { edge, other, dir } of adj.get(curr) ?? []) {
      if (!includedEdgeIds.has(edge.id)) {
        includedEdgeIds.add(edge.id);
        includedEdges.push(edge);
      }
      if (!hopById.has(other)) {
        hopById.set(other, currHop + dir);
      }
      if ((expandAll || expandedBranches.has(other)) && !expandedVisited.has(other)) {
        queue.push(other);
      }
    }
  }

  const nodes: BottomLineageNode[] = [];
  const colMap = new Map<number, BottomLineageNode[]>();

  for (const [id, hop] of hopById) {
    const item = items.get(id);
    if (!item) {
      continue;
    }
    const neighbors = adj.get(id) ?? [];
    const hasMoreNeighbors = neighbors.some(({ other }) => !hopById.has(other));
    const node: BottomLineageNode = {
      id,
      item,
      hop,
      isExpanded: id === centerId || expandedBranches.has(id),
      hasMoreNeighbors,
      parentDirLabel: extractParentDirLabel(item),
    };
    nodes.push(node);
    const col = colMap.get(hop);
    if (col) {
      col.push(node);
    } else {
      colMap.set(hop, [node]);
    }
  }

  const columns = Array.from(colMap.entries())
    .sort(([a], [b]) => a - b)
    .map(([hop, list]) => ({
      hop,
      nodes: list.sort((a, b) => a.item.title.localeCompare(b.item.title)),
    }));

  const totalSemanticEdgeCount = allEdges.filter((e) => e.layer !== 'structural').length;

  return {
    centerId,
    nodes,
    edges: includedEdges,
    hiddenStructuralCount,
    totalSemanticEdgeCount,
    columns,
  };
}

/**
 * Pure derived aggregation grouping cross-directory file relations into
 * `(sourceDir, targetDir)` pairs. Excludes structural edges and same-folder links.
 */
export function deriveDirectoryPairs(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
): DirectoryPairGroup[] {
  const groups = new Map<string, DirectoryPairGroup>();

  for (const rel of relations.values()) {
    const layer = classifyRelationLayer(rel.kind);
    if (layer === 'structural') {
      continue;
    }
    const src = items.get(rel.sourceId);
    const dst = items.get(rel.targetId);
    if (!src || !dst || src.id === dst.id) {
      continue;
    }
    // Skip direct folder-to-folder links; keep file-level cross-directory pairs.
    const srcIsDir = src.kind === 'folder' || src.kind === 'group';
    const dstIsDir = dst.kind === 'folder' || dst.kind === 'group';
    if (srcIsDir || dstIsDir) {
      continue;
    }

    const srcDir = getDirIdentity(src, items);
    const dstDir = getDirIdentity(dst, items);
    if (!srcDir || !dstDir || srcDir.key === dstDir.key) {
      continue;
    }

    const key = `${srcDir.key}→${dstDir.key}`;
    const pair: DirectoryFilePair = {
      relationId: rel.id,
      sourceId: src.id,
      targetId: dst.id,
      sourceTitle: src.title,
      targetTitle: dst.title,
      kind: rel.kind,
      layer,
      label: rel.label,
    };

    const existing = groups.get(key);
    if (existing) {
      existing.pairs.push(pair);
    } else {
      groups.set(key, {
        key,
        sourceDirKey: srcDir.key,
        targetDirKey: dstDir.key,
        sourceDirLabel: srcDir.label,
        targetDirLabel: dstDir.label,
        pairs: [pair],
      });
    }
  }

  return Array.from(groups.values()).sort(
    (a, b) =>
      b.pairs.length - a.pairs.length ||
      a.sourceDirLabel.localeCompare(b.sourceDirLabel),
  );
}
