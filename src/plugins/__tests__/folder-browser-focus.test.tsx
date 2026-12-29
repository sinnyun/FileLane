import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReactFlowProvider } from '@xyflow/react';
import { useState, type SetStateAction } from 'react';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { FolderBrowserOverlay } from '../workspace-reactflow/components/FolderBrowserOverlay';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import { FolderBrowserToolbarAction } from '../workspace-reactflow/components/nodes/FolderBrowserToolbarAction';
import { useWorkspaceActions } from '../workspace-reactflow/components/useWorkspaceActions';
import { createLazyThumbStore } from '../workspace-reactflow/components/workspaceHelpers';
import { folderBrowserRequest,isFocusedFolderCurrent,type FocusedFolderRequest } from '../workspace-reactflow/logic/folderBrowserFocus';
import { WorkspaceActionsContext } from '../workspace-reactflow/types/workspaceActions';

vi.mock('@core/browser-workspace',()=>({
  FocusedFolderBrowser:({initialPath,onPathChange}:{initialPath:string;onPathChange:(path:string)=>void})=>
    <div data-testid="real-browser-contract" data-initial-path={initialPath}>
      <input aria-label="局部浏览输入" onKeyDown={e=>{if(e.key==='Escape')e.preventDefault();}}/>
      <button onClick={()=>onPathChange(initialPath+'/Nested')}>进入子目录</button>
    </div>,
}));
const kernels:FrontendKernel[]=[];
afterEach(()=>{cleanup();for(const k of kernels.splice(0))k.dispose();});
function item(id:string,kind:CanvasItem['kind']='folder',sourcePath:string|null='D:/Synthetic/'+id):CanvasItem{
  return {id,kind,title:id,sourcePath,archiveSource:null,mimeType:null,
    position:{x:20,y:40},size:{width:400,height:300},rotation:0,zIndex:1,
    parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{}};
}
const external={...item('外联参考','folder','E:/Synthetic External'),metadata:{isRef:true,externalFolderReference:true}};
const virtual=item('无真实路径','folder',null);
const group=item('分组','group',null);
const file=item('原文件','file');
async function kernelFixture(){
  const k=new FrontendKernel();kernels.push(k);await k.boot({loadConfig:false});
  k.state.commitGraph({upserts:[external,virtual,group,file]});return k;
}
it('physical folder request retains its real external path and rejects stale/virtual/group targets',()=>{
  const req=folderBrowserRequest(external,3)!;
  expect(req).toMatchObject({itemId:external.id,path:external.sourcePath,epoch:3});
  expect(isFocusedFolderCurrent(req,external,3)).toBe(true);
  expect(isFocusedFolderCurrent(req,external,4)).toBe(false);
  expect(isFocusedFolderCurrent(req,{...external,sourcePath:'E:/Moved'},3)).toBe(false);
  expect(folderBrowserRequest(virtual,3)).toBeNull();expect(folderBrowserRequest(group,3)).toBeNull();
  expect(folderBrowserRequest({...external,metadata:{diskMissing:true}},3)).toBeNull();
});
it('the real FolderNode focus action opens once with no camera mutation; group focus and exit keep original behavior',async()=>{
  const k=await kernelFixture();
  const fitView=vi.fn(async()=>true),legacy=vi.fn(),browse=vi.fn();
  let folderRequest:FocusedFolderRequest|null=null;
  const setFolder=vi.fn((next:SetStateAction<FocusedFolderRequest|null>)=>{
    folderRequest=typeof next==='function'?next(folderRequest):next;
  });
  const base={ctx:k.ctx,containerRef:{current:document.createElement('div')},childDragCleanupRef:{current:null},
    lazyThumbStore:createLazyThumbStore(),dropTargetFolderId:null,focusedContainerId:null,handleExpandArchive:vi.fn(),
    fitView,screenToFlowPosition:(point:{x:number;y:number})=>point,setSelectedEdgeId:vi.fn(),setQuickPeek:vi.fn(),
    setSideExpandFolderId:vi.fn(),setLightboxItem:vi.fn(),setFocusedContainerId:legacy,setChildDragGhost:vi.fn(),
    setFocusedFolderBrowser:setFolder,openBrowsePath:browse};
  const original=k.state.getState().viewport;
  const hooks=renderHook(({request,single}:{request:FocusedFolderRequest|null;single:string|null})=>useWorkspaceActions({
    ...base,focusedFolderBrowser:request,singleSelectedId:single,
  }),{initialProps:{request:null,single:external.id} as {request:FocusedFolderRequest|null;single:string|null}});
  const node=render(<ReactFlowProvider><WorkspaceActionsContext.Provider value={hooks.result.current.actions}>
    <FolderNode item={external}/></WorkspaceActionsContext.Provider></ReactFlowProvider>);
  fireEvent.click(screen.getByRole('button',{name:'聚焦'}));
  expect(folderRequest).toMatchObject({path:external.sourcePath,itemId:external.id});expect(legacy).not.toHaveBeenCalled();
  expect(fitView).not.toHaveBeenCalled();expect(k.state.getState().viewport).toBe(original);
  const first=folderRequest as FocusedFolderRequest|null;
  act(()=>hooks.result.current.actions.focusContainer(external.id));expect(folderRequest).toBe(first);
  hooks.rerender({request:first,single:external.id});
  act(()=>hooks.result.current.actions.exitFocus());expect(folderRequest).toBeNull();expect(fitView).not.toHaveBeenCalled();
  act(()=>hooks.result.current.actions.focusContainer(virtual.id));expect(folderRequest).toBeNull();expect(fitView).not.toHaveBeenCalled();
  hooks.rerender({request:null,single:null});
  act(()=>hooks.result.current.actions.focusContainer(group.id));
  expect(legacy).toHaveBeenCalledWith(group.id);
  expect(fitView).toHaveBeenLastCalledWith(expect.objectContaining({nodes:[{id:group.id}]}));
  node.unmount();
});
it('exposes the selected-file-folder toolbar action only for a current single physical folder, preserving project selection',async()=>{
  const k=await kernelFixture();
  const browse=vi.fn(),legacy=vi.fn();
  const args={ctx:k.ctx,containerRef:{current:document.createElement('div')},childDragCleanupRef:{current:null},
    lazyThumbStore:createLazyThumbStore(),dropTargetFolderId:null,focusedContainerId:null,handleExpandArchive:vi.fn(),
    fitView:vi.fn(),screenToFlowPosition:(point:{x:number;y:number})=>point,setSelectedEdgeId:vi.fn(),setQuickPeek:vi.fn(),
    setSideExpandFolderId:vi.fn(),setLightboxItem:vi.fn(),setFocusedContainerId:legacy,setChildDragGhost:vi.fn(),
    openBrowsePath:browse,singleSelectedId:external.id};
  k.state.setSelection([external.id]);
  const {result,rerender:rerenderHook}=renderHook(({single}:{single:string|null})=>useWorkspaceActions({...args,singleSelectedId:single}),
    {initialProps:{single:external.id} as {single:string|null}});
  function view(selected=true){return <WorkspaceActionsContext.Provider value={result.current.actions}>
    <FolderBrowserToolbarAction selected={selected} item={external}/>
    <FolderBrowserToolbarAction selected item={virtual}/>
    <FolderBrowserToolbarAction selected item={file}/>
    </WorkspaceActionsContext.Provider>}
  const ui=render(view());const button=screen.getByTestId('open-folder-in-browser');fireEvent.click(button);
  expect(browse).toHaveBeenCalledExactlyOnceWith(external.sourcePath);
  expect(k.state.getState().selection).toEqual(new Set([external.id]));
  const systemPreview=vi.fn(async()=>({sent:true}));
  k.bridge.setMockHandler(IPC_COMMANDS.HOST_SYSTEM_QUICKLOOK,systemPreview);
  act(()=>result.current.actions.quickLookOriginalFile?.(file));
  expect(systemPreview).toHaveBeenCalledExactlyOnceWith({path:file.sourcePath});
  // A virtual item cannot reach the system command.
  act(()=>result.current.actions.quickLookOriginalFile?.({...file,sourcePath:null}));
  expect(systemPreview).toHaveBeenCalledTimes(1);
  // A stale rendered button cannot act after the core selection became multiple.
  k.state.setSelection([external.id,file.id]);fireEvent.click(button);expect(browse).toHaveBeenCalledTimes(1);
  rerenderHook({single:null});ui.rerender(view());expect(screen.queryByTestId('open-folder-in-browser')).toBeNull();
  rerenderHook({single:external.id});ui.rerender(view(false));expect(screen.queryByTestId('open-folder-in-browser')).toBeNull();
});
it('floating browser exposes current path, restores the original focus and consumes only its unhandled Escape',async()=>{
  const k=await kernelFixture();
  const request=folderBrowserRequest(external,k.state.getDocumentEpoch())!;
  function Shell(){const [open,setOpen]=useState(false);return <><button onClick={()=>setOpen(true)}>打开</button>
    {open?<FolderBrowserOverlay ctx={k.ctx} request={request} onClose={()=>setOpen(false)}/>:null}</>;}
  render(<Shell/>);const trigger=screen.getByRole('button',{name:'打开'});trigger.focus();fireEvent.click(trigger);
  const overlay=screen.getByTestId('focused-folder-overlay');
  expect(document.activeElement).toBe(overlay);
  expect(screen.getByTestId('real-browser-contract')).toHaveAttribute('data-initial-path',external.sourcePath);
  fireEvent.click(screen.getByRole('button',{name:'进入子目录'}));
  expect(overlay).toHaveAttribute('data-folder-path',external.sourcePath+'/Nested');
  fireEvent.keyDown(screen.getByLabelText('局部浏览输入'),{key:'Escape'});expect(overlay).toBeInTheDocument();
  fireEvent.keyDown(overlay,{key:'Escape'});expect(screen.queryByTestId('focused-folder-overlay')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);fireEvent.click(screen.getByRole('button',{name:'关闭聚焦文件浏览器'}));
  expect(screen.queryByTestId('focused-folder-overlay')).toBeNull();
  expect(k.state.getState().items.get(external.id)?.sourcePath).toBe(external.sourcePath);
});

