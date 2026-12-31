import type {CanvasItem} from '@shared/domain';
import { TOP_LEVEL_GAP, type Rect, type WorkbenchLayout } from './layout';
import { rootRect } from './layoutModel';

const intersects=(a:Rect,b:Rect)=>a.x<b.x+b.width && a.x+a.width>b.x &&
  a.y<b.y+b.height && a.y+a.height>b.y;

function itemRect(item:CanvasItem):Rect {
  const {x,y}=item.position, {width:w,height:h}=item.size;
  if (!item.rotation) return {x,y,width:w,height:h};
  const angle=item.rotation*Math.PI/180, sin=Math.abs(Math.sin(angle)),cos=Math.abs(Math.cos(angle));
  const width=w*cos+h*sin, height=w*sin+h*cos;
  return {x:x+(w-width)/2,y:y+(h-height)/2,width,height};
}

export function overlapsWorkbench(layout: WorkbenchLayout, item: CanvasItem) {
  return intersects(itemRect(item), rootRect(layout));
}

/** Project onto each outer edge, skipping occupied intervals along the way.
 * Use the shortest translation and keep the original rotation and size. */
export function clearWorkbench(layout: WorkbenchLayout, item: CanvasItem, others: Iterable<CanvasItem>,
  ignore: (id: string) => boolean) {
  const r = itemRect(item);
  if (!intersects(r, rootRect(layout))) return;
  const obstacles: Rect[] = [];
  for (const other of others) {
    if (other.id !== item.id && !ignore(other.id)) obstacles.push(itemRect(other));
  }
  const gap = TOP_LEVEL_GAP;
  function distance(axis: 'x' | 'y', sign: number) {
    const horizontal = axis === 'x';
    const extent = horizontal ? r.width : r.height;
    const start = sign > 0 ? (horizontal ? layout.width : layout.height) - r[axis] : r[axis] + extent;
    let delta = start + gap;
    const intervals = [];
    for (const o of obstacles) {
      if (horizontal ? o.y >= r.y+r.height || o.y+o.height <= r.y
                     : o.x >= r.x+r.width || o.x+o.width <= r.x) continue;
      const length = horizontal ? o.width : o.height;
      const near = sign > 0 ? o[axis]-r[axis]-extent : r[axis]-o[axis]-length;
      intervals.push({ near, far: near + extent + length });
    }
    for (const {near, far} of intervals.sort((a,b) => a.near-b.near)) {
      if (near >= delta) break;
      if (far > delta) delta = far + gap;
    }
    return delta * sign;
  }
  const [dx, dy] = [[distance('x',1),0], [distance('x',-1),0],
    [0,distance('y',1)], [0,distance('y',-1)]].sort(
      (a,b) => Math.hypot(...a)-Math.hypot(...b))[0]!;
  return {x:item.position.x + dx!, y:item.position.y + dy!};
}

export function expansionBlocker(before:WorkbenchLayout, after:WorkbenchLayout, items:Iterable<CanvasItem>,
  ignore:(id:string)=>boolean):boolean {
  for (const item of items) {
    if (!ignore(item.id) && overlapsWorkbench(after,item) && !overlapsWorkbench(before,item)) return true;
  }
  return false;
}
