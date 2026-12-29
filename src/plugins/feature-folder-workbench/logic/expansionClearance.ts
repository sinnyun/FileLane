import type {CanvasItem} from '@shared/domain';
import { layoutFrames, type Rect, type WorkbenchLayout } from './layout';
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

/** A workbench action may move its own panes, never unrelated canvas cards.
 * Preserve existing overlaps, but do not newly cover a card in unused space. */
export function expansionBlocker(before:WorkbenchLayout, after:WorkbenchLayout, items:Iterable<CanvasItem>,
  ignore:(id:string)=>boolean):boolean {
  const previousRoot=rootRect(before), nextRoot=rootRect(after);
  let oldFrames:Rect[]|undefined, newFrames:Rect[]|undefined;
  for(const item of items) {
    if(ignore(item.id)) continue;
    const rect=itemRect(item);
    if(!intersects(rect,nextRoot)) continue;
    newFrames ??=layoutFrames(after).panes.map(f=>f.rect);
    if(!newFrames.some(f=>intersects(rect,f))) continue;
    if(!intersects(rect,previousRoot)) return true;
    oldFrames ??=layoutFrames(before).panes.map(f=>f.rect);
    if(!oldFrames.some(f=>intersects(rect,f))) return true;
  }
  return false;
}
