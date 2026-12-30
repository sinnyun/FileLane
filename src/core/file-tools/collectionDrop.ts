import type { Context } from 'cordis';
import { addToShelf, getShelfItems, setShelfOpen, type ShelfItem } from './shelf';
import { IPC_COMMANDS } from '@shared/protocol';
import { getParentPath, getPathBaseName, normalizePathKey } from '../shell/projectStore';

export type CollectionTarget = { kind: 'shelf' | 'archive'; element: HTMLElement };
export type CollectionItem = {
  path: string; name: string; isDir: boolean; size?:number; mtimeMs?:number; offline?:boolean;
};
export function collectionTarget(element: Element | null | undefined): CollectionTarget | undefined {
  if(element?.closest('[hidden], [inert]'))return;
  const shelf = element?.closest<HTMLElement>('[data-drop-shelf]');
  if (shelf) return {kind:'shelf',element:shelf};
  const archive=element?.closest<HTMLElement>('[data-drop-archive]');
  return archive ? {kind:'archive',element:archive}:undefined;
}
export function shelfSource(element: Element | null | undefined): ShelfItem['source'] {
  const workspace=element?.closest<HTMLElement>('[data-workspace]')?.dataset.workspace;
  return workspace==='project'?'project':workspace==='library'||workspace==='archive'?'library':'browse';
}
export function validShelfPath(path:string): boolean {
  return Boolean(path && !path.includes('\0') && /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path)
    && !/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(path));
}
export function collectReferenceItems(ctx:Context,target:CollectionTarget,items:readonly CollectionItem[],source:ShelfItem['source']) {
  if (!items.length || items.some(item=>item.offline||!validShelfPath(item.path))) {
    ctx.ui.pushToast('只能收录真实的本地文件或文件夹','warning'); return;
  }
  if(target.kind==='archive'){
    const {group,tag}=target.element.dataset;
    ctx.emit('archive:collect',{paths:items.map(i=>i.path),group,tag});
    return;
  }
  const added=addToShelf(items.map(item=>({path:item.path,name:item.name,isDir:item.isDir,source,
    ...(item.size===undefined?{}:{size:item.size}),...(item.mtimeMs===undefined?{}:{mtimeMs:item.mtimeMs})})));
  if(added)setShelfOpen(true);
  ctx.ui.pushToast(added?'已加入收集篮（'+added+' 项）':'所选文件已在收集篮中',added?'success':'info');
}

/** Directories are resolved together, using the common filesystem listing API.
 * Never guess file vs directory from extension, or silently import a virtual path. */
export async function collectExternalShelfPaths(ctx:Context,paths:readonly string[],source:ShelfItem['source']='browse') {
  const unique = new Map<string,string>();
  for (const path of paths) if(typeof path==='string' && validShelfPath(path) && !unique.has(normalizePathKey(path))) unique.set(normalizePathKey(path),path);
  const existing=new Set(getShelfItems().map(i=>normalizePathKey(i.path)));
  const pending=new Map<string,{parent:string;paths:string[]}>();
  for(const [pathKey,path] of unique){
    if(existing.has(pathKey))continue;
    const parent=getParentPath(path);
    const id=parent??path;
    const key=normalizePathKey(id);
    const group=pending.get(key)??{parent:id,paths:[]};group.paths.push(path);pending.set(key,group);
  }
  let unavailable=paths.filter(path=>typeof path!=='string'||!validShelfPath(path)).length;
  const entries:ShelfItem[]=[];
  const parents=[...pending.values()];
  // Bound concurrency for Explorer dropping from many different directories.
  for(let from=0;from<parents.length;from+=4){
    await Promise.all(parents.slice(from,from+4).map(async ({parent,paths:list})=>{
      const needed=new Map(list.map(p=>[normalizePathKey(p),p]));
      try {
        if (list.length===1 && !getParentPath(list[0]!)) {
          const result=await ctx.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN,{parentPath:parent,offset:0,limit:1,includeHidden:true});
          if(!Array.isArray(result?.entries))return;
          entries.push({path:parent,name:getPathBaseName(parent)||parent,isDir:true,source});needed.clear();return;
        }
        const limit=500;
        for(let offset=0;needed.size;){
          const result=await ctx.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN,{parentPath:parent,offset,limit,includeHidden:true});
          if(!result?.entries?.length)break;
          for(const item of result.entries){
            const key=normalizePathKey(item.path);
            if(!needed.has(key))continue;
            needed.delete(key);
            entries.push({path:item.path,name:item.name,isDir:item.kind==='folder',size:item.size,mtimeMs:item.mtimeMs,source});
          }
          offset+=result.entries.length;
          if(offset>=result.totalCount)break;
        }
      }catch{/* Unavailable paths never masquerade as known files. */}
      finally{unavailable+=needed.size;}
    }));
  }
  const byKey=new Map(entries.map(i=>[normalizePathKey(i.path),i]));
  const added=addToShelf([...unique.keys()].flatMap(k=>byKey.get(k)?[byKey.get(k)!]:[]));
  if(added||unavailable)ctx.ui.pushToast('已收集 '+added+' 项'+(unavailable?'，'+unavailable+' 项不可访问或无效':''),unavailable?'warning':'success');
  else if(unique.size)ctx.ui.pushToast('所选文件已在收集篮中','info');
  return {added,unavailable};
}
