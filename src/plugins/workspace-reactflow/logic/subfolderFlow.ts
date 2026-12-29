import type { CanvasItem, CanvasRelation, Point2D } from '@shared/domain';

export const SUBFOLDER_COLUMN_GAP = 96;
export const SUBFOLDER_ROW_GAP = 32;
export const DEFAULT_SUBFOLDER_NODE_WIDTH = 320;
export const DEFAULT_SUBFOLDER_NODE_HEIGHT = 210;
export const FOLDER_CAPSULE_SIZE = { width: 200, height: 44 };

/** Toggle the folder's presentation while keeping its connected subtree intact. */
export function buildToggleFolderCapsulePlan(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  itemId: string,
): Array<{ id: string } & Partial<CanvasItem>> {
  const item = items.get(itemId);
  if (!isFolderLike(item)) {
    return [];
  }
  const metadata = { ...item.metadata };
  let size = FOLDER_CAPSULE_SIZE;
  if (metadata.folderCapsule === true) {
    const width = metadata.folderCapsuleWidth;
    const height = metadata.folderCapsuleHeight;
    size = {
      width:
        typeof width === 'number' && Number.isFinite(width) && width > 0
          ? width
          : DEFAULT_SUBFOLDER_NODE_WIDTH,
      height:
        typeof height === 'number' && Number.isFinite(height) && height > 0
          ? height
          : DEFAULT_SUBFOLDER_NODE_HEIGHT,
    };
    // Graph patches merge metadata, so explicitly clear the persisted flags.
    metadata.folderCapsule = false;
    metadata.folderCapsuleWidth = null;
    metadata.folderCapsuleHeight = null;
  } else {
    metadata.folderCapsule = true;
    metadata.folderCapsuleWidth = item.size.width;
    metadata.folderCapsuleHeight = item.size.height;
  }
  const nextItems = new Map(items);
  nextItems.set(itemId, { ...item, size, metadata });
  const patches: Array<{ id: string } & Partial<CanvasItem>> = [{ id: itemId, size, metadata }];
  for (const [id, position] of computeSubfolderTreeLayout(nextItems, relations, itemId)) {
    const current = nextItems.get(id);
    if (
      current &&
      (Math.round(current.position.x) !== position.x ||
        Math.round(current.position.y) !== position.y)
    ) {
      patches.push({ id, position });
    }
  }
  return patches;
}

const MAX_TREE_GUARD = 200;

function isFolderLike(item: CanvasItem | undefined): item is CanvasItem {
  return item !== undefined && (item.kind === 'folder' || item.kind === 'group');
}

function isExpandedSubfolderNode(item: CanvasItem | undefined): item is CanvasItem {
  return isFolderLike(item) && item.metadata.expandedSubfolder === true;
}

function getExpandedOrder(item: CanvasItem): number {
  return typeof item.metadata.expandedOrder === 'number' &&
    Number.isFinite(item.metadata.expandedOrder)
    ? item.metadata.expandedOrder
    : Number.MAX_SAFE_INTEGER;
}

function isSubfolderTreeEdge(rel: CanvasRelation, items: ReadonlyMap<string, CanvasItem>): boolean {
  if (rel.kind !== 'contains' || rel.sourceId === rel.targetId) {
    return false;
  }
  const source = items.get(rel.sourceId);
  const target = items.get(rel.targetId);
  if (!isFolderLike(source) || !isExpandedSubfolderNode(target)) {
    return false;
  }
  // If the target records a specific origin folder, follow only that edge as
  // the primary tree parent so cross-links cannot create ambiguous parents.
  const origin = target.metadata.expandedFromFolderId;
  if (typeof origin === 'string' && origin.length > 0 && origin !== rel.sourceId) {
    return false;
  }
  return true;
}

interface SubfolderTreeAdjacency {
  childrenByParent: Map<string, string[]>;
  parentByChild: Map<string, string>;
}

