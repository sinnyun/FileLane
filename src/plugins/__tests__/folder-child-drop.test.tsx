import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasItem } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import plugin from '../feature-folder-workbench';
import focus from '../feature-folder-focus';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import { FolderGridTransfer } from '../workspace-reactflow/components/FolderGridTransfer';
import { useWorkspaceActions } from '../workspace-reactflow/components/useWorkspaceActions';
import { WorkspaceActionsContext } from '../workspace-reactflow/types/workspaceActions';
import { createLazyThumbStore } from '../workspace-reactflow/components/workspaceHelpers';

const active = new Set<FrontendKernel>();
const elementFromPoint = document.elementFromPoint;
afterEach(() => { cleanup(); for (const k of active) k.dispose(); active.clear(); document.elementFromPoint = elementFromPoint; vi.restoreAllMocks(); });
const root = 'C:/测试';
const folder: CanvasItem = { id: 'parent', kind: 'folder', title: '父目录', sourcePath: root+'/父目录', archiveSource: null, mimeType: null,
  position: {x:0,y:0}, size:{width:520,height:400}, rotation:0,zIndex:0,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{} };
const child = (id:string,kind:CanvasItem['kind']):CanvasItem => ({...folder,id,kind,title:id,sourcePath:folder.sourcePath+'/'+id,parentGroupId:folder.id});
const file = child('原文件.txt','file'), other = child('另一个.txt','file'), sub = child('子目录','folder');
async function fixture(managed:boolean, mode='grid', sourceFocus=false) {
  const k = new FrontendKernel(); active.add(k); k.registerPlugin(plugin); k.registerPlugin(focus); await k.boot({loadConfig:false});
  k.state.setWorkspaceMeta('测试',root);
  const f={...folder, metadata: {viewMode: mode,...(sourceFocus?{workingOpen:true,workingFiles:JSON.stringify([{id:file.id,path:file.sourcePath,name:file.title,kind:'file'}])}:{})}};
  k.state.commitGraph({upserts:[f,sub,file,other]});
  if(managed)(k.ctx.get('folderWorkbench') as FolderWorkbenchService).add(f);
  vi.spyOn(k.bridge,'isTauri').mockReturnValue(true);
  const transfer = vi.fn((req:{paths?: readonly string[]; target?:string; mode?:string})=>{
    const from=req.paths![0]!,to=req.target+'/'+from.split('/').at(-1);
    return {changed:true,newPath:to,changes:req.mode==='move'?[{from,to}]:[]};
  });
  k.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS,transfer);
  const host=document.createElement('div'); document.body.append(host);
  host.getBoundingClientRect=()=>new DOMRect(0,0,900,600);
  const thumb=createLazyThumbStore(), gesture={current:null};
  const hook=renderHook(()=>useWorkspaceActions({ctx:k.ctx,containerRef:{current:host},childDragCleanupRef:gesture,lazyThumbStore:thumb,
    dropTargetFolderId:null,focusedContainerId:null,handleExpandArchive:vi.fn(),fitView:vi.fn(),screenToFlowPosition:p=>p,
    setSelectedEdgeId:vi.fn(),setQuickPeek:vi.fn(),setSideExpandFolderId:vi.fn(),setLightboxItem:vi.fn(),setFocusedContainerId:vi.fn(),setChildDragGhost:vi.fn()}));
  const actions=hook.result.current.actions;
  const ui=render(<ReactFlowProvider><WorkspaceActionsContext.Provider value={actions}><FolderNode item={f}
    childCount={3} childPreviews={[sub,file,other]}/></WorkspaceActionsContext.Provider></ReactFlowProvider>,{container:host});
  const tile=(name:string)=>host.querySelector<HTMLElement>('[data-grid-key="'+(folder.sourcePath+'/'+name).toLowerCase()+'"]')!;
  function drag(from:HTMLElement, to:HTMLElement, beforeUp?:()=>void) {
    expect(from).toBeTruthy();expect(to).toBeTruthy();
    document.elementFromPoint=()=>to.firstElementChild??to;
    fireEvent.pointerDown(from,{pointerId:1,pointerType:'mouse',button:0,clientX:20,clientY:20});
    fireEvent.pointerMove(window,{pointerId:1,pointerType:'mouse',buttons:1,clientX:130,clientY:90});
    try {beforeUp?.();} finally {fireEvent.pointerUp(window,{pointerId:1,pointerType:'mouse',button:0,clientX:130,clientY:90});}
  }
  return {k,transfer,ui,actions,hook,host,tile,drag};
}
it.each([[true,'grid'],[false,'list'],[true,'stack']] as const)('目录卡片是实际磁盘目标，不是排序：主容器=%s, %s',async(managed,mode)=>{
  const s=await fixture(managed,mode);
  s.drag(s.tile(file.title),s.tile(sub.title),()=>expect(s.tile(sub.title).dataset.gridDrop).toBe('true'));
  const request=s.hook.result.current.gridTransfer;
  expect(request?.targetDir).toBe(sub.sourcePath);expect(s.transfer).not.toHaveBeenCalled();
  expect(s.k.state.getState().items.get(folder.id)?.metadata.gridItemOrder).toBeUndefined();
  const ui=render(<FolderGridTransfer request={request!} finish={s.hook.result.current.finishGridTransfer}/>);
  fireEvent.click(ui.getByRole('button',{name:'取消'}));
  expect(s.hook.result.current.gridTransfer).toBeNull();expect(s.transfer).not.toHaveBeenCalled();
  ui.unmount();
  s.drag(s.tile(file.title),s.tile(sub.title));
  await act(async()=>{s.hook.result.current.finishGridTransfer('move');});
  expect(s.transfer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({mode:'move',target:sub.sourcePath,paths:[file.sourcePath]}));
  expect(s.k.state.getState().items.get(file.id)?.sourcePath).toBe(sub.sourcePath+'/'+file.title);
});
it('确认前移除目录卡时不会对过期目标写入',async()=>{
  const s=await fixture(false);
  s.drag(s.tile(file.title),s.tile(sub.title));expect(s.hook.result.current.gridTransfer?.targetDir).toBe(sub.sourcePath);
  s.ui.unmount();
  await act(async()=>{s.hook.result.current.finishGridTransfer('copy');});expect(s.transfer).not.toHaveBeenCalled();
});

