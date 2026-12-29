import type { Context } from 'cordis';
import { transferPaths, type GridDragBatch } from '../logic/folderGrid';
import { getFolderWorkbench } from './useFolderWorkbench';
import type { GridTransferRequest } from './gridTransfer';
export type GridDrop =
  | {kind:'blocked';hint:string}
  | {kind:'reorder';key:string;hint:string}
  | {kind:'transfer';request:GridTransferRequest;hint:string;element:HTMLElement};
export function gridDropTarget(ctx:Context,root:HTMLElement|null,hit:Element|null,sourceId:string,grid:GridDragBatch):GridDrop|null {
  if(!root||!hit||!root.contains(hit)||!grid.isCurrent())return {kind:'blocked',hint:'已取消或不在画布内'};
  const panel=hit.closest<HTMLElement>('[data-grid-drop-folder]');
  if(panel){
    const dest=panel.dataset.gridDropFolder;
    if(!dest||hit.closest('.fl-rf-folder-header,.fl-workbench-source,.fl-grid-selection,.fl-working,[data-working-folder],.fl-rf-folder-more,.fl-cover-nav, [data-wb-controls]'))
      return {kind:'blocked',hint:'请拖到文件网格内容区'};
    if(dest===sourceId) {
      const key=hit.closest<HTMLElement>('[data-grid-key]')?.dataset.gridKey;
      return key?{kind:'reorder',key,hint:'松开排到此项之前 · 仅改变显示顺序'}:{kind:'blocked',hint:'拖到另一文件卡上调整显示顺序'};
    }
    const state=ctx.canvasState.getState(),a=state.items.get(sourceId),b=state.items.get(dest);
    const svc=getFolderWorkbench(ctx),srcPane=svc?.getPane(sourceId),dstPane=svc?.getPane(dest);
    if(!ctx.bridge.isTauri()||!srcPane||!dstPane||srcPane.pathStatus||dstPane.pathStatus||!a?.sourcePath||!b?.sourcePath||
       a.metadata.locked||b.metadata.locked||a.metadata.diskMissing||b.metadata.diskMissing)return {kind:'blocked',hint:'目标目录不可用于文件传输'};
    const paths=transferPaths(grid.items,a.sourcePath,b.sourcePath);
    if(!paths)return {kind:'blocked',hint:'请选择同一源目录中的真实文件，且目标须为不同目录'};
    return {kind:'transfer',hint:'松开选择复制或移动 · 不会立即更改磁盘',element:panel,
      request:{sourceId,targetId:dest,sourceDir:a.sourcePath,targetDir:b.sourcePath,root:state.rootPath,project:ctx.canvasState.getDocumentEpoch(),paths,sourceCurrent:grid.isCurrent}};
  }
  if(!hit.matches('.react-flow__pane,.react-flow__renderer,.react-flow__viewport')||hit.closest('.react-flow__node,[data-workbench]'))
    return {kind:'blocked',hint:'此处不是文件网格或画布空白处'};
  return null;
}

