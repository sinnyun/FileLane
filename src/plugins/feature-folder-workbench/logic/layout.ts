/** Pure workbench layout commands. Persistence/model helpers are kept separate. */
import {
  BODY,
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  EPSILON,
  MAX_DEPTH,
  MAX_EXTENT,
  MAX_NODES,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  TOP_LEVEL_GAP,
  along,
  axisOf,
  before,
  bounded,
  clamp,
  directChild,
  finite,
  fits,
  fitCuts,
  folderPathKey,
  minimum,
  origin,
  rootRect,
  splitRects,
  splitGap,
} from './layoutModel';
import type {
  Axis,
  CollapsedChild,
  DividerFrame,
  DropTarget,
  FolderPane,
  PaneFrame,
  Rect,
  Side,
  Split,
  WorkbenchLayout,
  WorkbenchPaneView,
  WorkbenchTree,
} from './layoutModel';
import { joinMeasured, replaceMeasured, type BranchStep } from './adjacentGeometry';
import { decodeLayout, parseView } from './layoutPersistence';

export { MIN_PANE_HEIGHT, MIN_PANE_WIDTH, TOP_LEVEL_GAP } from './layoutModel';
export type {
  Axis,
  DividerFrame,
  DropTarget,
  FolderPane,
  PaneFrame,
  Rect,
  Side,
  WorkbenchLayout,
  WorkbenchPaneView,
  WorkbenchTree,
} from './layoutModel';
export { decodeLayout } from './layoutPersistence';
type Step = BranchStep;
type Path = readonly Step[];
interface Located {
  readonly node: WorkbenchTree;
  readonly rect: Rect;
  readonly path: Path;
  readonly parent: FolderPane | null;
}

export function createLayout(width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT): WorkbenchLayout {
  return {
    version: 1,
    width: bounded(width, MIN_PANE_WIDTH, DEFAULT_WIDTH),
    height: bounded(height, MIN_PANE_HEIGHT, DEFAULT_HEIGHT),
    root: null,
  };
}

function find(
  tree: WorkbenchTree,
  rect: Rect,
  predicate: (node: WorkbenchTree) => boolean,
  path: Path = [],
  parent: FolderPane | null = null,
): Located | null {
  if (predicate(tree)) return { node: tree, rect, path, parent };
  if (tree.kind === 'folder' && tree.nested)
    return find(tree.nested, rect, predicate, [...path, 'nested'], tree);
  if (tree.kind === 'split') {
    const [a, b] = splitRects(rect, tree);
    return (
      find(tree.first, a, predicate, [...path, 'first'], parent) ??
      find(tree.second, b, predicate, [...path, 'second'], parent)
    );
  }
  return null;
}
const nodeById = (layout: WorkbenchLayout, id: string) =>
  layout.root
    ? find(layout.root, rootRect(layout), (node) => node.kind !== 'body' && node.id === id)
    : null;
function at(tree: WorkbenchTree, path: Path): WorkbenchTree {
  let node = tree;
  for (const step of path) {
    if (step === 'nested' && node.kind === 'folder' && node.nested) node = node.nested;
    else if (step !== 'nested' && node.kind === 'split') node = node[step];
    else throw new Error('Invalid internal workbench tree path');
  }
  return node;
}
function replace(tree: WorkbenchTree, path: Path, replacement: WorkbenchTree): WorkbenchTree {
  const [step, ...rest] = path;
  if (!step) return replacement;
  if (step === 'nested' && tree.kind === 'folder' && tree.nested) {
    return { ...tree, nested: replace(tree.nested, rest, replacement) };
  }
  if (step !== 'nested' && tree.kind === 'split')
    return { ...tree, [step]: replace(tree[step], rest, replacement) };
  throw new Error('Invalid internal workbench replacement path');
}
function ids(tree: WorkbenchTree | null, acc = new Set<string>()): Set<string> {
  if (!tree || tree.kind === 'body') return acc;
  acc.add(tree.id);
  if (tree.kind === 'split') {
    ids(tree.first, acc);
    ids(tree.second, acc);
  } else if (tree.nested) ids(tree.nested, acc);
  return acc;
}
function splitId(root: WorkbenchTree | null, pane: FolderPane): string {
  const taken = ids(root);
  ids(pane, taken);
  const prefix = 'split:' + pane.id.slice(0, 4000);
  let id = prefix;
  let i = 1;
  while (taken.has(id)) id = prefix + ':' + i++;
  return id;
}

