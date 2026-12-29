import {
  BODY,
  MAX_DEPTH,
  MAX_EXTENT,
  MAX_NODES,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  TOP_LEVEL_GAP,
  along,
  clamp,
  fitCuts,
  minimum,
  directChild,
  finite,
  fits,
  folderPathKey,
  isSide,
  splitRects,
  splitGap,
} from './layoutModel';
import type {
  CollapsedChild,
  FolderPane,
  Rect,
  WorkbenchLayout,
  WorkbenchPaneView,
  WorkbenchTree,
} from './layoutModel';
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= 4096;
export function parseView(raw: unknown): WorkbenchPaneView | null {
  if (!object(raw)) return null;
  const { scrollTop, viewMode, thumbnailSize } = raw;
  if (scrollTop !== undefined && (!finite(scrollTop) || scrollTop < 0)) return null;
  if (viewMode !== undefined && !identifier(viewMode)) return null;
  if (thumbnailSize !== undefined && (!finite(thumbnailSize) || thumbnailSize <= 0)) return null;
  return {
    ...(scrollTop !== undefined ? { scrollTop } : {}),
    ...(viewMode !== undefined ? { viewMode } : {}),
    ...(thumbnailSize !== undefined ? { thumbnailSize } : {}),
  };
}
interface ParseContext {
  count: number;
  ids: Set<string>;
}
function parseTree(
  raw: unknown,
  ctx: ParseContext,
  depth: number,
  owner?: string,
  siblings?: Set<string>,
): { tree: WorkbenchTree; bodies: number } | null {
  if (!object(raw) || depth > MAX_DEPTH || ++ctx.count > MAX_NODES) return null;
  if (raw.kind === 'body') return owner === undefined ? null : { tree: BODY, bodies: 1 };
  if (!identifier(raw.id) || ctx.ids.has(raw.id)) return null;
  ctx.ids.add(raw.id);
  if (raw.kind === 'split') {
    if ((raw.axis !== 'x' && raw.axis !== 'y') || !finite(raw.cut) || raw.cut <= 0) return null;
    if (raw.crossDifference !== undefined && (!finite(raw.crossDifference) ||
      Math.abs(raw.crossDifference) > MAX_EXTENT)) return null;
    if (raw.gap !== undefined && raw.gap !== 0 &&
      (owner !== undefined || raw.gap !== TOP_LEVEL_GAP)) return null;
    const first = parseTree(raw.first, ctx, depth + 1, owner, siblings);
    const second = parseTree(raw.second, ctx, depth + 1, owner, siblings);
    if (!first || !second) return null;
    return {
      tree: {
        kind: 'split',
        id: raw.id,
        axis: raw.axis,
        cut: raw.cut,
        ...(raw.crossDifference !== undefined ? {crossDifference:raw.crossDifference} : {}),
        ...(raw.gap === TOP_LEVEL_GAP ? {gap:TOP_LEVEL_GAP} : {}),
        first: first.tree,
        second: second.tree,
      },
      bodies: first.bodies + second.bodies,
    };
  }
  if (
    raw.kind !== 'folder' ||
    !identifier(raw.path) ||
    (owner !== undefined && !directChild(owner, raw.path))
  )
    return null;
  if (siblings) {
    const path = folderPathKey(raw.path);
    if (siblings.has(path)) return null;
    siblings.add(path);
  }
  const view = raw.view === undefined ? undefined : parseView(raw.view);
  if (view === null) return null;
  const nested =
    raw.nested === undefined
      ? undefined
      : parseTree(raw.nested, ctx, depth + 1, raw.path, new Set());
  if (
    nested === null ||
    (nested &&
      (nested.bodies !== 1 ||
        nested.tree.kind !== 'split' ||
        (nested.tree.first.kind !== 'body' && nested.tree.second.kind !== 'body')))
  )
    return null;
  let collapsed: CollapsedChild[] | undefined;
  if (raw.collapsed !== undefined) {
    if (!Array.isArray(raw.collapsed) || raw.collapsed.length > 128) return null;
    collapsed = [];
    for (const m of raw.collapsed) {
      if (
        !object(m) ||
        !identifier(m.path) ||
        !directChild(raw.path, m.path) ||
        !isSide(m.side) ||
        !finite(m.ratio) ||
        m.ratio <= 0 ||
        m.ratio >= 1
      )
        return null;
      if (m.anchorId !== undefined && !identifier(m.anchorId)) return null;
      const size = m.size;
      if (size !== undefined && (!object(size) || !finite(size.width) || !finite(size.height) ||
        size.width < MIN_PANE_WIDTH || size.height < MIN_PANE_HEIGHT ||
        size.width > MAX_EXTENT || size.height > MAX_EXTENT)) return null;
      collapsed.push({ path: m.path, side: m.side, ratio: m.ratio,
        ...(m.anchorId ? {anchorId:m.anchorId} : {}),
        ...(size ? {size:{width:size.width as number,height:size.height as number}} : {}) });
    }
  }
  const tree: FolderPane = {
    kind: 'folder',
    id: raw.id,
    path: raw.path,
    ...(view ? { view } : {}),
    ...(nested ? { nested: nested.tree } : {}),
    ...(collapsed ? { collapsed } : {}),
  };
  return { tree, bodies: 0 };
}
function geometryValid(tree: WorkbenchTree, rect: Rect): boolean {
  if (!fits(tree, rect)) return false;
  if (tree.kind === 'folder' && tree.nested) return geometryValid(tree.nested, rect);
  if (tree.kind !== 'split') return true;
  const [a, b] = splitRects(rect, tree);
  return geometryValid(tree.first, a) && geometryValid(tree.second, b);
}