it('the shared panel can move and resize its focused browser without touching the canvas or remounting the current path',async()=>{
  const k=await kernelFixture();
  const request=folderBrowserRequest(external,k.state.getDocumentEpoch())!;
  const oldCanvas=k.state.getState();
  const key='filelane.floatingPanel.focused-folder-browser.v1';
  localStorage.removeItem(key);
  const original=HTMLElement.prototype.getBoundingClientRect;
  const geometry=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
    if(this.classList.contains('fl-rf-stage')||this.hasAttribute('data-floating-panel-layer')){
      return new DOMRect(80,60,1600,1100);
    }
    return original.call(this);
  });
  try {
    const view=render(<div className="fl-rf-stage"><FolderBrowserOverlay ctx={k.ctx} request={request} onClose={()=>{}}/></div>);
    const panel=view.getByTestId('focused-folder-overlay');
    const browser=view.getByTestId('real-browser-contract');
    expect(panel).toHaveAttribute('data-floating-panel-id','focused-folder-browser');
    expect(view.getByTestId('focused-folder-layer')).toHaveAttribute('data-floating-panel-layer','focused-folder-browser');
    fireEvent.click(screen.getByRole('button',{name:'进入子目录'}));
    expect(panel).toHaveAttribute('data-folder-path',external.sourcePath+'/Nested');
    const rect=()=>({x:Number.parseFloat(panel.style.left),y:Number.parseFloat(panel.style.top),
      width:Number.parseFloat(panel.style.width),height:Number.parseFloat(panel.style.height)});
    const drag=(el:Element,id:number,dx:number,dy:number)=>{
      const start={clientX:300,clientY:220,pointerId:id,pointerType:'mouse',button:0};
      const end={...start,clientX:start.clientX+dx,clientY:start.clientY+dy};
      fireEvent.pointerDown(el,start);fireEvent.pointerMove(el,end);fireEvent.pointerUp(el,end);
    };
    const start=rect();
    const header=panel.querySelector('[data-floating-panel-drag]')!;
    expect(header).toBeTruthy();
    drag(header,41,90,45);
    const moved=rect();
    expect(moved.x).toBeGreaterThan(start.x);expect(moved.y).toBeGreaterThan(start.y);
    expect(moved.width).toBe(start.width);expect(moved.height).toBe(start.height);
    const handle=panel.querySelector('[data-floating-panel-resize="se"]')!;
    expect(panel.querySelectorAll('[data-floating-panel-resize]')).toHaveLength(8);
    drag(handle,42,-140,-100);
    expect(rect().width).toBeLessThan(moved.width);expect(rect().height).toBeLessThan(moved.height);
    expect(panel).toHaveAttribute('data-folder-path',external.sourcePath+'/Nested');
    expect(view.getByTestId('real-browser-contract')).toBe(browser);
    expect(k.state.getState()).toBe(oldCanvas);
    // Esc during a title move is a canceled geometry gesture, not a close.
    const beforeCancel=rect();
    fireEvent.pointerDown(header,{clientX:300,clientY:220,pointerId:43,pointerType:'mouse',button:0});
    fireEvent.pointerMove(header,{clientX:250,clientY:260,pointerId:43,pointerType:'mouse',button:0});
    fireEvent.keyDown(document.activeElement??panel,{key:'Escape'});
    expect(rect()).toEqual(beforeCancel);expect(panel).toBeInTheDocument();
    fireEvent.pointerUp(header,{clientX:250,clientY:260,pointerId:43,pointerType:'mouse',button:0});
    view.unmount();
    const reopened=render(<div className="fl-rf-stage"><FolderBrowserOverlay ctx={k.ctx} request={request} onClose={()=>{}}/></div>);
    const again=reopened.getByTestId('focused-folder-overlay');
    expect({x:parseFloat(again.style.left),y:parseFloat(again.style.top),
      width:parseFloat(again.style.width),height:parseFloat(again.style.height)}).toEqual(beforeCancel);
    expect(again).toHaveAttribute('data-folder-path',external.sourcePath);
    reopened.unmount();
  } finally {geometry.mockRestore();localStorage.removeItem(key);}
});