export function layoutFrames(layout: WorkbenchLayout): {
  panes: PaneFrame[];
  dividers: DividerFrame[];
} {
  const panes: PaneFrame[] = [];
  const dividers: DividerFrame[] = [];
  interface Scope {
    pane: FolderPane;
    groupRect: Rect;
    parentId: string | null;
    depth: number;
  }
  function visit(tree: WorkbenchTree, rect: Rect, scope?: Scope) {
    if (tree.kind === 'split') {
      const gap = splitGap(tree);
      const position = origin(rect, tree.axis) + tree.cut + gap / 2;
      dividers.push({
        id: tree.id,
        axis: tree.axis,
        gap,
        rect:
          tree.axis === 'x'
            ? { x: position, y: rect.y, width: 0, height: rect.height }
            : { x: rect.x, y: position, width: rect.width, height: 0 },
        min: origin(rect, tree.axis) + along(minimum(tree.first), tree.axis) + gap / 2,
        max:
          origin(rect, tree.axis) + along(rect, tree.axis) - along(minimum(tree.second), tree.axis) - gap / 2,
        position,
      });
      const [a, b] = splitRects(rect, tree);
      visit(tree.first, a, scope);
      visit(tree.second, b, scope);
      return;
    }
    if (tree.kind === 'body') {
      if (scope) panes.push({ ...scope, rect });
      return;
    }
    const group = {
      pane: tree,
      groupRect: rect,
      parentId: scope?.pane.id ?? null,
      depth: scope ? scope.depth + 1 : 0,
    };
    if (tree.nested) visit(tree.nested, rect, group);
    else panes.push({ ...group, rect });
  }
  if (layout.root) visit(layout.root, rootRect(layout));
  return { panes, dividers };
}

/** Grow one branch in place, keeping the size of siblings across parallel splits.
 * Perpendicular neighbors share the changed span to preserve a gapless rectangle.
 */
function growTree(tree: WorkbenchTree, path: Path, delta: number, axis: Axis): WorkbenchTree {
  const [step, ...rest] = path;
  if (!step) return tree;
  if (step === 'nested' && tree.kind === 'folder' && tree.nested) {
    return { ...tree, nested: growTree(tree.nested, rest, delta, axis) };
  }
  if (step !== 'nested' && tree.kind === 'split') {
    const cut = step === 'first' && tree.axis === axis ? tree.cut + delta : tree.cut;
    return { ...tree, cut, [step]: growTree(tree[step], rest, delta, axis) };
  }
  throw new Error('Invalid internal workbench growth path');
}
function grow(layout: WorkbenchLayout, path: Path, dx: number, dy: number): WorkbenchLayout | null {
  if (!layout.root || layout.width + dx > MAX_EXTENT || layout.height + dy > MAX_EXTENT)
    return null;
  let root = layout.root;
  if (dx > 0) root = growTree(root, path, dx, 'x');
  if (dy > 0) root = growTree(root, path, dy, 'y');
  return { ...layout, root, width: layout.width + dx, height: layout.height + dy };
}

function insertAt(
  layout: WorkbenchLayout,
  path: Path,
  rect: Rect,
  old: WorkbenchTree,
  pane: FolderPane,
  side: Side,
  ratio = 0.5,
): WorkbenchLayout | null {
  const axis = axisOf(side);
  const leading = before(side);
  const first = leading ? pane : old;
  const second = leading ? old : pane;
  const split: Split = {
    kind: 'split',
    id: splitId(layout.root, pane),
    axis,
    ...(path.includes('nested') ? {} : { gap: TOP_LEVEL_GAP }),
    first,
    second,
    cut: 0,
  };
  const required = minimum(split);
  const dx = Math.max(0, required.width - rect.width);
  const dy = Math.max(0, required.height - rect.height);
  const grown = grow(layout, path, dx, dy);
  if (!grown?.root) return null;
  const expanded = { x: rect.x, y: rect.y, width: rect.width + dx, height: rect.height + dy };
  const extent = along(expanded, axis) - splitGap(split);
  const cut = extent * (leading ? ratio : 1 - ratio);
  const replacement = fitCuts({ ...split, cut }, expanded);
  return { ...grown, root: replace(grown.root, path, replacement) };
}