it('从焦点区拖到子文件夹卡片时仍以目录为目标；拖回普通文件区只移出焦点',async()=>{
  const s=await fixture(true,'grid',true),start=s.tile(file.title);
  expect(start.closest('[data-working-folder]')).toBeTruthy();
  s.drag(start,s.tile(sub.title));expect(s.hook.result.current.gridTransfer?.targetDir).toBe(sub.sourcePath);
  await act(async()=>s.hook.result.current.finishGridTransfer(null));expect(s.transfer).not.toHaveBeenCalled();
  s.drag(start,s.tile(other.title));
  expect(s.hook.result.current.gridTransfer).toBeNull();expect(s.transfer).not.toHaveBeenCalled();
  expect(JSON.parse(String(s.k.state.getState().items.get(folder.id)?.metadata.workingFiles))).toEqual([]);
});
it('已展开的子文件夹内容区同样接受文件，批量复制不改源名或路径',async()=>{
  const s=await fixture(false);
  const ui=render(<ReactFlowProvider><WorkspaceActionsContext.Provider value={s.actions}><FolderNode item={sub}
    childCount={0} childPreviews={[]}/></WorkspaceActionsContext.Provider></ReactFlowProvider>,{container:s.host.appendChild(document.createElement('section'))});
  const area=ui.container.querySelector<HTMLElement>('.fl-rf-folder-empty')!;
  fireEvent.click(s.tile(file.title));fireEvent.click(s.tile(other.title),{ctrlKey:true});
  s.drag(s.tile(file.title),area);
  const req=s.hook.result.current.gridTransfer;
  expect(req?.targetDir).toBe(sub.sourcePath);expect(req?.paths).toEqual([file.sourcePath,other.sourcePath]);
  await act(async()=>s.hook.result.current.finishGridTransfer('copy'));
  expect(s.transfer).toHaveBeenCalledTimes(2);
  expect(s.k.state.getState().items.get(file.id)?.sourcePath).toBe(file.sourcePath);
});
it('取消和普通卡之前的重排均不写磁盘，拖过锁定目录不会误排序',async()=>{
  const s=await fixture(true);
  s.drag(s.tile(other.title),s.tile(file.title));
  expect(s.hook.result.current.gridTransfer).toBeNull();expect(s.transfer).not.toHaveBeenCalled();
  expect(String(s.k.state.getState().items.get(folder.id)?.metadata.gridItemOrder)).toContain(file.title);
  const before=s.k.state.getState().items.get(folder.id)?.metadata.gridItemOrder;
  act(()=>s.k.state.commitGraph({upserts:[{...sub,metadata:{locked:true}}]}));
  s.drag(s.tile(file.title),s.tile(sub.title));
  expect(s.hook.result.current.gridTransfer).toBeNull();expect(s.transfer).not.toHaveBeenCalled();
  expect(s.k.state.getState().items.get(folder.id)?.metadata.gridItemOrder).toBe(before);
});
