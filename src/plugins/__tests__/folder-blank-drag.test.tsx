import { ReactFlowProvider } from '@xyflow/react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { folderFocusPane } from '@plugins/feature-folder-focus';
import type { CanvasItem } from '@shared/domain';
import { createWorkbenchController } from '../feature-folder-workbench/logic/controller';
import { layoutFrames } from '../feature-folder-workbench/logic/layout';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import { EMPTY_WORKSPACE_ACTIONS, WorkspaceActionsContext } from '../workspace-reactflow/types/workspaceActions';
import { folderFitTarget, bindFolderBlankDragGuard, isBlankFolderDragHit } from '../workspace-reactflow/components/folderBlankDrag';
import { toFlowNodes } from '../workspace-reactflow/logic/converters';

afterEach(cleanup);
const item=(id:string,kind:CanvasItem['kind']='file'):CanvasItem=>({
  id,kind,title:id,sourcePath:'C:/blank-fixture/'+id,archiveSource:null,mimeType:null,
  position:{x:0,y:0},size:{width:480,height:320},rotation:0,zIndex:1,parentGroupId:null,
  displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual'},
});
const marked=(file:CanvasItem)=>({id:file.id,name:file.title,path:file.sourcePath,kind:file.kind,size:1,mtimeMs:4,mimeType:null});
const focusFile=item('focus'),mainFile=item('main');
const folder={...item('folder','folder'),metadata:{sizePolicy:'manual',workingOpen:true,workingFiles:JSON.stringify([marked(focusFile)])}};
const point=(x:number,y:number)=>({clientX:x,clientY:y});

it('admits actual empty content but not a file/control or zoomed native scrollbar',()=>{
  const stage=document.createElement('div'),root=document.createElement('div'),area=document.createElement('div');
  root.className='fl-rf-folder-split';area.className='fl-rf-folder-content';
  const scroller=document.createElement('div'),empty=document.createElement('div'),control=document.createElement('button'),tile=document.createElement('div');
  tile.className='fl-rf-folder-tile nodrag';scroller.append(empty,control,tile);
  area.append(scroller);root.append(area);stage.append(root);document.body.append(stage);
  const gutter={offsetWidth:200,offsetHeight:200,clientWidth:188,clientHeight:188,clientLeft:0,clientTop:0,scrollWidth:500,scrollHeight:500};
  for(const [key,value] of Object.entries(gutter))Object.defineProperty(scroller,key,{value});
  scroller.style.overflowX='auto';scroller.style.overflowY='auto';scroller.getBoundingClientRect=()=>new DOMRect(100,100,100,100);
  expect(isBlankFolderDragHit(root,empty,point(150,150))).toBe(true);
  expect(isBlankFolderDragHit(root,tile,point(150,150))).toBe(false);
  expect(isBlankFolderDragHit(root,control,point(150,150))).toBe(false);
  expect(isBlankFolderDragHit(root,scroller,point(198,150))).toBe(false);
  expect(isBlankFolderDragHit(root,scroller,point(150,198))).toBe(false);
  const nativeDrag=vi.fn();stage.addEventListener('mousedown',nativeDrag);
  const stop=bindFolderBlankDragGuard(root);
  fireEvent.mouseDown(empty,{...point(150,150),button:0});expect(nativeDrag).toHaveBeenCalledTimes(1);
  fireEvent.mouseDown(scroller,{...point(198,150),button:0});
  fireEvent.mouseDown(scroller,{...point(150,198),button:0});
  fireEvent.mouseDown(control,{...point(150,150),button:0});expect(nativeDrag).toHaveBeenCalledTimes(1);
  stop();stage.remove();
});

it('unblocks only selected ordinary node content and keeps main and focus file cards protected',()=>{
  const actions={...EMPTY_WORKSPACE_ACTIONS,folderPane:folderFocusPane,startChildDrag:vi.fn()};
  const view=(selected:boolean,locked=false)=><ReactFlowProvider><WorkspaceActionsContext.Provider value={actions}>
    <FolderNode selected={selected} item={{...folder,metadata:{...folder.metadata,locked}}} childPreviews={[focusFile,mainFile]}/>
  </WorkspaceActionsContext.Provider></ReactFlowProvider>;
  const ui=render(view(false));
  const areas=()=>[...ui.container.querySelectorAll<HTMLElement>('.fl-rf-folder-content')];
  expect(areas()).toHaveLength(2);expect(areas().every(el=>el.classList.contains('nodrag'))).toBe(true);
  ui.rerender(view(true));expect(areas().every(el=>!el.classList.contains('nodrag')&&el.classList.contains('nopan'))).toBe(true);
  expect(ui.container.querySelector('[data-folder-blank-drag="native"]')).not.toBeNull();
  expect([...ui.container.querySelectorAll('.fl-rf-folder-tile')].every(el=>el.classList.contains('nodrag'))).toBe(true);
  expect(areas().every(el=>!el.classList.contains('nowheel'))).toBe(true);
  fireEvent.pointerDown(ui.container.querySelector('.fl-rf-folder-tile')!,{button:0,pointerId:2});
  expect(actions.startChildDrag).toHaveBeenCalledTimes(1);
  ui.rerender(view(true,true));expect(areas().every(el=>el.classList.contains('nodrag'))).toBe(true);
});

