import type { Size2D } from '@shared/domain';
import type { ElkExtendedEdge, ElkNode, ELK } from 'elkjs/lib/elk.bundled.js';
import type { AutoLayoutDirection, LayoutInput, LayoutPositions } from '../types';

const ELK_DIRECTIONS: Record<AutoLayoutDirection, string> = {
  LR: 'RIGHT',
  RL: 'LEFT',
  TB: 'DOWN',
  BT: 'UP',
};

const ROOT_ID = '__filelane_auto_layout_root__';
const GROUP_PADDING = '[top=36,left=16,bottom=16,right=16]';
const ROOT_PADDING = '[top=0,left=0,bottom=0,right=0]';

export interface ElkLayoutResult {
  positions: LayoutPositions;
  sizes: Map<string, Size2D>;
}

export interface ElkLayoutOptions {
  direction: AutoLayoutDirection;
  nodeGap: number;
  rankGap: number;
}

let elkInstancePromise: Promise<ELK> | null = null;

/**
 * Lazily loads the bundled ELK engine (code-split chunk, fake worker in-process)
 * and keeps a single instance for all subsequent layouts.
 */
async function getElkInstance(): Promise<ELK> {
  if (!elkInstancePromise) {
    elkInstancePromise = import('elkjs/lib/elk.bundled.js')
      .then((mod) => {
        const candidate: unknown = mod.default;
        if (typeof candidate === 'function') {
          return new (candidate as new () => ELK)();
        }
        const nested = (candidate as { default?: unknown } | null)?.default;
        if (typeof nested === 'function') {
          return new (nested as new () => ELK)();
        }
        throw new Error('elkjs bundled constructor is unavailable');
      })
      .catch((err: unknown) => {
        elkInstancePromise = null;
        throw err;
      });
  }
  return elkInstancePromise;
}

function isContainerKind(kind: string): boolean {
  return kind === 'group' || kind === 'folder';
}

/**
 * Layered layout through ELK with `INCLUDE_CHILDREN` hierarchy handling.
 *
 * Items of kind `group` / `folder` that are referenced through `parentGroupId`
 * by at least one other item become ELK containers; their children are laid out
 * relative to the container and the container is resized to wrap them (plus
 * padding). Items without children stay regular leaf nodes. `CanvasItem.position`
 * is always absolute, so relative ELK coordinates are converted to world space
 * by accumulating parent offsets while walking the result tree.
 */