function topLevel(layout: WorkbenchLayout, paneId: string): Located | null {
  let found = nodeById(layout, paneId);
  while (found?.parent) found = nodeById(layout, found.parent.id);
  return found?.node.kind === 'folder' ? found : null;
}
function defaultSide(rect: Rect): Side {
  return rect.width >= rect.height ? 'right' : 'bottom';
}
/** Keep layouts produced by our own commands within persistence's complexity limits.
 * This is linear and only needed for topology changes, not divider drag frames.
 */
function checkedShape(next: WorkbenchLayout, fallback: WorkbenchLayout): WorkbenchLayout {
  let count = 0;
  function visit(tree: WorkbenchTree, depth: number): boolean {
    if (depth > MAX_DEPTH || ++count > MAX_NODES) return false;
    if (tree.kind === 'split') return visit(tree.first, depth + 1) && visit(tree.second, depth + 1);
    return tree.kind !== 'folder' || !tree.nested || visit(tree.nested, depth + 1);
  }
  return !next.root || visit(next.root, 0) ? next : fallback;
}

function validPane(pane: FolderPane): boolean {
  return (
    pane?.kind === 'folder' &&
    decodeLayout({
      version: 1,
      width: MAX_EXTENT,
      height: MAX_EXTENT,
      // Decode with the pane's actual cut geometry, not a small default viewport.
      root: pane,
    }) !== null
  );
}

export function insertPane(
  layout: WorkbenchLayout,
  pane: FolderPane,
  target: DropTarget,
): WorkbenchLayout {
  if (!validPane(pane)) return layout;
  const known = ids(layout.root);
  if ([...ids(pane)].some((id) => known.has(id))) return layout;

  if (!layout.root) {
    const need = minimum(pane);
    const width = Math.max(layout.width, need.width);
    const height = Math.max(layout.height, need.height);
    return checkedShape(
      { ...layout, width, height, root: fitCuts(pane, { x: 0, y: 0, width, height }) },
      layout,
    );
  }
  if (target.kind === 'empty') return layout;
  if (target.kind === 'outer') {
    const axis = axisOf(target.side);
    const need = minimum(pane);
    const extent = Math.max(along(need, axis), axis === 'x' ? 320 : 260);
    const width = axis === 'x' ? layout.width + TOP_LEVEL_GAP + extent : Math.max(layout.width, need.width);
    const height = axis === 'y' ? layout.height + TOP_LEVEL_GAP + extent : Math.max(layout.height, need.height);
    if (width > MAX_EXTENT || height > MAX_EXTENT) return layout;
    const root: Split = {
      kind: 'split',
      id: splitId(layout.root, pane),
      axis,
      cut: along(layout, axis),
      gap: TOP_LEVEL_GAP,
      first: layout.root,
      second: pane,
    };
    return checkedShape(
      { ...layout, width, height, root: fitCuts(root, { x: 0, y: 0, width, height }) },
      layout,
    );
  }
  const hit = topLevel(layout, target.paneId);
  if (!hit) return layout;
  const inserted = insertAt(
    layout,
    hit.path,
    hit.rect,
    hit.node,
    pane,
    target.side === 'center' ? defaultSide(hit.rect) : target.side,
  );
  return inserted ? checkedShape(inserted, layout) : layout;
}

