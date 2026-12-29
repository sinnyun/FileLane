import type { DiskHistoryRebaseContext } from '@core/file-tools/sync';
import type { HistorySlice } from '@core/services/state.service';
import type { FolderWorkbenchDocument } from '../types';
import { decodeLayout, layoutFrames } from './layout';
import { rebaseWorkbenchPaths } from './sourcePaths';

const KEY='feature-folder-workbench';
function closedEntries(raw:unknown):Record<string,string>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  return Object.fromEntries(Object.entries(raw).filter(([,value])=>typeof value==='string'&&Boolean(value)));
}
/** Apply a confirmed disk change to each live/undo/redo snapshot independently.
 * The snapshot's own placement intent is respected; geometry and paths are
 * returned together and never trigger filesystem IO.
 */
export function rebaseWorkbenchHistory(context:DiskHistoryRebaseContext):Partial<HistorySlice>{
  const {before,after,rewritePath}=context;
  const raw=after.extensions?.[KEY] as FolderWorkbenchDocument|undefined;
  const layout=decodeLayout(raw);
  if(!layout||!before.items||!after.items)return after;
  const closed=closedEntries(raw?.closed);
  const rebased=rebaseWorkbenchPaths(layout,before.items,after.items,closed,rewritePath);
  if(rebased.layout===layout&&rebased.closed===closed)return after;
  const items=new Map(after.items);
  let geometryChanged=false;
  for(const frame of layoutFrames(rebased.layout).panes){
    const item=items.get(frame.pane.id);
    if(!item||item.kind!=='folder')continue;
    const {x,y,width,height}=frame.rect;
    if(item.position.x===x&&item.position.y===y&&item.size.width===width&&item.size.height===height)continue;
    items.set(item.id,{...item,position:{x,y},size:{width,height}});
    geometryChanged=true;
  }
  return {...after,items:geometryChanged?items:after.items,extensions:{
    ...after.extensions,[KEY]:{...raw,...rebased.layout,closed:rebased.closed},
  }};
}
