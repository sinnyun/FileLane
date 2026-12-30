import { useSyncExternalStore } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { act, cleanup, fireEvent, render, renderHook, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import { FolderNode } from '@plugins/workspace-reactflow/components/nodes/FolderNode';
import { WorkspaceActionsContext } from '@plugins/workspace-reactflow/types/workspaceActions';
import { useWorkspaceActions } from '@plugins/workspace-reactflow/components/useWorkspaceActions';
import { useCanvasFolderWatches } from '@plugins/workspace-reactflow/components/useCanvasFolderWatches';
import { createLazyThumbStore } from '@plugins/workspace-reactflow/components/workspaceHelpers';

it('updates a real external managed FolderNode from its own native event without active-root filter',async()=>{
  const kernel = new FrontendKernel();
  kernel.registerPlugin(BUILTIN_FRONTEND_PLUGINS.find(p=>p.manifest.id==='feature-folder-workbench')!);
  await kernel.boot({loadConfig:false});
  const path = 'D:\\fixtures\\外联父\\外联目录';
  const folder:CanvasItem={id:'external',kind:'folder',title:'外联目录',sourcePath:path,archiveSource:null,mimeType:null,
    position:{x:0,y:0},size:{width:580,height:300},rotation:0,zIndex:1,parentGroupId:null,
    displayUrl:null,loadedLod:'lod0',metadata:{isRef:true,lazyDirectory:true,sizePolicy:'manual',viewMode:'grid',collapsed:true}};
  const doc=kernel.state.toWorkspaceDocument();
  kernel.state.loadWorkspaceDocument({...doc,rootPath:'D:/project',items:[folder],
    extensions:{...doc.extensions,'feature-folder-workbench':{version:1,width:580,height:300,
      root:{kind:'folder',id:'external',path,view:{viewMode:'grid',thumbnailSize:104}},returns:{},closed:{}}}});
  const entry=(name:string):IndexedEntrySummary=>({id:name,name,kind:'file',path:path.replace(/\\/g,'/')+'/'+name,size:1,mtimeMs:1,mimeType:null});
  const first=entry('initial.txt'), added=entry('new.txt');
  const read=vi.fn(async()=>({parentPath:path,entries:[first],totalCount:1,directFolderCount:0,directFileCount:1,totalRecursiveCount:1}));
  const watch=vi.fn(async()=>({watching:true,rootPath:path}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,read);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WATCH_DIRECTORY,watch);
  const canvas=document.createElement('div');
  const args={ctx:kernel.ctx,containerRef:{current:canvas},childDragCleanupRef:{current:null},lazyThumbStore:createLazyThumbStore(),
    dropTargetFolderId:null,focusedContainerId:null,handleExpandArchive:vi.fn(),fitView:vi.fn(),
    screenToFlowPosition:(point:{x:number;y:number})=>point,setSelectedEdgeId:vi.fn(),setQuickPeek:vi.fn(),setSideExpandFolderId:vi.fn(),
    setLightboxItem:vi.fn(),setFocusedContainerId:vi.fn(),setChildDragGhost:vi.fn()};
  const subscribe=(notify:()=>void)=>kernel.state.subscribe(notify);
  const hidden = new Set<string>();
  function View(){
    const {actions}=useWorkspaceActions(args);
    const items=useSyncExternalStore(subscribe,()=>kernel.state.getState().items);
    useCanvasFolderWatches(kernel.ctx, items, hidden, actions.folderWorkbench, kernel.state.getState().extensions);
    const item=items.get('external');
    return item?<WorkspaceActionsContext.Provider value={actions}><FolderNode item={item}/></WorkspaceActionsContext.Provider>:null;
  }
  try {
    const ui=render(<ReactFlowProvider><View/></ReactFlowProvider>);
    const main=within(ui.container.querySelector('.fl-rf-folder-body')!);
    expect(await main.findByText('initial.txt')).toBeVisible();
    expect(watch).toHaveBeenCalledWith({rootPath:path,recursive:false});
    const initial=main.getByText('initial.txt').closest<HTMLElement>('[data-grid-key]')!;
    expect(initial).toBeTruthy();
    fireEvent.click(initial);
    expect(initial).toHaveAttribute('aria-selected','true');
    await act(async()=>kernel.ctx.emit('fs:items-changed',{rootPath:path,rescanRequired:false,changes:[{path:added.path,entry:added,kind:'modified'}]}));
    expect(await main.findByText('new.txt')).toBeVisible();
    expect(initial).toHaveAttribute('aria-selected','true');
    expect(read).toHaveBeenCalledTimes(1);
  }finally{cleanup();kernel.dispose();}
});

it('keeps only the visible physical canvas folder leases, deduplicated across nodes and released on pan',async()=>{
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const create=(id:string,path:string,x:number,metadata:CanvasItem['metadata']={}):CanvasItem=>({
    id,kind:'folder',title:id,sourcePath:path,archiveSource:null,mimeType:null,position:{x,y:0},size:{width:200,height:150},
    rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{lazyDirectory:true,...metadata}});
  const items = new Map([
    create('a','D:/linked/one',0),create('b','d:\\LINKED\\one\\',270),create('far','D:/linked/far',5000),
    create('hidden','D:/hidden',300),create('missing','D:/missing',400,{diskMissing:true}),
    create('capsule','D:/capsule',600,{folderCapsule:true}),
  ].map(item=>[item.id,item]));
  const watch=vi.fn(async({rootPath}:{rootPath:string})=>({watching:true,rootPath}));
  const unwatch=vi.fn(async()=>({watching:false}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WATCH_DIRECTORY,watch);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_UNWATCH_DIRECTORY,unwatch);
  try {
    const hidden = new Set(['hidden']);
    const hook=renderHook(()=>useCanvasFolderWatches(kernel.ctx,items,hidden));
    await act(async()=>{});
    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledWith({rootPath:'d:\\LINKED\\one\\',recursive:false});
    const original=kernel.state.getState().viewport;
    await act(async()=>kernel.state.setViewport({...original,bounds:{...original.bounds,minX:100,maxX:1200}}));
    expect(watch).toHaveBeenCalledTimes(1);expect(unwatch).not.toHaveBeenCalled();
    await act(async()=>kernel.state.setViewport({...original,bounds:{minX:5000,minY:0,maxX:6200,maxY:720}}));
    expect(watch).toHaveBeenCalledTimes(2);
    expect(watch).toHaveBeenLastCalledWith({rootPath:'D:/linked/far',recursive:false});
    expect(unwatch).toHaveBeenCalledTimes(1);
    expect(unwatch).toHaveBeenCalledWith({rootPath:'d:\\LINKED\\one\\',recursive:false});
    hook.unmount();await act(async()=>{});
    expect(unwatch).toHaveBeenLastCalledWith({rootPath:'D:/linked/far',recursive:false});
  }finally{cleanup();kernel.dispose();}
});