function dropAt(tree: WorkbenchTree, path: Path): WorkbenchTree | null {
  const [step, ...rest] = path;
  if (!step) return null;
  if (step === 'nested' && tree.kind === 'folder' && tree.nested) {
    const nested = dropAt(tree.nested, rest);
    if (!nested || nested.kind === 'body') {
      const { nested: _removed, ...pane } = tree;
      return pane;
    }
    return { ...tree, nested };
  }
  if (step !== 'nested' && tree.kind === 'split') {
    const reduced = dropAt(tree[step], rest);
    return reduced ? { ...tree, [step]: reduced } : tree[step === 'first' ? 'second' : 'first'];
  }
  throw new Error('Invalid internal workbench removal path');
}

function childMemory(owner: FolderPane, memory: CollapsedChild): FolderPane {
  return {
    ...owner,
    collapsed: [
      ...(owner.collapsed ?? []).filter(
        (m) => folderPathKey(m.path) !== folderPathKey(memory.path),
      ),
      memory,
    ].slice(-128),
  };
}
function clearMemory(owner: FolderPane, path: string): FolderPane {
  if (!owner.collapsed?.some((m) => folderPathKey(m.path) === folderPathKey(path))) return owner;
  return {
    ...owner,
    collapsed: owner.collapsed.filter((m) => folderPathKey(m.path) !== folderPathKey(path)),
  };
}

export function removePane(layout: WorkbenchLayout, paneId: string): WorkbenchLayout {
  const hit = nodeById(layout, paneId);
  if (!layout.root || !hit || hit.node.kind !== 'folder') return layout;
  if (hit.parent) {
    const splitPath = hit.path.slice(0, -1);
    const split = at(layout.root, splitPath);
    if (split.kind !== 'split') return layout;
    const splitFrame = nodeById(layout, split.id);
    if (!splitFrame) return layout;
    const first = hit.path.at(-1) === 'first';
    const remaining = first ? split.second : split.first;
    const remainingRect = splitRects(splitFrame.rect,split)[first ? 1 : 0]!;
    const reduced = replaceMeasured(layout,splitPath,{node:remaining,size:remainingRect});
    if (!reduced?.root) return layout;
    const owner = nodeById(reduced,hit.parent.id);
    const body = layoutFrames(layout).panes.find(frame=>frame.pane.id===paneId);
    if (!owner || owner.node.kind !== 'folder' || !body) return layout;
    const side = split.axis === 'x' ? (first ? 'left' : 'right') : first ? 'top' : 'bottom';
    return {...reduced, root:replace(reduced.root,owner.path,childMemory(owner.node,{
      path:hit.node.path, side, ratio:along(hit.rect,split.axis)/along(splitFrame.rect,split.axis),
      size:{width:body.rect.width,height:body.rect.height},
      ...(remaining.kind!=='body' ? {anchorId:remaining.id} : {}),
    }))};
  }
  const root = dropAt(layout.root, hit.path);
  return {...layout, root: root && fitCuts(root,rootRect(layout))};
}
export const collapseChild = removePane;

