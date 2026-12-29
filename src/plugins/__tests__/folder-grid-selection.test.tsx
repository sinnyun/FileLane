import { cleanup,act,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach,expect,it,vi } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { FrontendKernel } from '@core/kernel';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import plugin from '../feature-folder-workbench';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import { EMPTY_WORKSPACE_ACTIONS,WorkspaceActionsContext,type WorkspaceActions } from '../workspace-reactflow/types/workspaceActions';
const kernels=new Set<FrontendKernel>();afterEach(()=>{cleanup();for(const k of kernels)k.dispose();kernels.clear();});
const folder:CanvasItem={id:'A',kind:'folder',title:'A',sourcePath:'C:/demo/A',archiveSource:null,mimeType:null,
 position:{x:0,y:0},size:{width:500,height:340},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{}};
const files=Array.from({length:6},(_,i)=>({...folder,id:'f'+i,kind:'file' as const,title:'f'+i+'.txt',sourcePath:folder.sourcePath+'/f'+i+'.txt',parentGroupId:'A'}));
async function fixture(){
 const k=new FrontendKernel();kernels.add(k);k.registerPlugin(plugin);await k.boot({loadConfig:false});
 k.state.commitGraph({upserts:[folder]});const wb=k.ctx.get('folderWorkbench') as FolderWorkbenchService;wb.add(folder);
 const menu=vi.fn();
 const drag=vi.fn<WorkspaceActions['startChildDrag']>(),op=vi.fn(),meta=vi.fn(),ins=vi.fn(),quickLook=vi.fn();
 const actions:WorkspaceActions={...EMPTY_WORKSPACE_ACTIONS,openFolderMenu:menu,folderWorkbench:wb,startChildDrag:drag,updateItemMetadata:meta,inspectFileInLineage:ins,
 getGridProject:()=>k.state.getDocumentEpoch(),accessOriginalFile:op,quickLookOriginalFile:quickLook};
 const run=(viewMode:string='grid',source: CanvasItem[]=files)=> <ReactFlowProvider><WorkspaceActionsContext.Provider value={actions}>
   <div data-testid="grid-root"><FolderNode item={{...folder,metadata:{viewMode}}} childCount={source.length} childPreviews={source}/></div>
 </WorkspaceActionsContext.Provider></ReactFlowProvider>;
 const ui=render(run());const tile=(i:number)=>ui.container.querySelector<HTMLElement>('[data-wb-file-path="C:/demo/A/f'+i+'.txt"]')!;
 return {k,ui,run,drag,meta,op,ins,tile,menu,quickLook};
}
it('按同一组实际网格卡多选、键盘范围选择、批拖顺序与只改显示元数据',async()=>{
 const {tile,drag,meta,ui}=await fixture();
 fireEvent.click(tile(1));fireEvent.click(tile(3),{ctrlKey:true});
 expect(ui.container.querySelectorAll('[data-grid-selected="true"]')).toHaveLength(2);
 fireEvent.click(tile(5),{shiftKey:true});
 expect(ui.container.querySelectorAll('[data-grid-selected="true"]')).toHaveLength(3);
 fireEvent.pointerDown(tile(4),{button:0});const batch=drag.mock.lastCall?.[4];
 expect(batch?.items.map(f=>f.id)).toEqual(['f3','f4','f5']);
 act(()=>batch?.reorder('c:/demo/a/f1.txt'));
 expect(JSON.parse(meta.mock.calls.at(-1)![1].gridItemOrder)).toEqual([0,3,4,5,1,2].map(i=>'c:/demo/a/f'+i+'.txt'));
 fireEvent.keyDown(tile(2),{key:'Escape'});
 expect(ui.container.querySelectorAll('[data-grid-selected="true"]')).toHaveLength(0);
 const globalKey=vi.fn();window.addEventListener('keydown',globalKey);
 try{
   fireEvent.keyDown(tile(2),{key:'a',ctrlKey:true});expect(ui.container.querySelectorAll('[data-grid-selected="true"]')).toHaveLength(6);
   for(const key of ['Delete','Backspace','F2','c','d','v'])fireEvent.keyDown(tile(2),{key,ctrlKey:key.length===1});
   expect(globalKey).not.toHaveBeenCalled();
 }finally{window.removeEventListener('keydown',globalKey);}
 fireEvent.click(tile(2));fireEvent.keyDown(tile(2),{key:'ArrowRight',shiftKey:true});
 expect(ui.container.querySelectorAll('[data-grid-selected="true"]')).toHaveLength(2);
});
it('列表、封面和不同排版都有真实路径端点；关系模式不选择、不启动普通拖放',async()=>{
 const {ui,run,tile,drag,ins}=await fixture();
 for(const mode of ['list','stack','equal','masonry','free','grid']){ui.rerender(run(mode));
 expect(tile(0)?.dataset.wbFilePane).toBe('A');}
 screen.getByTestId('grid-root').dataset.wbRelationsActive='true';
 fireEvent.pointerDown(tile(0),{button:0});fireEvent.click(tile(0));expect(drag).not.toHaveBeenCalled();
 expect(ins).not.toHaveBeenCalled();expect(ui.container.querySelector('[data-grid-selected="true"]')).toBeNull();
});
it('同目录同 ID 跨工作区也清空选区，原拖拽无效，打开原文件/显示位置走原命令',async()=>{
 const {ui,run,tile,k,drag,op}=await fixture();fireEvent.click(tile(1));
 fireEvent.click(screen.getByRole('button',{name:'打开原文件'}));expect(op.mock.lastCall?.[2]).toBe('open');
 fireEvent.click(screen.getByRole('button',{name:'在资源管理器中显示'}));expect(op.mock.lastCall?.[2]).toBe('reveal');
 fireEvent.pointerDown(tile(1),{button:0});const batch=drag.mock.lastCall?.[4];expect(batch?.isCurrent()).toBe(true);
 act(()=>k.state.loadWorkspaceDocument(k.state.toWorkspaceDocument()));ui.rerender(run());
 expect(batch?.isCurrent()).toBe(false);
 await waitFor(()=>expect(ui.container.querySelector('[data-grid-selected="true"]')).toBeNull());
});