export async function computeElkLayout(
  input: LayoutInput,
  options: ElkLayoutOptions,
): Promise<ElkLayoutResult> {
  const positions: LayoutPositions = new Map();
  const sizes = new Map<string, Size2D>();
  const { items, relations } = input;
  if (items.length === 0) {
    return { positions, sizes };
  }

  const itemById = new Map<string, (typeof items)[number]>();
  for (const item of items) {
    itemById.set(item.id, item);
  }
  let rootId = ROOT_ID;
  let rootSuffix = 0;
  while (itemById.has(rootId)) {
    rootSuffix += 1;
    rootId = `${ROOT_ID}_${rootSuffix}`;
  }

  // Direct children of each container candidate (`group` / `folder` items only).
  const childrenByParent = new Map<string, Array<(typeof items)[number]>>();
  for (const item of items) {
    const parentId = item.parentGroupId;
    if (!parentId || parentId === item.id) {
      continue;
    }
    const parent = itemById.get(parentId);
    if (!parent || !isContainerKind(parent.kind)) {
      continue;
    }
    let kids = childrenByParent.get(parentId);
    if (!kids) {
      kids = [];
      childrenByParent.set(parentId, kids);
    }
    kids.push(item);
  }

  const nestedIds = new Set<string>();
  for (const kids of childrenByParent.values()) {
    for (const kid of kids) {
      nestedIds.add(kid.id);
    }
  }

  // Nested item id -> container id in the final ELK hierarchy.
  const elkParent = new Map<string, string>();
  // Groups that actually ended up with at least one ELK child (and thus get a size patch).
  const actualContainers = new Set<string>();
  const built = new Set<string>();

  const buildNode = (item: (typeof items)[number], ancestors: Set<string>): ElkNode => {
    built.add(item.id);
    const candidateKids = childrenByParent.get(item.id);
    const kids =
      candidateKids && candidateKids.length > 0
        ? candidateKids.filter((kid) => !ancestors.has(kid.id) && !built.has(kid.id))
        : [];

    if (kids.length === 0) {
      return {
        id: item.id,
        width: Math.max(1, item.size.width),
        height: Math.max(1, item.size.height),
      };
    }

    const nextAncestors = new Set(ancestors);
    nextAncestors.add(item.id);
    const childNodes: ElkNode[] = [];
    for (const kid of kids) {
      if (built.has(kid.id)) {
        continue;
      }
      elkParent.set(kid.id, item.id);
      childNodes.push(buildNode(kid, nextAncestors));
    }

    if (childNodes.length === 0) {
      // Only cycle-blocked children were present: degrade to a leaf node.
      return {
        id: item.id,
        width: Math.max(1, item.size.width),
        height: Math.max(1, item.size.height),
      };
    }

    actualContainers.add(item.id);
    return {
      id: item.id,
      layoutOptions: {
        'elk.padding': GROUP_PADDING,
        'elk.spacing.nodeNode': String(options.nodeGap),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(options.rankGap),
      },
      children: childNodes,
    };
  };

  const rootNodes: ElkNode[] = [];
  for (const item of items) {
    if (nestedIds.has(item.id)) {
      continue;
    }
    rootNodes.push(buildNode(item, new Set()));
  }
  // Groups caught in a parentGroupId cycle are unreachable from the roots above;
  // promote the first unbuilt item of each cycle to a root-level node.
  for (const item of items) {
    if (!built.has(item.id)) {
      rootNodes.push(buildNode(item, new Set([item.id])));
    }
  }

  const isAncestor = (candidateId: string, nodeId: string): boolean => {
    let current = elkParent.get(nodeId);
    let guard = 0;
    while (current && guard < 64) {
      if (current === candidateId) {
        return true;
      }
      current = elkParent.get(current);
      guard += 1;
    }
    return false;
  };

  const edges: ElkExtendedEdge[] = [];
  const seenPairs = new Set<string>();
  let edgeIndex = 0;
  for (const relation of relations) {
    const { sourceId, targetId } = relation;
    if (sourceId === targetId || !itemById.has(sourceId) || !itemById.has(targetId)) {
      continue;
    }
    // Edges between a container and its own descendant are hierarchical
    // containment, not flow edges; ELK cannot route them reliably.
    if (isAncestor(sourceId, targetId) || isAncestor(targetId, sourceId)) {
      continue;
    }
    const pairKey = `${sourceId}\u0000${targetId}`;
    if (seenPairs.has(pairKey)) {
      continue;
    }
    seenPairs.add(pairKey);
    edges.push({
      id: `auto-layout-edge-${edgeIndex}`,
      sources: [sourceId],
      targets: [targetId],
    });
    edgeIndex += 1;
  }

  const rootGraph: ElkNode = {
    id: rootId,
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': ELK_DIRECTIONS[options.direction],
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.padding': ROOT_PADDING,
      'elk.spacing.nodeNode': String(options.nodeGap),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(options.rankGap),
    },
    children: rootNodes,
    edges,
  };

  const elk = await getElkInstance();
  const laidOut = await elk.layout(rootGraph);

  const visit = (node: ElkNode, offsetX: number, offsetY: number, isRoot: boolean): void => {
    const nodeX = offsetX + (node.x ?? 0);
    const nodeY = offsetY + (node.y ?? 0);
    if (!isRoot) {
      if (Number.isFinite(nodeX) && Number.isFinite(nodeY)) {
        positions.set(node.id, { x: nodeX, y: nodeY });
      }
      if (actualContainers.has(node.id)) {
        const width = node.width;
        const height = node.height;
        if (
          typeof width === 'number' &&
          typeof height === 'number' &&
          Number.isFinite(width) &&
          Number.isFinite(height) &&
          width > 0 &&
          height > 0
        ) {
          sizes.set(node.id, { width, height });
        }
      }
    }
    const childOffsetX = isRoot ? 0 : nodeX;
    const childOffsetY = isRoot ? 0 : nodeY;
    for (const child of node.children ?? []) {
      visit(child, childOffsetX, childOffsetY, false);
    }
  };
  visit(laidOut, 0, 0, true);

  return { positions, sizes };
}
