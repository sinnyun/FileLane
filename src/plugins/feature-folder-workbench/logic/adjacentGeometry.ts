/** A local topology change carries the *actual* measured size of both branches
 * up to the root. Same-axis neighbors translate; orthogonal neighbors keep
 * their old grids. No snapshots, speculative file moves or viewport changes. */
import { along, MAX_EXTENT, rootRect, splitGap, splitRects } from './layoutModel';
import type { Rect, Size, Split, WorkbenchLayout, WorkbenchTree } from './layoutModel';

export type BranchStep = 'first' | 'second' | 'nested';
interface Measured { node: WorkbenchTree; size: Size }

export function joinMeasured(split: Split, first: Measured, second: Measured): Measured {
  const horizontal = split.axis === 'x';
  const cross = horizontal ? 'y' : 'x';
  const crossDifference = along(first.size, cross) - along(second.size, cross);
  const width = horizontal ? first.size.width + splitGap(split) + second.size.width :
    Math.max(first.size.width, second.size.width);
  const height = horizontal ? Math.max(first.size.height, second.size.height) :
    first.size.height + splitGap(split) + second.size.height;
  const {crossDifference: _previous, ...base} = split;
  return { node: { ...base, first: first.node, second: second.node, cut: along(first.size, split.axis),
    ...(crossDifference ? {crossDifference} : {}) }, size: {width,height} };
}

export function replaceMeasured(layout: WorkbenchLayout, path: readonly BranchStep[], entry: Measured): WorkbenchLayout | null {
  if (!layout.root) return null;
  function visit(node: WorkbenchTree, rect: Rect, depth: number): Measured {
    const step = path[depth];
    if (!step) return entry;
    if (step === 'nested' && node.kind === 'folder' && node.nested) {
      const nested = visit(node.nested, rect, depth + 1);
      if (nested.node.kind === 'body') {
        const {nested: _removed,...rest} = node;
        return {node: rest, size: nested.size};
      }
      return {node: {...node, nested: nested.node}, size: nested.size};
    }
    if (step !== 'nested' && node.kind === 'split') {
      const [a,b] = splitRects(rect,node);
      return joinMeasured(node,
        step === 'first' ? visit(node.first,a,depth+1) : {node:node.first,size:a},
        step === 'second' ? visit(node.second,b,depth+1) : {node:node.second,size:b});
    }
    throw new Error('Invalid workbench geometry path');
  }
  const result = visit(layout.root,rootRect(layout),0);
  return result.size.width <= MAX_EXTENT && result.size.height <= MAX_EXTENT ?
    {...layout, root:result.node, width:result.size.width, height:result.size.height} : null;
}
