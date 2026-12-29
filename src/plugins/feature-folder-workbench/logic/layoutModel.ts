/** The workbench is a single, immutable guillotine partition in world coordinates.
 * A folder owns an optional internal partition with exactly one `body` leaf for
 * its own grid. Other leaves in this partition are actual child folder views.
 * No file operations or canvas node geometry belong to this model.
 */
export const TOP_LEVEL_GAP = 16;
export const MIN_PANE_WIDTH = 240;
export const MIN_PANE_HEIGHT = 180;
export const DEFAULT_WIDTH = 960;
export const DEFAULT_HEIGHT = 640;
export const MAX_EXTENT = 1_000_000;
export const MAX_NODES = 2048;
export const MAX_DEPTH = 80;
export const EPSILON = 1e-7;

export type Side = 'left' | 'right' | 'top' | 'bottom';
export type Axis = 'x' | 'y';
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface WorkbenchPaneView {
  readonly scrollTop?: number;
  readonly viewMode?: string;
  readonly thumbnailSize?: number;
}
export interface CollapsedChild {
  readonly path: string;
  readonly side: Side;
  readonly ratio: number;
  /** Last visible grid size; legacy v1 records have only a ratio. */
  readonly size?: Size;
  readonly anchorId?: string;
}
export interface FolderPane {
  readonly kind: 'folder';
  readonly id: string;
  readonly path: string;
  readonly view?: WorkbenchPaneView;
  readonly nested?: WorkbenchTree;
  readonly collapsed?: readonly CollapsedChild[];
}
export interface Split {
  readonly kind: 'split';
  readonly id: string;
  readonly axis: Axis;
  /** Size of the first pane, measured from the leading edge before the gap. */
  readonly cut: number;
  /** Only top-level splits have a gap; omitted in legacy and internal splits. */
  readonly gap?: typeof TOP_LEVEL_GAP;
  /** First minus second cross-axis span. A shorter row/column ends at its
   * original grid boundary instead of stretching when its neighbor grows. */
  readonly crossDifference?: number;
  readonly first: WorkbenchTree;
  readonly second: WorkbenchTree;
}
export interface Body {
  readonly kind: 'body';
}
export type WorkbenchTree = FolderPane | Split | Body;
export interface WorkbenchLayout {
  readonly version: 1;
  readonly width: number;
  readonly height: number;
  readonly root: WorkbenchTree | null;
}
export type DropTarget =
  | { readonly kind: 'pane'; readonly paneId: string; readonly side: Side | 'center' }
  | { readonly kind: 'outer'; readonly side: 'right' | 'bottom' }
  | { readonly kind: 'empty' };
export interface PaneFrame {
  readonly pane: FolderPane;
  /** The actual grid/title region; does not overlap child grids. */
  readonly rect: Rect;
  /** The enclosing folder including its child grids. */
  readonly groupRect: Rect;
  readonly parentId: string | null;
  readonly depth: number;
}
export interface DividerFrame {
  readonly id: string;
  readonly axis: Axis;
  /** Width of the actual gutter in world units (0 for nested splits). */
  readonly gap: number;
  /** Zero-thickness world-coordinate line centered in the gutter. */
  readonly rect: Rect;
  readonly min: number;
  readonly max: number;
  readonly position: number;
}
export interface Size {
  readonly width: number;
  readonly height: number;
}
export const BODY: Body = { kind: 'body' };
export const axisOf = (side: Side): Axis => (side === 'left' || side === 'right' ? 'x' : 'y');
export const before = (side: Side) => side === 'left' || side === 'top';
export const along = (size: Size, axis: Axis) => (axis === 'x' ? size.width : size.height);
export const origin = (rect: Rect, axis: Axis) => (axis === 'x' ? rect.x : rect.y);
export const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
export const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));
export const bounded = (value: unknown, min: number, fallback: number) =>
  finite(value) ? clamp(value, min, MAX_EXTENT) : fallback;
export const isSide = (value: unknown): value is Side =>
  value === 'left' || value === 'right' || value === 'top' || value === 'bottom';
export const rootRect = (layout: WorkbenchLayout): Rect => ({
  x: 0,
  y: 0,
  width: layout.width,
  height: layout.height,
});

export const splitGap = (split: Split): number => split.gap ?? 0;

export function splitRects(rect: Rect, split: Split): [Rect, Rect] {
  const gap = splitGap(split);
  const difference = split.crossDifference ?? 0;
  const firstInset = Math.max(0, -difference);
  const secondInset = Math.max(0, difference);
  return split.axis === 'x'
    ? [
        { ...rect, width: split.cut, height: rect.height - firstInset },
        { ...rect, x: rect.x + split.cut + gap, width: rect.width - split.cut - gap, height: rect.height - secondInset },
      ]
    : [
        { ...rect, height: split.cut, width: rect.width - firstInset },
        { ...rect, y: rect.y + split.cut + gap, height: rect.height - split.cut - gap, width: rect.width - secondInset },
      ];
}

export function minimum(tree: WorkbenchTree): Size {
  if (tree.kind === 'folder' && tree.nested) return minimum(tree.nested);
  if (tree.kind !== 'split') return { width: MIN_PANE_WIDTH, height: MIN_PANE_HEIGHT };
  const a = minimum(tree.first);
  const b = minimum(tree.second);
  return tree.axis === 'x'
    ? { width: a.width + b.width + splitGap(tree), height: Math.max(a.height, b.height) }
    : { width: Math.max(a.width, b.width), height: a.height + b.height + splitGap(tree) };
}
export function fits(tree: WorkbenchTree, size: Size): boolean {
  const min = minimum(tree);
  return size.width + EPSILON >= min.width && size.height + EPSILON >= min.height;
}

/** Clamp cuts recursively after shrink, migration or moving a subtree. */
export function fitCuts(tree: WorkbenchTree, rect: Rect): WorkbenchTree {
  if (tree.kind === 'folder' && tree.nested) {
    const nested = fitCuts(tree.nested, rect);
    return nested === tree.nested ? tree : { ...tree, nested };
  }
  if (tree.kind !== 'split') return tree;
  const extent = along(rect, tree.axis) - splitGap(tree);
  const cut = clamp(tree.cut, along(minimum(tree.first), tree.axis),
    extent - along(minimum(tree.second), tree.axis));
  const other = tree.axis === 'x' ? 'y' : 'x';
  const span = along(rect, other);
  const diff = tree.crossDifference ?? 0;
  const crossDifference = clamp(diff, along(minimum(tree.first), other) - span,
    span - along(minimum(tree.second), other));
  const adjusted = cut === tree.cut && diff === crossDifference ? tree :
    { ...tree, cut, ...(crossDifference !== diff ? { crossDifference } : {}) };
  const [a, b] = splitRects(rect, adjusted);
  const first = fitCuts(tree.first, a);
  const second = fitCuts(tree.second, b);
  return first === tree.first && second === tree.second ? adjusted : { ...adjusted, first, second };
}

export function folderPathKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}
export function directChild(parentPath: string, childPath: string): boolean {
  const parent = folderPathKey(parentPath);
  const child = folderPathKey(childPath);
  if (!child.startsWith(parent + '/')) return false;
  const name = child.slice(parent.length + 1);
  return name.length > 0 && name !== '.' && name !== '..' && !name.includes('/');
}
