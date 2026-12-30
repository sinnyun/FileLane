import type { Context } from 'cordis';
import type { DiskChange } from '@shared/protocol';
import { IPC_COMMANDS } from '@shared/protocol';
import { transferFile } from '@core/file-tools/transfer';
import { syncDisk } from '@core/file-tools/sync';
import { isDiskEntry } from '@shared/diskEntry';
import { isImmediateDirectory, pathKey } from '../logic/folderGrid';
import { getFolderWorkbench } from './useFolderWorkbench';
export interface GridTransferRequest {
  paths:string[]; sourceId:string; targetId:string; sourceDir:string; targetDir:string; root:string|null; project:number;
  sourceCurrent:()=>boolean;
  sourceManaged?:boolean; targetManaged?:boolean;
  child?:{parent:string;id:string;current:()=>boolean};
}
export function gridTransferCurrent(ctx:Context,r:GridTransferRequest) {
  const state=ctx.canvasState.getState();
  const a=state.items.get(r.sourceId),b=state.items.get(r.targetId);
  const svc=getFolderWorkbench(ctx),ap=svc?.getPane(r.sourceId),bp=svc?.getPane(r.targetId);
  // Existing cross-workbench requests require both panes. A physical free folder
  // is a valid host too, but a pane removed/rebound while the dialog is open isn't.
  if(ctx.canvasState.getDocumentEpoch()!==r.project||state.rootPath!==r.root||
    !!ap!==(r.sourceManaged??true)||!!bp!==(r.targetManaged??true)||ap?.pathStatus||bp?.pathStatus||
    a?.kind!=='folder'||b?.kind!=='folder'||!isDiskEntry(a)||!isDiskEntry(b)||
    a.metadata.locked||b.metadata.locked||pathKey(a.sourcePath)!==pathKey(r.sourceDir))return false;
  if(!r.child)return pathKey(b.sourcePath)===pathKey(r.targetDir);
  if(pathKey(b.sourcePath)!==pathKey(r.child.parent)||!isImmediateDirectory(r.targetDir,b.sourcePath))return false;
  // Lazy directory entries need not be standalone canvas nodes. If materialized,
  // reject a locked, missing or replaced entry rather than trusting stale markup.
  const child=state.items.get(r.child.id);
  return !child || (child.kind==='folder'&&isDiskEntry(child)&&!child.metadata.locked&&pathKey(child.sourcePath)===pathKey(r.targetDir));
}
export async function performGridTransfer(ctx:Context,r:GridTransferRequest,mode:'copy'|'move') {
  if(!ctx.bridge.isTauri()||!gridTransferCurrent(ctx,r)||!r.sourceCurrent()||(r.child&&!r.child.current())){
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
