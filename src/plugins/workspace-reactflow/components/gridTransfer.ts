import type { Context } from 'cordis';
import type { DiskChange } from '@shared/protocol';
import { IPC_COMMANDS } from '@shared/protocol';
import { transferFile } from '@core/file-tools/transfer';
import { syncDisk } from '@core/file-tools/sync';
import { pathKey } from '../logic/folderGrid';
import { getFolderWorkbench } from './useFolderWorkbench';
export interface GridTransferRequest {
  paths:string[]; sourceId:string; targetId:string; sourceDir:string; targetDir:string; root:string|null; project:number;
  sourceCurrent:()=>boolean;
}
export function gridTransferCurrent(ctx:Context,r:GridTransferRequest) {
  const state=ctx.canvasState.getState();
  const a=state.items.get(r.sourceId),b=state.items.get(r.targetId);
  const svc=getFolderWorkbench(ctx),ap=svc?.getPane(r.sourceId),bp=svc?.getPane(r.targetId);
  return ctx.canvasState.getDocumentEpoch()===r.project && !!ap && !!bp && !ap.pathStatus && !bp.pathStatus && state.rootPath===r.root && a?.kind==='folder' && b?.kind==='folder' &&
    !!a.sourcePath && !!b.sourcePath && pathKey(a.sourcePath)===pathKey(r.sourceDir) &&
    pathKey(b.sourcePath)===pathKey(r.targetDir) && !a.metadata.locked && !b.metadata.locked &&
    !a.metadata.diskMissing && !b.metadata.diskMissing;
}
export async function performGridTransfer(ctx:Context,r:GridTransferRequest,mode:'copy'|'move') {
  if(!ctx.bridge.isTauri()||!gridTransferCurrent(ctx,r)||!r.sourceCurrent()){
    ctx.ui.pushToast('目录或选择已变化，未开始文件传输','warning');return;
  }
  const verb=mode==='copy'?'复制':'移动';
  const task=ctx.tasks.startTask({category:mode,title:verb+'文件 · '+r.paths.length+' 项',total:r.paths.length,detail:r.targetDir});
  let cancelled=false,job='',done=0;
  const errors:string[]=[];
  ctx.tasks.setCancelHandler(task,()=>{cancelled=true;if(job)void ctx.bridge.invoke(IPC_COMMANDS.FS_TOOLS,{op:'cancel',job}).catch(()=>{});});
  try {
    for(const path of r.paths){
      if(cancelled||!gridTransferCurrent(ctx,r)){cancelled=true;break;}
      job=crypto.randomUUID();
      try{
        const res=await transferFile(ctx.bridge,job,path,r.targetDir,mode,()=>cancelled);
        if(!res.newPath)throw new Error('没有收到目标文件路径');
        done++;
        let changes:DiskChange[]=res.changes??[];
        if(mode==='move'&&!changes.length)changes=[{from:path,to:res.newPath}];
        if(ctx.canvasState.getDocumentEpoch()===r.project&&ctx.canvasState.getState().rootPath===r.root)syncDisk(ctx.canvasState,changes,[r.sourceDir,r.targetDir]);
        ctx.tasks.updateTask(task,{completed:done,detail:path});
      }catch(e){errors.push(path+' · '+String(e));}finally{job='';}
    }
    const detail=verb+' '+done+'/'+r.paths.length+' 项'+(errors.length?'；'+errors.join('\n'):'');
    if(cancelled)ctx.tasks.cancelTask(task,detail);
    else if(errors.length)ctx.tasks.failTask(task,detail);
    else ctx.tasks.completeTask(task,detail);
    ctx.ui.pushToast(detail,cancelled||errors.length?'warning':'success');
  } finally {ctx.tasks.setCancelHandler(task);}
}