function buildSubfolderTreeAdjacency(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
): SubfolderTreeAdjacency {
  const childrenByParent = new Map<string, string[]>();
  const parentByChild = new Map<string, string>();

  for (const rel of relations.values()) {
    if (!isSubfolderTreeEdge(rel, items)) {
      continue;
    }
    if (parentByChild.has(rel.targetId)) {
      continue;
    }
    parentByChild.set(rel.targetId, rel.sourceId);
    const list = childrenByParent.get(rel.sourceId);
    if (list) {
      list.push(rel.targetId);
    } else {
      childrenByParent.set(rel.sourceId, [rel.targetId]);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((aId, bId) => {
      const a = items.get(aId);
      const b = items.get(bId);
      if (!a || !b) {
        return 0;
      }
      const orderDiff = getExpandedOrder(a) - getExpandedOrder(b);
      if (orderDiff !== 0) {
        return orderDiff;
      }
      const yDiff = a.position.y - b.position.y;
      if (yDiff !== 0) {
        return yDiff;
      }
      return a.title.localeCompare(b.title);
    });
  }

  return { childrenByParent, parentByChild };
}

/**
 * Walks upward along expanded-subfolder `contains` edges to find the anchored
 * root folder of the flowchart tree containing `nodeId`. Cycle-safe.
 */
export function findSubfolderTreeRoot(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  nodeId: string,
): string {
  const { parentByChild } = buildSubfolderTreeAdjacency(items, relations);
  let current = nodeId;
  const visited = new Set<string>([current]);
  for (let i = 0; i < MAX_TREE_GUARD; i += 1) {
    const parent = parentByChild.get(current);
    if (!parent || visited.has(parent)) {
      break;
    }
    visited.add(parent);
    current = parent;
  }
  return current;
}

/**
 * Computes collision-free horizontal flowchart positions for the entire
 * expanded subfolder tree containing `anchorId`.
 *
 * - Keeps the root folder anchored at its current `(x, y)` position.
 * - Places direct children in a column `columnGap` px to the right of their parent.
 * - Allocates each subtree its full vertical height bottom-up so sibling
 *   branches and multi-level nested expansions never overlap.
 */
export function computeSubfolderTreeLayout(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  anchorId: string,
  options?: { columnGap?: number; rowGap?: number },
): Map<string, Point2D> {
  const columnGap = options?.columnGap ?? SUBFOLDER_COLUMN_GAP;
  const rowGap = options?.rowGap ?? SUBFOLDER_ROW_GAP;
  const adj = buildSubfolderTreeAdjacency(items, relations);

  let rootId = anchorId;
  const seenUp = new Set<string>([rootId]);
  for (let i = 0; i < MAX_TREE_GUARD; i += 1) {
    const parent = adj.parentByChild.get(rootId);
    if (!parent || seenUp.has(parent)) {
      break;
    }
    seenUp.add(parent);
    rootId = parent;
  }

  const rootItem = items.get(rootId);
  if (!rootItem) {
    return new Map();
  }

  const subtreeHeights = new Map<string, number>();
  const visiting = new Set<string>();

  const measureSubtree = (id: string): number => {
    const cached = subtreeHeights.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const item = items.get(id);
    if (!item || visiting.has(id)) {
      return 0;
    }
    visiting.add(id);
    const children = (adj.childrenByParent.get(id) ?? []).filter((cid) => !visiting.has(cid));
    let height = Math.max(1, item.size.height);
    if (children.length > 0) {
      let childrenTotal = 0;
      for (let i = 0; i < children.length; i += 1) {
        childrenTotal += measureSubtree(children[i]!);
        if (i > 0) {
          childrenTotal += rowGap;
        }
      }
      height = Math.max(height, childrenTotal);
    }
    visiting.delete(id);
    subtreeHeights.set(id, height);
    return height;
  };

  measureSubtree(rootId);

  const relativePositions = new Map<string, Point2D>();
  const placed = new Set<string>();

  const placeSubtree = (id: string, x: number, bandTop: number): void => {
    const item = items.get(id);
    if (!item || placed.has(id)) {
      return;
    }
    placed.add(id);
    const bandHeight = subtreeHeights.get(id) ?? item.size.height;
    const nodeY = bandTop + (bandHeight - item.size.height) / 2;
    relativePositions.set(id, { x, y: nodeY });

    const children = (adj.childrenByParent.get(id) ?? []).filter((cid) => !placed.has(cid));
    if (children.length === 0) {
      return;
    }
    let childrenTotal = 0;
    for (let i = 0; i < children.length; i += 1) {
      childrenTotal +=
        subtreeHeights.get(children[i]!) ?? items.get(children[i]!)?.size.height ?? 0;
      if (i > 0) {
        childrenTotal += rowGap;
      }
    }
    const childX = x + item.size.width + columnGap;
    let cursorY = bandTop + (bandHeight - childrenTotal) / 2;
    for (const childId of children) {
      const childBand = subtreeHeights.get(childId) ?? items.get(childId)?.size.height ?? 0;
      placeSubtree(childId, childX, cursorY);
      cursorY += childBand + rowGap;
    }
  };

  placeSubtree(rootId, rootItem.position.x, 0);

  const computedRoot = relativePositions.get(rootId);
  const shiftY = computedRoot ? rootItem.position.y - computedRoot.y : 0;

  const result = new Map<string, Point2D>();
  for (const [id, pos] of relativePositions) {
    result.set(id, {
      x: Math.round(pos.x),
      y: Math.round(pos.y + shiftY),
    });
  }
  return result;
}

/**
 * Checks whether `candidateAncestorId` is already an ancestor of `nodeId`
 * in the canvas `contains` / subfolder tree graph (prevents cycles).
 */
function wouldCreateCycle(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  parentId: string,
  targetId: string,
): boolean {
  if (parentId === targetId) {
    return true;
  }
  const { parentByChild } = buildSubfolderTreeAdjacency(items, relations);
  let current: string | undefined = parentId;
  const visited = new Set<string>();
  for (let i = 0; i < MAX_TREE_GUARD && current; i += 1) {
    if (current === targetId) {
      return true;
    }
    if (visited.has(current)) {
      break;
    }
    visited.add(current);
    current = parentByChild.get(current);
  }
  return false;
}

function getNextExpandedOrder(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  parentFolderId: string,
): number {
  let maxOrder = 0;
  for (const rel of relations.values()) {
    if (rel.kind !== 'contains' || rel.sourceId !== parentFolderId) {
      continue;
    }
    const target = items.get(rel.targetId);
    if (target && typeof target.metadata.expandedOrder === 'number') {
      maxOrder = Math.max(maxOrder, target.metadata.expandedOrder);
    }
  }
  return maxOrder + 1;
}

/**
 * Maps each parent folder ID to the list of expanded child folder keys (both
 * item `id` and `sourcePath`) so `FolderNode` can highlight already-expanded
 * subfolder tiles without subscribing to the full relation graph.
 */
export function getExpandedSubFolderKeys(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
): Map<string, string[]> {
  const keysByParent = new Map<string, Set<string>>();
  for (const rel of relations.values()) {
    if (!isSubfolderTreeEdge(rel, items)) {
      continue;
    }
    const target = items.get(rel.targetId);
    if (!target) {
      continue;
    }
    let set = keysByParent.get(rel.sourceId);
    if (!set) {
      set = new Set<string>();
      keysByParent.set(rel.sourceId, set);
    }
    set.add(target.id);
    if (target.sourcePath) {
      set.add(target.sourcePath);
    }
  }
  const result = new Map<string, string[]>();
  for (const [parentId, set] of keysByParent) {
    result.set(parentId, Array.from(set).sort());
  }
  return result;
}

export interface OpenSubFolderPlan {
  targetId: string;
  alreadyExpanded: boolean;
  upserts: CanvasItem[];
  patches: Array<{ id: string } & Partial<CanvasItem>>;
  relations: Map<string, CanvasRelation>;
  treeRootId: string;
}

/** Materialize a sidebar path and compact its intermediate folders on the canvas. */
export function buildOpenSubfolderPathPlan(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  path: readonly CanvasItem[],
): OpenSubFolderPlan | null {
  const root = path[0];
  if (!root || path.length < 2 || !isFolderLike(items.get(root.id))) {
    return null;
  }
  const nextItems = new Map(items);
  let nextRelations = new Map(relations);
  const opened: string[] = [];
  let parentId = root.id;
  for (const folder of path.slice(1)) {
    const plan = buildOpenSubFolderPlan(nextItems, nextRelations, parentId, folder);
    if (!plan || plan.targetId === root.id || opened.includes(plan.targetId)) {
      return null;
    }
    for (const item of plan.upserts) {
      nextItems.set(item.id, item);
    }
    for (const patch of plan.patches) {
      const item = nextItems.get(patch.id);
      if (item) nextItems.set(item.id, { ...item, ...patch });
    }
    nextRelations = plan.relations;
    parentId = plan.targetId;
    opened.push(parentId);
  }
  const targetId = parentId;
  for (const id of opened) {
    const isCompact = nextItems.get(id)?.metadata.folderCapsule === true;
    if ((id === targetId && isCompact) || (id !== targetId && !isCompact)) {
      for (const patch of buildToggleFolderCapsulePlan(nextItems, nextRelations, id)) {
        const item = nextItems.get(patch.id);
        if (item) nextItems.set(item.id, { ...item, ...patch });
      }
    }
  }
  const upserts: CanvasItem[] = [];
  const patches: OpenSubFolderPlan['patches'] = [];
  for (const [id, item] of nextItems) {
    if (!items.has(id)) upserts.push(item);
    else if (items.get(id) !== item) patches.push(item);
  }
  return {
    targetId,
    alreadyExpanded: upserts.length === 0 && patches.length === 0,
    upserts,
    patches,
    relations: nextRelations,
    treeRootId: findSubfolderTreeRoot(nextItems, nextRelations, root.id),
  };
}

/**
 * Computes an atomic, undoable graph update to expand a subfolder card as a
 * connected folder node directly to the right of `parentFolderId`, reflowing
 * sibling and multi-level branches to avoid overlaps.
 */
export function buildOpenSubFolderPlan(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  parentFolderId: string,
  subFolder: CanvasItem,
  options?: { now?: number; columnGap?: number; rowGap?: number },
): OpenSubFolderPlan | null {
  const parent = items.get(parentFolderId);
  if (!parent || !isFolderLike(parent)) {
    return null;
  }

  // Locate an existing canvas item representing this subfolder (by id for
  // materialized folders, or by sourcePath for lazy directory entries).
  let existing = items.get(subFolder.id);
  if (!existing && subFolder.sourcePath) {
    for (const candidate of items.values()) {
      if (
        isFolderLike(candidate) &&
        candidate.id !== parent.id &&
        candidate.sourcePath === subFolder.sourcePath
      ) {
        existing = candidate;
        break;
      }
    }
  }

  if (existing && wouldCreateCycle(items, relations, parent.id, existing.id)) {
    return {
      targetId: existing.id,
      alreadyExpanded: true,
      upserts: [],
      patches: [],
      relations: new Map(relations),
      treeRootId: findSubfolderTreeRoot(items, relations, parent.id),
    };
  }

  const nextItems = new Map(items);
  const nextRelations = new Map(relations);
  const upserts: CanvasItem[] = [];
  const patches: Array<{ id: string } & Partial<CanvasItem>> = [];

  const targetId = existing ? existing.id : subFolder.id;
  const existingRel = Array.from(nextRelations.values()).find(
    (rel) => rel.kind === 'contains' && rel.sourceId === parent.id && rel.targetId === targetId,
  );

  // If already detached and connected from this parent, keep it as-is and focus.
  if (
    existing &&
    existingRel &&
    existing.parentGroupId === null &&
    existing.metadata.expandedSubfolder === true
  ) {
    return {
      targetId: existing.id,
      alreadyExpanded: true,
      upserts: [],
      patches: [],
      relations: nextRelations,
      treeRootId: findSubfolderTreeRoot(items, relations, parent.id),
    };
  }

  const now = options?.now ?? Date.now();
  const nextOrder = getNextExpandedOrder(items, relations, parent.id);
  const desiredSize = {
    width: Math.max(
      existing?.size.width ?? subFolder.size.width,
      parent.size.width,
      DEFAULT_SUBFOLDER_NODE_WIDTH,
    ),
    height: Math.max(existing?.size.height ?? subFolder.size.height, DEFAULT_SUBFOLDER_NODE_HEIGHT),
  };
  const initialPos: Point2D = {
    x: parent.position.x + parent.size.width + (options?.columnGap ?? SUBFOLDER_COLUMN_GAP),
    y: parent.position.y,
  };

  if (existing) {
    const prevParent = existing.parentGroupId;
    const isMaterializedChild = prevParent !== null;
    const nextMeta: CanvasItem['metadata'] = {
      ...existing.metadata,
      expandedSubfolder: true,
      expandedFromFolderId: parent.id,
      expandedOrder:
        typeof existing.metadata.expandedOrder === 'number'
          ? existing.metadata.expandedOrder
          : nextOrder,
      collapsed: true,
      ...(isMaterializedChild ? { originalParentGroupId: prevParent } : {}),
    };
    const updated: CanvasItem = {
      ...existing,
      parentGroupId: null,
      size: desiredSize,
      zIndex: Math.max(existing.zIndex, parent.zIndex + 1),
      metadata: nextMeta,
    };
    nextItems.set(existing.id, updated);
    patches.push({
      id: existing.id,
      parentGroupId: null,
      size: desiredSize,
      zIndex: updated.zIndex,
      metadata: nextMeta,
    });
  } else {
    const created: CanvasItem = {
      ...subFolder,
      id: targetId,
      kind: 'folder',
      parentGroupId: null,
      position: initialPos,
      size: desiredSize,
      zIndex: parent.zIndex + 1,
      metadata: {
        ...subFolder.metadata,
        manual: true,
        sizePolicy: 'auto',
        ...(subFolder.sourcePath ? { lazyDirectory: true } : {}),
        collapsed: true,
        expandedSubfolder: true,
        expandedFromFolderId: parent.id,
        expandedOrder: nextOrder,
        expandedAt: now,
      },
    };
    nextItems.set(targetId, created);
    upserts.push(created);
  }

  if (!existingRel) {
    const relId = `rel-sub-${parent.id}-${targetId}`;
    nextRelations.set(relId, {
      id: relId,
      sourceId: parent.id,
      targetId,
      kind: 'contains',
      label: null,
      sourceHandle: 'out',
      targetHandle: 'in',
    });
  }

  const positions = computeSubfolderTreeLayout(nextItems, nextRelations, parent.id, {
    columnGap: options?.columnGap,
    rowGap: options?.rowGap,
  });

  // Merge computed positions back into upserts / patches.
  const upsertById = new Map(upserts.map((item) => [item.id, item]));
  const patchById = new Map(patches.map((patch) => [patch.id, patch]));

  for (const [id, pos] of positions) {
    const upsert = upsertById.get(id);
    if (upsert) {
      upsert.position = pos;
      continue;
    }
    const existingItem = nextItems.get(id);
    if (!existingItem) {
      continue;
    }
    if (
      Math.round(existingItem.position.x) === pos.x &&
      Math.round(existingItem.position.y) === pos.y &&
      !patchById.has(id)
    ) {
      continue;
    }
    const prevPatch = patchById.get(id);
    if (prevPatch) {
      prevPatch.position = pos;
    } else {
      const nextPatch = { id, position: pos };
      patchById.set(id, nextPatch);
      patches.push(nextPatch);
    }
  }

  return {
    targetId,
    alreadyExpanded: false,
    upserts,
    patches,
    relations: nextRelations,
    treeRootId: findSubfolderTreeRoot(nextItems, nextRelations, parent.id),
  };
}

export interface CloseSubFolderPlan {
  parentId: string | null;
  patches: Array<{ id: string } & Partial<CanvasItem>>;
  deletes: string[];
  relations: Map<string, CanvasRelation>;
  preserved?: string[];
}

/**
 * Closes an expanded subfolder node (and any expanded subfolder descendants
 * spawned from it):
 * - Lazy spawned nodes are removed from the canvas.
 * - Materialized folders with `originalParentGroupId` are restored inside their
 *   origin folder card.
 * - Remaining sibling branches in the parent tree are automatically reflowed.
 */
export function buildCloseSubFolderPlan(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  subFolderId: string,
  options?: { columnGap?: number; rowGap?: number; protectedIds?: ReadonlySet<string> },
): CloseSubFolderPlan | null {
  const rootTarget = items.get(subFolderId);
  if (!rootTarget || !isExpandedSubfolderNode(rootTarget) || options?.protectedIds?.has(subFolderId)) {
    return null;
  }

  const adj = buildSubfolderTreeAdjacency(items, relations);
  const parentId =
    adj.parentByChild.get(subFolderId) ??
    (typeof rootTarget.metadata.expandedFromFolderId === 'string'
      ? rootTarget.metadata.expandedFromFolderId
      : null);

  // BFS collect `subFolderId` and all expanded subfolder descendants.
  const toClose = new Set<string>([subFolderId]);
  const retained=new Set<string>();
  const protectedBranch=(from:string)=>{
    let id:string|undefined=from;const seen=new Set<string>();
    while(id&&!seen.has(id)){
      if(options?.protectedIds?.has(id))return true;
      seen.add(id);id=adj.parentByChild.get(id);
    }
    return false;
  };
  const protectPath=(from:string)=>{let id:string|undefined=from;while(id&&toClose.has(id)&&!retained.has(id)){retained.add(id);id=adj.parentByChild.get(id);}};
  const queue: string[] = [subFolderId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of adj.childrenByParent.get(current) ?? []) {
      if(options?.protectedIds?.has(childId)){protectPath(current);continue;}
      if (!toClose.has(childId)) {
        toClose.add(childId);
        queue.push(childId);
      }
    }
  }

  // A reference/contains edge from a protected pane must keep its other endpoint.
  // Its ancestor chain remains in the ordinary tree; independent siblings still close.
  if(options?.protectedIds?.size)for(const edge of relations.values()){
    if(protectedBranch(edge.sourceId))protectPath(edge.targetId);
    if(protectedBranch(edge.targetId))protectPath(edge.sourceId);
  }
  for(const id of retained)toClose.delete(id);
  if(!toClose.size)return {parentId,patches:[],deletes:[],relations:new Map(relations),preserved:[...retained]};

  const nextItems = new Map(items);
  const nextRelations = new Map(relations);
  const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
  const deletes: string[] = [];

  for (const id of toClose) {
    const item = items.get(id);
    if (!item) {
      continue;
    }
    const origParent =
      typeof item.metadata.originalParentGroupId === 'string' &&
      item.metadata.originalParentGroupId.length > 0 &&
      items.has(item.metadata.originalParentGroupId)
        ? item.metadata.originalParentGroupId
        : null;

    if (origParent) {
      const nextMeta: CanvasItem['metadata'] = { ...item.metadata };
      delete nextMeta.expandedSubfolder;
      delete nextMeta.expandedFromFolderId;
      delete nextMeta.expandedOrder;
      delete nextMeta.originalParentGroupId;
      const restored: CanvasItem = {
        ...item,
        parentGroupId: origParent,
        metadata: nextMeta,
      };
      nextItems.set(id, restored);
      patches.push({
        id,
        parentGroupId: origParent,
        metadata: nextMeta,
      });
    } else {
      nextItems.delete(id);
      deletes.push(id);
    }
  }

  // Drop relations pointing to deleted nodes or `contains` edges that spawned
  // closed nodes.
  for (const [relId, rel] of Array.from(nextRelations.entries())) {
    const touchesDeleted = deletes.includes(rel.sourceId) || deletes.includes(rel.targetId);
    const isSpawnedContainsEdge = rel.kind === 'contains' && toClose.has(rel.targetId);
    if (touchesDeleted || isSpawnedContainsEdge) {
      nextRelations.delete(relId);
    }
  }

  if (parentId && nextItems.has(parentId)) {
    const positions = computeSubfolderTreeLayout(nextItems, nextRelations, parentId, {
      columnGap: options?.columnGap,
      rowGap: options?.rowGap,
    });
    const patchById = new Map(patches.map((p) => [p.id, p]));
    for (const [id, pos] of positions) {
      if (toClose.has(id) || protectedBranch(id) || retained.has(id)) {
        continue;
      }
      const existingItem = nextItems.get(id);
      if (!existingItem) {
        continue;
      }
      if (
        Math.round(existingItem.position.x) === pos.x &&
        Math.round(existingItem.position.y) === pos.y
      ) {
        continue;
      }
      const prevPatch = patchById.get(id);
      if (prevPatch) {
        prevPatch.position = pos;
      } else {
        patches.push({ id, position: pos });
      }
    }
  }

  return { parentId, patches, deletes, relations: nextRelations, ...(retained.size?{preserved:[...retained]}:{}) };
}