export function movePane(
  layout: WorkbenchLayout,
  paneId: string,
  target: DropTarget,
): WorkbenchLayout {
  const source = nodeById(layout, paneId);
  if (!source || source.node.kind !== 'folder' || !layout.root) return layout;
  if (target.kind === 'pane') {
    const hit = source.parent ? nodeById(layout, target.paneId) : topLevel(layout, target.paneId);
    if (!hit || hit.node.kind !== 'folder' || hit.node.id === paneId) return layout;
    if (source.parent && hit.node.id === source.parent.id) {
      // The owner's grid and its child partition must remain direct siblings.
      const split = hit.node.nested;
      if (split?.kind !== 'split') return layout;
      const [a, b] = splitRects(hit.rect, split);
      const bodyFirst = split.first.kind === 'body';
      const body = { node: BODY, size: bodyFirst ? a : b };
      const children = { node: bodyFirst ? split.second : split.first, size: bodyFirst ? b : a };
      const swap = target.side === 'center';
      const leading = swap ? bodyFirst : before(target.side);
      const axis = swap ? split.axis : axisOf(target.side);
      if (axis === split.axis && leading !== bodyFirst) return layout;
      const next = joinMeasured({ ...split, axis }, leading ? children : body, leading ? body : children);
      return replaceMeasured(layout, [...hit.path, 'nested'], next) ?? layout;
    }
    if (source.parent?.id !== hit.parent?.id) return layout;
    if (target.side === 'center') {
      // Swap whole directory groups, not their geometry slots.
      if (!fits(source.node, hit.rect) || !fits(hit.node, source.rect)) return layout;
      let root = replace(layout.root, source.path, fitCuts(hit.node, source.rect));
      root = replace(root, hit.path, fitCuts(source.node, hit.rect));
      return checkedShape({ ...layout, root }, layout);
    }
    if (source.parent) {
      // Detach without recording a collapse. Resolve the destination again
      // because removing the old split changes paths within this partition.
      const root = dropAt(layout.root, source.path);
      if (!root) return layout;
      const reduced = { ...layout, root: fitCuts(root, rootRect(layout)) };
      const dest = nodeById(reduced, hit.node.id);
      if (!dest) return layout;
      const next = insertAt(reduced, dest.path, dest.rect, dest.node, source.node, target.side);
      return next ? checkedShape(next, layout) : layout;
    }
    const without = removePane(layout, paneId);
    const moved = insertPane(without, source.node, {
      kind: 'pane',
      paneId: hit.node.id,
      side: target.side,
    });
    return moved === without ? layout : moved;
  }
  if (source.parent || target.kind !== 'outer' || layout.root.kind === 'folder') return layout;
  const without = removePane(layout, paneId);
  const moved = insertPane(without, source.node, target);
  return moved === without ? layout : moved;
}

/** The preview is the exact prospective model. Discard to cancel; commit once on drop. */
export function previewDrop(
  layout: WorkbenchLayout,
  pane: FolderPane | string,
  target: DropTarget,
): WorkbenchLayout {
  return typeof pane === 'string'
    ? movePane(layout, pane, target)
    : insertPane(layout, pane, target);
}

export function expandChild(
  layout: WorkbenchLayout,
  parentId: string,
  pane: FolderPane,
  side?: Side,
): WorkbenchLayout {
  const parent = nodeById(layout, parentId);
  if (
    !layout.root ||
    !parent ||
    parent.node.kind !== 'folder' ||
    !directChild(parent.node.path, pane.path) ||
    !validPane(pane)
  )
    return layout;
  const known = ids(layout.root);
  if ([...ids(pane)].some((id) => known.has(id))) return layout;
  const frames = layoutFrames(layout);
  if (
    frames.panes.some(
      (f) => f.parentId === parentId && folderPathKey(f.pane.path) === folderPathKey(pane.path),
    )
  )
    return layout;

  const remembered = parent.node.collapsed?.find(
    (m) => folderPathKey(m.path) === folderPathKey(pane.path),
  );
  const nested = parent.node.nested;
  if (nested && nested.kind !== 'split') return layout;
  // Later siblings extend the existing children strip, rather than splitting
  // the parent grid again. Preserve its established direction; new strips open right.
  const direction = side ?? remembered?.side ?? (!nested ? 'right' : nested.axis === 'x'
    ? (nested.first.kind === 'body' ? 'right' : 'left')
    : (nested.first.kind === 'body' ? 'bottom' : 'top'));
  const axis = axisOf(direction);
  const branch = nested?.first.kind === 'body' ? 'second' : 'first';
  const childrenPath = [...parent.path,'nested',branch] as const;
  const branchRect = nested ? splitRects(parent.rect,nested)[branch === 'first' ? 0 : 1]! : parent.rect;
  // Restore the old sibling slot if its anchor is still in this parent's child strip.
  // Do not cross into another physical directory after a move or subtree edit.
  const anchor = nested && remembered?.anchorId ? find(nested[branch],branchRect,
    n => n.kind !== 'body' && n.id === remembered.anchorId) : null;
  const localAnchor = anchor && !anchor.path.includes('nested') ? anchor : null;
  const old = localAnchor?.node ?? (nested ? nested[branch] : BODY);
  const oldRect = localAnchor?.rect ?? branchRect;
  const body = frames.panes.find(frame=>frame.pane.id===parentId)!.rect;
  const min = minimum(pane);
  const nominal = axis === 'x' ? 320 : 260;
  const legacyExtent = remembered && !remembered.size && axisOf(remembered.side)===axis ?
    along(oldRect,axis)*remembered.ratio/(1-remembered.ratio) : nominal;
  const size = {
    width:Math.max(min.width,remembered?.size?.width ?? (axis==='x'?legacyExtent:Math.min(body.width,oldRect.width))),
    height:Math.max(min.height,remembered?.size?.height ?? (axis==='y'?legacyExtent:Math.min(body.height,oldRect.height))),
  };
  const added = {node:fitCuts(pane,{x:0,y:0,...size}),size};
  const keep = {node:old,size:oldRect};
  const first = before(direction) ? added : keep, second = before(direction) ? keep : added;
  const split = joinMeasured({kind:'split',id:splitId(layout.root,pane),axis,cut:0,
    first:first.node,second:second.node},first,second);
  const result = nested ?
    replaceMeasured(layout,[...childrenPath,...(localAnchor?.path??[])],split) :
    replaceMeasured(layout,parent.path,{node:{...parent.node,nested:split.node},size:split.size});
  if (!result?.root) return layout;
  const updated = nodeById(result, parentId);
  if (!updated || updated.node.kind !== 'folder') return layout;
  const cleaned = clearMemory(updated.node, pane.path);
  return checkedShape(
    cleaned === updated.node
      ? result
      : { ...result, root: replace(result.root, updated.path, cleaned) },
    layout,
  );
}

