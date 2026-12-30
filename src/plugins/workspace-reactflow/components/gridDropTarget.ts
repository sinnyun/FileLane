import type { Context } from 'cordis';
import { transferPaths, type GridDragBatch } from '../logic/folderGrid';
import { getFolderWorkbench } from './useFolderWorkbench';
import { gridTransferCurrent, type GridTransferRequest } from './gridTransfer';

export type GridDrop =
  | {kind:'blocked';hint:string;notify?:boolean}
  | {kind:'reorder';key:string;hint:string}
  | {kind:'transfer';request:GridTransferRequest;hint:string;element:HTMLElement};

// Cover-flow cards are themselves buttons; don't mistake the card for its nested controls.
export function childDropTile(hit:Element|null) {
  const tile=hit?.closest<HTMLElement>('[data-grid-child-dir]');
  if (!tile || !tile.closest('[data-grid-drop-folder]')) return null;
  const control=hit?.closest('button,input,select,a,[data-wb-controls]');
  return control && tile.contains(control) && control!==tile ? null : tile;
}

export function gridDropTarget(ctx:Context,root:HTMLElement|null,hit:Element|null,sourceId:string,grid:GridDragBatch):GridDrop|null {
  if(!root||!hit||!root.contains(hit)||!grid.isCurrent())return {kind:'blocked',hint:'已取消或不在画布内'};
  const panel=hit.closest<HTMLElement>('[data-grid-drop-folder]');
  if(panel){
    const dest=panel.dataset.gridDropFolder;
    if(!dest||hit.closest('.fl-rf-folder-header,.fl-workbench-source,.fl-grid-selection,.fl-working,[data-working-folder],.fl-rf-folder-more,.fl-cover-nav,.fl-cover-layout,[data-wb-controls]'))
      return {kind:'blocked',hint:'请拖到文件网格内容区'};
    const tile=childDropTile(hit);
    if(!tile && hit.closest('[data-grid-child-dir]'))return {kind:'blocked',hint:'请拖到子文件夹卡片上'};
    const svc=getFolderWorkbench(ctx);
    if(!tile && dest===sourceId) {
      const key=hit.closest<HTMLElement>('[data-grid-key]')?.dataset.gridKey;
      return key && svc?.getPane(sourceId)?{kind:'reorder',key,hint:'松开排到此项之前 · 仅改变显示顺序'}:{kind:'blocked',hint:'拖到子文件夹可传输文件'};
    }
    const state=ctx.canvasState.getState(),a=state.items.get(sourceId),b=state.items.get(dest);
    const host=b?.sourcePath, target=tile?tile.dataset.gridChildDir:host;
    const unavailable:GridDrop={kind:'blocked',hint:'目标目录不可用于文件传输',notify:true};
    if(!ctx.bridge.isTauri()||!a?.sourcePath||!host||!target)return unavailable;
    const paths=transferPaths(grid.items,a.sourcePath,target);
    if(!paths)return {kind:'blocked',hint:'请选择同一源目录中的真实文件，且目标须为不同目录',notify:true};
    const request:GridTransferRequest={sourceId,targetId:dest,sourceDir:a.sourcePath,targetDir:target,root:state.rootPath,
      project:ctx.canvasState.getDocumentEpoch(),paths,sourceCurrent:grid.isCurrent,
      sourceManaged:!!svc?.getPane(sourceId),targetManaged:!!svc?.getPane(dest),
      child:tile?{parent:host,id:tile.dataset.gridChildId??'',current:()=>root.contains(tile)&&tile.closest('[data-grid-drop-folder]')===panel&&
        panel.dataset.gridDropFolder===dest&&tile.dataset.gridChildDir===target}:undefined};
    if(!gridTransferCurrent(ctx,request))return unavailable;
    return {kind:'transfer',hint:'松开选择复制或移动到「'+(tile?target.split(/[\\/]/).pop():b?.title)+'」',element:tile??panel,request};
  }
  if(!hit.matches('.react-flow__pane,.react-flow__renderer,.react-flow__viewport')||hit.closest('.react-flow__node,[data-workbench]'))
    return {kind:'blocked',hint:'此处不是文件网格或画布空白处'};
  return null;
}
