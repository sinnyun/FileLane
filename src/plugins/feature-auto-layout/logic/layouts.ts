import {
  forceLayout,
  gridLayout,
  layeredLayout,
  radialLayout,
  treeLayout,
} from '@realflow/core';
import { hierarchy, tree } from 'd3-hierarchy';
import { layoutFromMap } from 'entitree-flex';
import { layout as dagreAutoLayout } from 'react-flow-auto-layout';
import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, Point2D, Size2D } from '@shared/domain';
import type {
  AutoLayoutAlgorithm,
  AutoLayoutDirection,
  AutoLayoutOptions,
  AutoLayoutResult,
  LayoutInput,
  LayoutPositions,
} from '../types';
import { computeElkLayout } from './elk';

export const DEFAULT_NODE_GAP = 48;
export const DEFAULT_RANK_GAP = 96;
export const DEFAULT_FORCE_ITERATIONS = 250;
export const DEFAULT_FORCE_LINK_DISTANCE = 180;

const D3_VIRTUAL_ROOT_ID = '__filelane_auto_layout_d3_root__';
const ENTITREE_VIRTUAL_ROOT_ID = '__filelane_auto_layout_entitree_root__';
const ENTITREE_MAX_PARENTS_PER_NODE = 2;

interface LayoutNode {
  id: string;
  width: number;
  height: number;
}

interface LayoutEdge {
  source: string;
  target: string;
}

function toLayoutNodes(items: CanvasItem[]): LayoutNode[] {
  return items.map((item) => ({
    id: item.id,
    width: Math.max(1, item.size.width),
    height: Math.max(1, item.size.height),
  }));
}

