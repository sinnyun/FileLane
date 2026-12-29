/** Handle-driven resizing of real, possibly ragged workbench partitions.
 * Corner: one scale for every visible grid, preserving fixed gutter sizes.
 * Edges: resize only the leaves which touch that outside edge.
 * Every preview is derived from the committed pointer-down geometry. */
import {
  EPSILON, MAX_EXTENT, MIN_PANE_HEIGHT, MIN_PANE_WIDTH, along, clamp,
  finite, origin, rootRect, splitGap, splitRects,
} from './layoutModel';
import type { Axis, FolderPane, Rect, Size, Split, WorkbenchLayout, WorkbenchTree } from './layoutModel';
import { joinMeasured } from './adjacentGeometry';

type Geometry = { rect: Rect } & (
  | { kind: 'leaf'; node: WorkbenchTree }
  | { kind: 'nested'; node: FolderPane; body: Geometry }
  | { kind: 'split'; node: Split; first: Geometry; second: Geometry }
);
const MIN_SIZE: Size = { width: MIN_PANE_WIDTH, height: MIN_PANE_HEIGHT };

function measure(node: WorkbenchTree, rect: Rect): Geometry {
  if (node.kind === 'split') {
    const [a,b] = splitRects(rect,node);
    return {kind:'split',node,rect,first:measure(node.first,a),second:measure(node.second,b)};
  }
  if (node.kind === 'folder' && node.nested)
    return {kind:'nested',node,rect,body:measure(node.nested,rect)};
  return {kind:'leaf',node,rect};
}

function visitLeaves(tree: Geometry, visit: (rect: Rect) => void): void {
  if (tree.kind === 'split') { visitLeaves(tree.first,visit); visitLeaves(tree.second,visit); }
  else if (tree.kind === 'nested') visitLeaves(tree.body,visit);
  else visit(tree.rect);
}

function rebuild(tree: Geometry, sizeLeaf: (rect: Rect) => Size): {node: WorkbenchTree; size: Size} {
  if (tree.kind === 'leaf') return {node:tree.node,size:sizeLeaf(tree.rect)};
  if (tree.kind === 'nested') {
    const body = rebuild(tree.body,sizeLeaf);
    // Closed child sizes and per-pane view settings are not visible geometry.
    return {node:{...tree.node,nested:body.node},size:body.size};
  }
  return joinMeasured(tree.node,rebuild(tree.first,sizeLeaf),rebuild(tree.second,sizeLeaf));
}

/** At the same factor all leaf extents scale, but gaps remain fixed.
 * Therefore the outside extent is a monotone sum/max of linear pieces, not
 * simply the old outer width times factor. This also handles T-shaped rows. */
function scaledExtent(tree: Geometry, axis: Axis, factor: number): number {
  if (tree.kind === 'leaf') return along(tree.rect,axis)*factor;
  if (tree.kind === 'nested') return scaledExtent(tree.body,axis,factor);
  const a=scaledExtent(tree.first,axis,factor),b=scaledExtent(tree.second,axis,factor);
  return tree.node.axis===axis ? a+b+splitGap(tree.node) : Math.max(a,b);
}

function scaleForExtent(tree: Geometry, axis: Axis, target: number, low: number, high: number): number {
  const extent = (scale: number) => scaledExtent(tree,axis,scale);
  let a=extent(low),b=extent(high);
  if (target<=a) return low;
  if (target>=b) return high;
  // Interpolation is exact for simple strips, and converges quickly through
  // piecewise-linear T shapes; bisection avoids pathological tiny steps.
  for(let i=0;i<48;i++){
    const estimate = low+(high-low)*(target-a)/(b-a);
    const factor = i%2===0 ? estimate : (low+high)/2;
    if (factor<=low || factor>=high) break;
    const value = extent(factor);
    if (value===target) return factor;
    if (value<target) { low=factor;a=value; }
    else { high=factor;b=value; }
    if (b-a<=EPSILON) break;
  }
  return low; // never cross the requested maximum extent due to roundoff
}