/** Legacy v1 split trees did not reserve a real top-level gutter.
 * Only the root partition tree changes: nested directory splits stay gapless.
 */
function upgradeTopLevel(tree:WorkbenchTree):WorkbenchTree{
  if(tree.kind!=='split')return tree;
  const first=upgradeTopLevel(tree.first),second=upgradeTopLevel(tree.second);
  return tree.gap===TOP_LEVEL_GAP&&first===tree.first&&second===tree.second?
    tree:{...tree,gap:TOP_LEVEL_GAP,first,second};
}
function placeMigrated(old:WorkbenchTree,upgraded:WorkbenchTree,previous:Rect,next:Rect):WorkbenchTree{
  if(old.kind!=='split'||upgraded.kind!=='split')return fitCuts(upgraded,next);
  const oldAvailable=along(previous,old.axis)-splitGap(old);
  const available=along(next,upgraded.axis)-splitGap(upgraded);
  const ratio=old.cut/oldAvailable;
  const cut=clamp(ratio*available,along(minimum(upgraded.first),upgraded.axis),
    available-along(minimum(upgraded.second),upgraded.axis));
  const split={...upgraded,cut};
  const [oldFirst,oldSecond]=splitRects(previous,old),[newFirst,newSecond]=splitRects(next,split);
  return {...split,first:placeMigrated(old.first,split.first,oldFirst,newFirst),
    second:placeMigrated(old.second,split.second,oldSecond,newSecond)};
}

/** Strict persistence boundary: reject malformed, unsupported and impossible layouts.
 * Does not inspect the filesystem; a temporarily absent directory is still a valid reference.
 */
export function decodeLayout(input: unknown): WorkbenchLayout | null {
  if (
    !object(input) ||
    input.version !== 1 ||
    !finite(input.width) ||
    !finite(input.height) ||
    input.width < MIN_PANE_WIDTH ||
    input.height < MIN_PANE_HEIGHT ||
    input.width > MAX_EXTENT ||
    input.height > MAX_EXTENT
  )
    return null;
  const layout = { version: 1 as const, width: input.width, height: input.height };
  if (input.root === null) return { ...layout, root: null };
  const parsed = parseTree(input.root, { count: 0, ids: new Set() }, 0);
  if (
    !parsed ||
    parsed.bodies !== 0 ||
    !geometryValid(parsed.tree, { x: 0, y: 0, width: layout.width, height: layout.height })
  )
    return null;
  const upgraded=upgradeTopLevel(parsed.tree);
  if(upgraded===parsed.tree)return { ...layout, root: parsed.tree };
  // Keep the old outer rectangle whenever possible so ordinary free nodes
  // outside it are not engulfed. Retain effective split proportions, clamp to
  // usable minima, and expand only by the unavoidable minimum when necessary.
  const min=minimum(upgraded);
  const width=Math.max(layout.width,min.width),height=Math.max(layout.height,min.height);
  if(width>MAX_EXTENT||height>MAX_EXTENT)return null;
  const rect={x:0,y:0,width,height};
  const root=placeMigrated(parsed.tree,upgraded,{x:0,y:0,width:layout.width,height:layout.height},rect);
  return geometryValid(root,rect)?{...layout,width,height,root}:null;
}