export function resizeOuter(
  layout: WorkbenchLayout,
  width: number,
  height: number,
): WorkbenchLayout {
  if (!finite(width) || !finite(height)) return layout;
  const min = layout.root
    ? minimum(layout.root)
    : { width: MIN_PANE_WIDTH, height: MIN_PANE_HEIGHT };
  const w = clamp(width, min.width, MAX_EXTENT);
  const h = clamp(height, min.height, MAX_EXTENT);
  if (w === layout.width && h === layout.height) return layout;
  return {
    ...layout,
    width: w,
    height: h,
    root: layout.root ? fitCuts(layout.root, { x: 0, y: 0, width: w, height: h }) : null,
  };
}
export function resizeDivider(
  layout: WorkbenchLayout,
  id: string,
  worldCoordinate: number,
  snap = 8,
): WorkbenchLayout {
  if (!layout.root || !finite(worldCoordinate)) return layout;
  const hit = nodeById(layout, id);
  if (!hit || hit.node.kind !== 'split') return layout;
  const tree = hit.node;
  const frame = layoutFrames(layout).dividers.find((d) => d.id === id);
  if (!frame) return layout;
  let position = clamp(worldCoordinate, frame.min, frame.max);
  let distance = finite(snap) ? Math.max(0, snap) : 0;
  const candidates = layoutFrames(layout)
    .dividers.filter(
      (d) =>
        d.id !== id && d.axis === frame.axis && d.position >= frame.min && d.position <= frame.max,
    )
    .sort((a, b) => a.position - b.position);
  for (const candidate of candidates) {
    const delta = Math.abs(worldCoordinate - candidate.position);
    if (delta <= distance) {
      position = candidate.position;
      distance = delta;
    }
  }
  const cut = position - origin(hit.rect, tree.axis) - splitGap(tree) / 2;
  if (Math.abs(cut - tree.cut) <= EPSILON) return layout;
  return { ...layout, root: replace(layout.root, hit.path, fitCuts({ ...tree, cut }, hit.rect)) };
}

export function setPaneView(
  layout: WorkbenchLayout,
  paneId: string,
  view: WorkbenchPaneView,
): WorkbenchLayout {
  const hit = nodeById(layout, paneId);
  const valid = parseView(view);
  if (!layout.root || !hit || hit.node.kind !== 'folder' || !valid) return layout;
  const next = { ...hit.node.view, ...valid };
  if (JSON.stringify(next) === JSON.stringify(hit.node.view ?? {})) return layout;
  return { ...layout, root: replace(layout.root, hit.path, { ...hit.node, view: next }) };
}