it.each(['grid', 'list'])('shows browser folder glyphs and file extensions in %s mode', async mode => {
  const { ui, run } = await fixture();
  const directory = { ...folder, id: 'sub', title: 'sub', sourcePath: 'C:/demo/A/sub', parentGroupId: 'A' };
  ui.rerender(run(mode, [directory, files[0]!]));
  expect(ui.container.querySelector('.fl-rf-folder-fallback svg')?.getAttribute('viewBox')).toBe('0 0 66 52');
  expect(ui.container.querySelector('.fl-rf-folder-fallback span')?.textContent).toBe('TXT');
});

it('右键选中子项保留多选，切换目标只操作新子项，不冒泡到文件夹',async()=>{
 const {menu,ui,run,tile}=await fixture();
 const parent=vi.fn();
 window.addEventListener('contextmenu',parent);
 try{
 fireEvent.click(tile(1));fireEvent.click(tile(3),{ctrlKey:true});
 fireEvent.contextMenu(tile(3));
 expect(menu.mock.lastCall?.[2]).toEqual([files[1],files[3]]);
 for(const mode of ['grid','list','stack','masonry']){
   ui.rerender(run(mode));fireEvent.contextMenu(tile(0));
   expect(menu.mock.lastCall?.slice(0,3)).toEqual(['A',folder.sourcePath,[files[0]]]);
 }
 expect(parent).not.toHaveBeenCalled();
 }finally{window.removeEventListener('contextmenu',parent);}
});

it('plain Space previews the one real selected file through the system action, never twice or for multiple files',async()=>{
 const {ui,tile,quickLook}=await fixture();
 const global=vi.fn();window.addEventListener('keydown',global);
 try {
   fireEvent.click(tile(1));
   fireEvent.keyDown(tile(1),{key:' '});
   expect(quickLook).toHaveBeenCalledExactlyOnceWith(files[1]);
   expect(global).not.toHaveBeenCalled();
   // A marquee leaves focus on the content viewport, not necessarily a tile.
   const viewport=ui.container.querySelector<HTMLElement>('.fl-rf-folder-content')!;
   fireEvent.keyDown(viewport,{key:' '});
   expect(quickLook).toHaveBeenCalledTimes(2);
   fireEvent.keyDown(viewport,{key:' ',repeat:true});expect(quickLook).toHaveBeenCalledTimes(2);
   fireEvent.click(tile(2),{ctrlKey:true});
   fireEvent.keyDown(tile(1),{key:' '});expect(quickLook).toHaveBeenCalledTimes(2);
   fireEvent.keyDown(tile(1),{key:' ',ctrlKey:true});expect(quickLook).toHaveBeenCalledTimes(2);
 } finally {window.removeEventListener('keydown',global);}
});