it('managed blank gesture reuses actual layout swap and never enables native free dragging',async()=>{
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const controller=createWorkbenchController(kernel.ctx);
  try{
    const b={...item('other','folder'),position:{x:600,y:0}};
    kernel.state.commitGraph({upserts:[folder,b]});
    controller.service.add(folder);controller.service.add(b);
    const a=kernel.state.getState().items.get(folder.id)!;
    const actions={...EMPTY_WORKSPACE_ACTIONS,folderPane:folderFocusPane,folderWorkbench:controller.service,
      startChildDrag:vi.fn(),startWorkbenchDrag:vi.fn((entry:CanvasItem,e:React.PointerEvent<HTMLElement>)=>
        controller.service.startHeaderDrag(entry,e,p=>p))};
    const ui=render(<ReactFlowProvider><WorkspaceActionsContext.Provider value={actions}>
      <FolderNode selected item={a} childPreviews={[focusFile,mainFile]}/>
    </WorkspaceActionsContext.Provider></ReactFlowProvider>);
    expect(ui.container.querySelector('[data-folder-blank-drag="layout"]')).not.toBeNull();
    expect([...ui.container.querySelectorAll('.fl-rf-folder-content')].every(el=>el.classList.contains('nodrag'))).toBe(true);
    expect(toFlowNodes(kernel.state.getState().items,new Set([a.id]),()=>{}, {workbenchIds:controller.service.managedIds()})
      .filter(n=>n.id===a.id)[0]?.draggable).toBe(false);
    const tile=ui.container.querySelector<HTMLElement>('.fl-rf-folder-body .fl-rf-folder-tile')!;
    fireEvent.pointerDown(tile,{button:0,pointerId:12});expect(actions.startChildDrag).toHaveBeenCalledTimes(1);
    expect(actions.startWorkbenchDrag).not.toHaveBeenCalled();
    fireEvent.click(tile);expect(ui.container.querySelector('[data-grid-selected=true]')).not.toBeNull();
    const area=ui.container.querySelector('.fl-rf-folder-body .fl-rf-folder-content')!;
    fireEvent.click(area);expect(ui.container.querySelector('[data-grid-selected=true]')).toBeNull();
    const before=controller.getDocument()!,frames=layoutFrames(before).panes;
    const first=frames.find(f=>f.pane.id===a.id)!.rect,last=frames.find(f=>f.pane.id===b.id)!.rect;
    const start=point(first.x+first.width/2,first.y+first.height/2),end=point(last.x+last.width/2,last.y+last.height/2);
    fireEvent.pointerDown(area,{...start,button:0,pointerId:13});
    expect(actions.startWorkbenchDrag).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(window,{...end,pointerId:13});
    expect(controller.getPreview()).not.toBeNull();
    fireEvent.pointerUp(window,{...end,pointerId:13});
    expect(controller.getDocument()).not.toBe(before);
    expect(layoutFrames(controller.getDocument()!).panes.find(f=>f.pane.id===a.id)?.rect).toEqual(last);
    expect(kernel.state.getState().items.size).toBe(2);
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
    ui.unmount();
  } finally{controller.dispose();kernel.dispose();}
});
it('fits the folder from its title or background and leaves cards and controls alone', () => {
  const { container } = render(
    <ReactFlowProvider>
      <FolderNode item={folder} childPreviews={[mainFile]} />
    </ReactFlowProvider>,
  );
  const hit = (selector: string) => {
    const target = container.querySelector(selector);
    expect(target).toBeTruthy();
    return folderFitTarget(target);
  };
  expect(hit('.fl-rf-folder-title')).toBe(folder.id);
  expect(hit('.fl-rf-folder-content')).toBe(folder.id);
  expect(hit('.fl-rf-folder-tile-name')).toBeUndefined();
  expect(hit('.fl-rf-folder-header button')).toBeUndefined();
  expect(folderFitTarget(container)).toBeUndefined();
});