function withMeasured(layout: WorkbenchLayout, result: ReturnType<typeof rebuild>): WorkbenchLayout {
  return {...layout,root:result.node,width:result.size.width,height:result.size.height};
}

/** Combine the two pointer-derived scale estimates using their relative
 * displacement. A one-axis keyboard step still advances exactly that axis,
 * while corner dragging is continuous even at the x/y dominance boundary. */
export function resizeProportional(layout: WorkbenchLayout, width: number, height: number): WorkbenchLayout {
  if (!finite(width)||!finite(height)||width===layout.width&&height===layout.height) return layout;
  const w=clamp(width,0,MAX_EXTENT),h=clamp(height,0,MAX_EXTENT);
  const dx=Math.abs(w/layout.width-1),dy=Math.abs(h/layout.height-1);
  if(dx+dy===0)return layout;
  const blend=(x:()=>number,y:()=>number)=>dx===0?y():dy===0?x():(x()*dx+y()*dy)/(dx+dy);
  if (!layout.root) {
    const factor = clamp(blend(()=>w/layout.width,()=>h/layout.height),
      Math.max(MIN_SIZE.width/layout.width,MIN_SIZE.height/layout.height),
      Math.min(MAX_EXTENT/layout.width,MAX_EXTENT/layout.height));
    return factor===1 ? layout : {...layout,width:clamp(layout.width*factor,MIN_SIZE.width,MAX_EXTENT),
      height:clamp(layout.height*factor,MIN_SIZE.height,MAX_EXTENT)};
  }
  const tree=measure(layout.root,rootRect(layout));
  let minScale=0,maxScale=Infinity;
  visitLeaves(tree,rect=>{
    minScale=Math.max(minScale,MIN_SIZE.width/rect.width,MIN_SIZE.height/rect.height);
    maxScale=Math.min(maxScale,MAX_EXTENT/rect.width,MAX_EXTENT/rect.height);
  });
  // Avoid a roundoff below an exact minimum while preserving one factor.
  minScale=Math.min(1,minScale+Number.EPSILON*Math.max(1,minScale));
  maxScale=Math.max(1,maxScale);
  let factor=blend(()=>scaleForExtent(tree,'x',w,minScale,maxScale),
    ()=>scaleForExtent(tree,'y',h,minScale,maxScale));
  for(const axis of ['x','y'] as const){
    if(scaledExtent(tree,axis,factor)>MAX_EXTENT)
      factor=scaleForExtent(tree,axis,MAX_EXTENT,minScale,factor);
  }
  if(Math.abs(factor-1)<=Number.EPSILON*8)return layout;
  return withMeasured(layout,rebuild(tree,rect=>({width:rect.width*factor,height:rect.height*factor})));
}

/** An outer edge cannot shrink beyond the unchanged internal branch which
 * ends nearest to it. That branch may join the edge on the next gesture. */
export function resizeEdge(layout: WorkbenchLayout, axis: Axis, target: number): WorkbenchLayout {
  if(!finite(target))return layout;
  const extent=along(layout,axis);
  if(target===extent)return layout;
  if(!layout.root) {
    const next=clamp(target,along(MIN_SIZE,axis),MAX_EXTENT);
    if(next===extent)return layout;
    return axis==='x'?{...layout,width:next}:{...layout,height:next};
  }
  const tree=measure(layout.root,rootRect(layout));
  const end=(rect:Rect)=>origin(rect,axis)+along(rect,axis);
  const touches=(rect:Rect)=>Math.abs(end(rect)-extent)<=EPSILON;
  let minDelta=-Infinity;
  visitLeaves(tree,rect=>{
    minDelta=Math.max(minDelta,touches(rect)?along(MIN_SIZE,axis)-along(rect,axis):end(rect)-extent);
  });
  const delta=clamp(target-extent,Math.min(minDelta,0),MAX_EXTENT-extent);
  if(Math.abs(delta)<=EPSILON)return layout;
  return withMeasured(layout,rebuild(tree,rect=>{
    const d=touches(rect)?delta:0;
    return {width:rect.width+(axis==='x'?d:0),height:rect.height+(axis==='y'?d:0)};
  }));
}