/** Deduplicated, self-loop-free, endpoint-validated edges in item order. */
function toLayoutEdges(items: CanvasItem[], relations: CanvasRelation[]): LayoutEdge[] {
  const ids = new Set(items.map((item) => item.id));
  const edges: LayoutEdge[] = [];
  const seen = new Set<string>();
  for (const relation of relations) {
    const { sourceId, targetId } = relation;
    if (sourceId === targetId || !ids.has(sourceId) || !ids.has(targetId)) {
      continue;
    }
    const key = `${sourceId}\u0000${targetId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    edges.push({ source: sourceId, target: targetId });
  }
  return edges;
}

export function isFinitePosition(position: Point2D | undefined): position is Point2D {
  return position !== undefined && Number.isFinite(position.x) && Number.isFinite(position.y);
}

function clampNonNegative(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

export function resolveDirection(
  direction: AutoLayoutDirection | undefined,
  fallback: AutoLayoutDirection = 'LR',
): AutoLayoutDirection {
  return direction ?? fallback;
}

/** @realflow/core layered (Sugiyama) layout; supports LR/RL/TB/BT. */
export function computeLayeredLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'direction' | 'nodeGap' | 'rankGap'> = {},
): LayoutPositions {
  return layeredLayout(toLayoutNodes(items), toLayoutEdges(items, relations), {
    direction: resolveDirection(options.direction, 'LR'),
    nodeGap: clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP),
    rankGap: clampNonNegative(options.rankGap, DEFAULT_RANK_GAP),
  });
}

/** @realflow/core tidy tree layout; supports LR/RL/TB/BT. */
export function computeTreeLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'direction' | 'nodeGap' | 'rankGap'> = {},
): LayoutPositions {
  return treeLayout(toLayoutNodes(items), toLayoutEdges(items, relations), {
    direction: resolveDirection(options.direction, 'TB'),
    nodeGap: clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP),
    rankGap: clampNonNegative(options.rankGap, DEFAULT_RANK_GAP),
  });
}

/** @realflow/core deterministic force-directed layout. */
export function computeForceLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'rankGap'> = {},
): LayoutPositions {
  return forceLayout(toLayoutNodes(items), toLayoutEdges(items, relations), {
    iterations: DEFAULT_FORCE_ITERATIONS,
    linkDistance: clampNonNegative(options.rankGap, DEFAULT_FORCE_LINK_DISTANCE),
    seed: 42,
  });
}

/** @realflow/core uniform grid layout. */
export function computeGridLayout(
  items: CanvasItem[],
  options: Pick<AutoLayoutOptions, 'nodeGap' | 'columns'> = {},
): LayoutPositions {
  const columns =
    typeof options.columns === 'number' && Number.isFinite(options.columns) && options.columns >= 1
      ? Math.floor(options.columns)
      : undefined;
  return gridLayout(toLayoutNodes(items), {
    columns,
    gap: clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP),
  });
}

/** @realflow/core concentric rings by BFS depth. */
export function computeRadialLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'rankGap'> = {},
): LayoutPositions {
  return radialLayout(toLayoutNodes(items), toLayoutEdges(items, relations), {
    ringGap: clampNonNegative(options.rankGap, DEFAULT_RANK_GAP),
  });
}

interface D3Datum {
  id: string;
  width: number;
  height: number;
  virtual: boolean;
}

/**
 * Variable-size tidy tree (Reingold–Tilford style) on d3-hierarchy.
 *
 * Relations are interpreted as parent -> child. A synthetic zero-size root
 * joins every forest root (nodes without incoming edges, plus one seed per
 * pure cycle) so disconnected components are laid out side by side. d3 is run
 * with unit `nodeSize` and a `separation` that returns the real pixel spacing
 * between variable-size siblings: `x` is the cross-axis center in pixels and
 * `y` is the depth index. Each node is then center-aligned in its rank band
 * and mapped to absolute top-left coordinates for all four directions.
 */
export function computeD3TreeLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'direction' | 'nodeGap' | 'rankGap'> = {},
): LayoutPositions {
  const positions: LayoutPositions = new Map();
  if (items.length === 0) {
    return positions;
  }
  const direction = resolveDirection(options.direction, 'TB');
  const nodeGap = clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP);
  const rankGap = clampNonNegative(options.rankGap, DEFAULT_RANK_GAP);

  const byId = new Map(items.map((item) => [item.id, item]));
  const edges = toLayoutEdges(items, relations);
  const outgoing = new Map<string, string[]>();
  const incomingCount = new Map<string, number>();
  for (const item of items) {
    outgoing.set(item.id, []);
    incomingCount.set(item.id, 0);
  }
  for (const edge of edges) {
    const list = outgoing.get(edge.source);
    if (!list || list.includes(edge.target)) {
      continue;
    }
    list.push(edge.target);
    incomingCount.set(edge.target, (incomingCount.get(edge.target) ?? 0) + 1);
  }

  // BFS/DFS forest: zero-indegree nodes first, then any unvisited item (cycle).
  const visited = new Set<string>();
  const rootIds: string[] = [];
  for (const item of items) {
    if ((incomingCount.get(item.id) ?? 0) === 0) {
      rootIds.push(item.id);
      visited.add(item.id);
    }
  }
  for (const item of items) {
    if (!visited.has(item.id)) {
      rootIds.push(item.id);
      visited.add(item.id);
    }
  }

  const buildSubtree = (id: string): D3Datum & { children: Array<D3Datum & { children: unknown[] }> } => {
    const item = byId.get(id);
    const width = item ? Math.max(1, item.size.width) : 0;
    const height = item ? Math.max(1, item.size.height) : 0;
    const node = {
      id,
      width,
      height,
      virtual: false,
      children: [] as Array<D3Datum & { children: unknown[] }>,
    };
    for (const targetId of outgoing.get(id) ?? []) {
      if (visited.has(targetId)) {
        continue;
      }
      visited.add(targetId);
      node.children.push(buildSubtree(targetId));
    }
    return node;
  };

  let virtualId = D3_VIRTUAL_ROOT_ID;
  while (byId.has(virtualId)) {
    virtualId = `${virtualId}_`;
  }
  type D3TreeNode = D3Datum & { children: D3TreeNode[] };
  const rootData: D3TreeNode = {
    id: virtualId,
    width: 0,
    height: 0,
    virtual: true,
    children: rootIds.map((id) => buildSubtree(id) as D3TreeNode),
  };

  const horizontal = direction === 'LR' || direction === 'RL';
  const reverse = direction === 'RL' || direction === 'BT';

  const root = hierarchy<D3TreeNode>(rootData, (datum) =>
    datum.children.length > 0 ? datum.children : null,
  );
  const crossSpanOf = (node: { data: D3TreeNode }): number =>
    horizontal ? node.data.height : node.data.width;
  const tidyTree = tree<D3TreeNode>()
    .nodeSize([1, 1])
    .separation((a, b) => (crossSpanOf(a) + crossSpanOf(b)) / 2 + nodeGap);
  // tree() returns a new point-node hierarchy; the input root is not mutated.
  const pointRoot = tidyTree(root);

  interface Placed {
    cross: number;
    depth: number;
    width: number;
    height: number;
  }
  const placed = new Map<string, Placed>();
  let minCross = Infinity;
  let maxDepth = 0;
  for (const node of pointRoot.descendants()) {
    if (node.data.virtual) {
      continue;
    }
    const { width, height } = node.data;
    const crossSize = horizontal ? height : width;
    // d3 `x` is the center on the cross axis; shift to its start edge.
    const cross = node.x - crossSize / 2;
    const depth = node.depth - 1;
    minCross = Math.min(minCross, cross);
    maxDepth = Math.max(maxDepth, depth);
    placed.set(node.data.id, { cross, depth, width, height });
  }
  if (placed.size === 0) {
    return positions;
  }

  const rankThickness: number[] = Array.from({ length: maxDepth + 1 }, () => 0);
  for (const entry of placed.values()) {
    const mainSize = horizontal ? entry.width : entry.height;
    rankThickness[entry.depth] = Math.max(rankThickness[entry.depth] ?? 0, mainSize);
  }
  const rankStart: number[] = [];
  let cursor = 0;
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    rankStart.push(cursor);
    cursor += (rankThickness[depth] ?? 0) + rankGap;
  }
  const totalMain = Math.max(0, cursor - rankGap);
  const crossShift = Number.isFinite(minCross) ? -minCross : 0;

  for (const [id, entry] of placed) {
    const mainSize = horizontal ? entry.width : entry.height;
    const band = rankThickness[entry.depth] ?? mainSize;
    let main = (rankStart[entry.depth] ?? 0) + (band - mainSize) / 2;
    if (reverse) {
      main = totalMain - main - mainSize;
    }
    const cross = entry.cross + crossShift;
    positions.set(id, horizontal ? { x: main, y: cross } : { x: cross, y: main });
  }
  return positions;
}

interface EntitreeEntry {
  id: string;
  width: number;
  height: number;
  children: string[];
  parents: string[];
}

/**
 * Multi-parent / side-node flexible tree layout via entitree-flex.
 *
 * Every relation is treated as parent -> child. A node may keep at most two
 * parents (the first two incoming relations), matching entitree's two-source
 * contour logic — extra parents (e.g. converging `derived`/`reference`
 * relations) are laid out through their other connections. When the graph has
 * multiple roots, disconnected components, or multi-parent nodes, a synthetic
 * 1x1 virtual root links all zero-parent nodes so entitree lays out the whole
 * forest in one coordinate system; the virtual node is discarded afterwards.
 *
 * entitree only knows 'vertical' (TB) and 'horizontal' (LR) orientations;
 * RL and BT are produced by mirroring within the bounding box.
 */
export function computeEntitreeLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'direction' | 'nodeGap' | 'rankGap'> = {},
): LayoutPositions {
  const positions: LayoutPositions = new Map();
  if (items.length === 0) {
    return positions;
  }
  const direction = resolveDirection(options.direction, 'TB');
  const orientation: 'vertical' | 'horizontal' =
    direction === 'LR' || direction === 'RL' ? 'horizontal' : 'vertical';
  const nodeGap = clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP);
  const rankGap = clampNonNegative(options.rankGap, DEFAULT_RANK_GAP);
  const fallback = (): LayoutPositions =>
    computeLayeredLayout(items, relations, { direction, nodeGap, rankGap });

  const byId = new Map(items.map((item) => [item.id, item]));
  const edges = toLayoutEdges(items, relations);
  const keptParents = new Map<string, string[]>();
  for (const item of items) {
    keptParents.set(item.id, []);
  }
  for (const edge of edges) {
    const list = keptParents.get(edge.target);
    if (!list || list.includes(edge.source) || list.length >= ENTITREE_MAX_PARENTS_PER_NODE) {
      continue;
    }
    list.push(edge.source);
  }
  const effectiveChildren = new Map<string, string[]>();
  for (const item of items) {
    effectiveChildren.set(item.id, []);
  }
  for (const item of items) {
    for (const parentId of keptParents.get(item.id) ?? []) {
      const list = effectiveChildren.get(parentId);
      if (list && !list.includes(item.id)) {
        list.push(item.id);
      }
    }
  }

  const zeroParentIds: string[] = [];
  let hasMultiParent = false;
  for (const item of items) {
    const count = keptParents.get(item.id)?.length ?? 0;
    if (count === 0) {
      zeroParentIds.push(item.id);
    } else if (count > 1) {
      hasMultiParent = true;
    }
  }
  // Non-parented nodes that are unreachable from any zero-parent root (pure
  // cycles) are also attached to the virtual root so they get positions.
  const needsVirtualRoot = hasMultiParent || zeroParentIds.length !== 1;

  let virtualId = ENTITREE_VIRTUAL_ROOT_ID;
  while (byId.has(virtualId)) {
    virtualId = `${virtualId}_`;
  }

  const map: Record<string, EntitreeEntry> = {};
  for (const item of items) {
    map[item.id] = {
      id: item.id,
      width: Math.max(1, item.size.width),
      height: Math.max(1, item.size.height),
      children: effectiveChildren.get(item.id) ?? [],
      parents: keptParents.get(item.id) ?? [],
    };
  }

  let rootId = zeroParentIds[0] ?? items[0]?.id ?? '';
  if (needsVirtualRoot) {
    const rootChildren = [...zeroParentIds];
    const rootsForVirtual = rootChildren.length > 0 ? rootChildren : [rootId];
    for (const childId of rootsForVirtual) {
      const entry = map[childId];
      if (entry && !entry.parents.includes(virtualId)) {
        entry.parents = [virtualId, ...entry.parents];
      }
    }
    map[virtualId] = {
      id: virtualId,
      width: 1,
      height: 1,
      children: rootsForVirtual,
      parents: [],
    };
    rootId = virtualId;
  }

  const firstDegreeSpacing = Math.max(8, nodeGap / 2);
  const secondDegreeSpacing = Math.max(firstDegreeSpacing + 8, nodeGap);
  const sourceTargetSpacing = Math.max(24, rankGap);

  let result: ReturnType<typeof layoutFromMap<EntitreeEntry>>;
  try {
    result = layoutFromMap(rootId, map, {
      clone: true,
      orientation,
      firstDegreeSpacing,
      secondDegreeSpacing,
      sourceTargetSpacing,
      nodeWidth: 180,
      nodeHeight: 140,
      targetsAccessor: 'children',
      sourcesAccessor: 'parents',
    });
  } catch {
    return fallback();
  }

  // entitree can emit a node once per parent path; keep the first occurrence
  // so every item receives exactly one deterministic slot.
  interface Slot {
    x: number;
    y: number;
    width: number;
    height: number;
  }
  const placed = new Map<string, Slot>();
  for (const node of result.nodes) {
    const id = String(node.id);
    if (id === virtualId || placed.has(id)) {
      continue;
    }
    const width = typeof node.width === 'number' && node.width > 0 ? node.width : 1;
    const height = typeof node.height === 'number' && node.height > 0 ? node.height : 1;
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) {
      continue;
    }
    placed.set(id, { x: node.x, y: node.y, width, height });
  }
  if (placed.size === 0) {
    return fallback();
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const entry of placed.values()) {
    minX = Math.min(minX, entry.x);
    minY = Math.min(minY, entry.y);
    maxX = Math.max(maxX, entry.x + entry.width);
    maxY = Math.max(maxY, entry.y + entry.height);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const reverseX = direction === 'RL';
  const reverseY = direction === 'BT';
  for (const [id, entry] of placed) {
    let x = entry.x - minX;
    let y = entry.y - minY;
    if (reverseX) {
      x = spanX - (x + entry.width);
    }
    if (reverseY) {
      y = spanY - (y + entry.height);
    }
    positions.set(id, { x, y });
  }
  return positions;
}

/**
 * Dagre layout for variable-size cards via react-flow-auto-layout's pure
 * `layout()` helper (real bounding-box centering, straightened linear chains,
 * preserved fan-out order). LR/TB are native; RL/BT mirror the result within
 * its bounding box. Falls back to the layered layout if dagre throws.
 */
export function computeDagreLayout(
  items: CanvasItem[],
  relations: CanvasRelation[],
  options: Pick<AutoLayoutOptions, 'direction' | 'nodeGap' | 'rankGap'> = {},
): LayoutPositions {
  const direction = resolveDirection(options.direction, 'LR');
  const nodeGap = clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP);
  const rankGap = clampNonNegative(options.rankGap, DEFAULT_RANK_GAP);
  const vertical = direction === 'TB' || direction === 'BT';
  const fallback = (): LayoutPositions =>
    computeLayeredLayout(items, relations, { direction, nodeGap, rankGap });

  try {
    const nodes = items.map((item) => ({
      id: item.id,
      position: { x: 0, y: 0 },
      data: {},
      width: Math.max(1, item.size.width),
      height: Math.max(1, item.size.height),
    }));
    const edges = toLayoutEdges(items, relations).map((edge, index) => ({
      id: `auto-layout-dagre-edge-${index}`,
      source: edge.source,
      target: edge.target,
    }));
    const laidOut = dagreAutoLayout(nodes, edges, {
      sizeOf: (node) => ({
        width: node.width ?? 1,
        height: node.height ?? 1,
      }),
      vertical,
      nodeSep: nodeGap,
      rankSep: rankGap,
    });
    const raw = new Map<string, Point2D>();
    for (const node of laidOut) {
      if (isFinitePosition(node.position)) {
        raw.set(node.id, { x: node.position.x, y: node.position.y });
      }
    }
    if (raw.size === 0) {
      return fallback();
    }

    // Normalize to the layout bounding box start; mirror for RL/BT.
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const item of items) {
      const pos = raw.get(item.id);
      if (!pos) {
        continue;
      }
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + item.size.width);
      maxY = Math.max(maxY, pos.y + item.size.height);
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const positions: LayoutPositions = new Map();
    for (const item of items) {
      const pos = raw.get(item.id);
      if (!pos) {
        continue;
      }
      const x = pos.x - minX;
      const y = pos.y - minY;
      positions.set(item.id, {
        x: direction === 'RL' ? spanX - (x + item.size.width) : x,
        y: direction === 'BT' ? spanY - (y + item.size.height) : y,
      });
    }
    return positions;
  } catch {
    return fallback();
  }
}

/**
 * Pure dispatch: computes absolute top-left positions for the given input and
 * algorithm. Async only because ELK is lazily loaded; never mutates `input`.
 */
export async function computeAutoLayout(
  input: LayoutInput,
  options: AutoLayoutOptions,
): Promise<LayoutPositions> {
  const { items, relations } = input;
  if (items.length === 0) {
    return new Map();
  }
  switch (options.algorithm) {
    case 'layered':
      return computeLayeredLayout(items, relations, options);
    case 'tree':
      return computeTreeLayout(items, relations, options);
    case 'force':
      return computeForceLayout(items, relations, options);
    case 'grid':
      return computeGridLayout(items, options);
    case 'radial':
      return computeRadialLayout(items, relations, options);
    case 'd3-tree':
      return computeD3TreeLayout(items, relations, options);
    case 'entitree':
      return computeEntitreeLayout(items, relations, options);
    case 'dagre':
      return computeDagreLayout(items, relations, options);
    case 'elk': {
      const result = await computeElkLayout(input, {
        direction: resolveDirection(options.direction, 'LR'),
        nodeGap: clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP),
        rankGap: clampNonNegative(options.rankGap, DEFAULT_RANK_GAP),
      });
      return result.positions;
    }
    default:
      return computeLayeredLayout(items, relations, options);
  }
}

/**
 * Builds commitGraph patches for every positioned item. Items without a finite
 * position are skipped. An optional `sizes` map (used by ELK containers) adds
 * a size patch next to the position patch.
 */
export function buildAutoLayoutPatches(
  items: CanvasItem[],
  positions: LayoutPositions,
  sizes?: ReadonlyMap<string, Size2D>,
): Array<{ id: string } & Partial<CanvasItem>> {
  const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
  for (const item of items) {
    const position = positions.get(item.id);
    const size = sizes?.get(item.id);
    if (!isFinitePosition(position)) {
      continue;
    }
    const patch: { id: string } & Partial<CanvasItem> = {
      id: item.id,
      position: { x: position.x, y: position.y },
    };
    if (
      size &&
      Number.isFinite(size.width) &&
      Number.isFinite(size.height) &&
      size.width > 0 &&
      size.height > 0
    ) {
      patch.size = { width: size.width, height: size.height };
    }
    patches.push(patch);
  }
  return patches;
}

function roundValue(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundPatch(patch: { id: string } & Partial<CanvasItem>): { id: string } & Partial<CanvasItem> {
  const result: { id: string } & Partial<CanvasItem> = { id: patch.id };
  if (patch.position) {
    result.position = { x: roundValue(patch.position.x), y: roundValue(patch.position.y) };
  }
  if (patch.size) {
    result.size = { width: roundValue(patch.size.width), height: roundValue(patch.size.height) };
  }
  return result;
}

/**
 * Computes and applies an auto layout as ONE undoable commit, then asks the
 * workspace to fit the viewport (`intent:fit-view`).
 *
 * - When `ids` is provided with at least 2 matching items, only those items
 *   (and relations whose endpoints both participate) are laid out; other items
 *   are untouched. Otherwise the whole graph is laid out.
 * - For ELK, container groups additionally receive a `size` patch.
 */
export async function applyAutoLayout(
  ctx: Context,
  options: AutoLayoutOptions,
  ids?: string[],
): Promise<AutoLayoutResult> {
  const state = ctx.canvasState.getState();
  const allItems = Array.from(state.items.values()).filter(item=>!ctx.canvasState.isGeometryConstrained(item.id));
  const allRelations = Array.from(state.relations.values());

  let items = allItems;
  let relations = allRelations;
  let scopedOrigin: Point2D | null = null;
  if (ids && ids.length >= 2) {
    const scope = new Set(ids);
    const scopedItems = allItems.filter((item) => scope.has(item.id));
    if(scopedItems.length<2&&ids.some(id=>ctx.canvasState.isGeometryConstrained(id)))return {patches:[],algorithm:options.algorithm};
    if (scopedItems.length >= 2) {
      items = scopedItems;
      const scopeIds = new Set(items.map((item) => item.id));
      relations = allRelations.filter(
        (relation) => scopeIds.has(relation.sourceId) && scopeIds.has(relation.targetId),
      );
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      for (const item of items) {
        minX = Math.min(minX, item.position.x);
        minY = Math.min(minY, item.position.y);
      }
      if (Number.isFinite(minX) && Number.isFinite(minY)) {
        scopedOrigin = { x: minX, y: minY };
      }
    }
  }

  if (items.length === 0) {
    return { patches: [], algorithm: options.algorithm };
  }

  let positions: LayoutPositions;
  let sizes: Map<string, Size2D> | undefined;
  if (options.algorithm === 'elk') {
    const elkResult = await computeElkLayout(
      { items, relations },
      {
        direction: resolveDirection(options.direction, 'LR'),
        nodeGap: clampNonNegative(options.nodeGap, DEFAULT_NODE_GAP),
        rankGap: clampNonNegative(options.rankGap, DEFAULT_RANK_GAP),
      },
    );
    positions = elkResult.positions;
    sizes = elkResult.sizes;
  } else {
    positions = await computeAutoLayout({ items, relations }, options);
  }

  if (scopedOrigin) {
    const shifted: LayoutPositions = new Map();
    for (const [id, pos] of positions) {
      shifted.set(id, { x: pos.x + scopedOrigin.x, y: pos.y + scopedOrigin.y });
    }
    positions = shifted;
  }

  const patches = buildAutoLayoutPatches(items, positions, sizes).map(roundPatch);
  // Preserve the relative geometry of an arranged free-node batch. If any planned
  // card overlaps a reserved region, translate the entire batch to its right.
  // The workbench registers its real outer bounds, including the empty state.
  const exclusions=ctx.canvasState.getLayoutExclusions().sort((a,b)=>a.position.x-b.position.x);
  const byId=new Map(items.map(item=>[item.id,item]));
  let avoidsReserved=false;
  for(const region of exclusions){
    const proposed=patches.flatMap(p=>{
      const item=byId.get(p.id);
      if(!item)return [];
      return [{patch:p,position:p.position??item.position,size:p.size??item.size}];
    });
    const edge=region.position.x+region.size.width;
    const bottom=region.position.y+region.size.height;
    if(!proposed.some(({position,size})=>position.x<edge&&position.x+size.width>region.position.x&&
      position.y<bottom&&position.y+size.height>region.position.y))continue;
    const minX=Math.min(...proposed.map(p=>p.position.x));
    const shift=Math.ceil(edge+Math.max(48,options.nodeGap??48)-minX);
    for(const entry of proposed)entry.patch.position={x:entry.position.x+shift,y:entry.position.y};
    avoidsReserved=true;
  }
  if (patches.length > 0) {
    ctx.canvasState.commitGraph({ patches, ...(avoidsReserved?{layoutApplied:true}:{}) });
  }
  ctx.emit('intent:fit-view', { padding: 0.2 });
  return { patches, algorithm: options.algorithm };
}

export type { AutoLayoutAlgorithm };
