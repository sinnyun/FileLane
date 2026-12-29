import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';

export function getFolderWorkbench(ctx:Context):FolderWorkbenchService|undefined {
  try{return ctx.get('folderWorkbench') as FolderWorkbenchService|undefined;}catch{return undefined;}
}
export function useFolderWorkbench(ctx:Context) {
  const subscribe=useCallback((notify:()=>void)=>ctx.on('internal/service',(name:string)=>{if(name==='folderWorkbench')notify();}),[ctx]);
  const read=useCallback(()=>getFolderWorkbench(ctx),[ctx]);
  return useSyncExternalStore(subscribe,read,read);
}
