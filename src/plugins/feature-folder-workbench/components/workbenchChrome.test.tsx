import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { keyboardResizeDelta, bindWorkbenchZoom } from './workbenchChrome';
import { WorkbenchLayer } from './WorkbenchLayer';
import { createWorkbenchController } from '../logic/controller';
import { layoutFrames } from '../logic/layout';
import { resizeProportional } from '../logic/proportionalResize';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasItem } from '@shared/domain';

afterEach(cleanup);

it('compensates only chrome, ignores invalid zoom, and releases viewport state on unmount',()=>{
  let zoom=.38, onChange=()=>{};
  const off=vi.fn(),host=document.createElement('div');
  const unbind=bindWorkbenchZoom(host,()=>zoom,fn=>{onChange=fn; return off;});
  expect(host.dataset.workbenchDetail).toBe('overview');
  expect(host.style.getPropertyValue('--fl-wb-ui')).toBe('2.60');
  zoom=.72;onChange();expect(host.dataset.workbenchDetail).toBe('compact');
  expect(host.style.getPropertyValue('--fl-wb-ui')).toBe('1.39');
  zoom=0;onChange();expect(host.dataset.workbenchDetail).toBe('compact');
  zoom=1.8;onChange();expect(host.dataset.workbenchDetail).toBe('regular');
  expect(host.style.getPropertyValue('--fl-wb-ui')).toBe('1.00');
  unbind();expect(off).toHaveBeenCalledOnce();expect(host.dataset.workbenchDetail).toBeUndefined();
  expect(host.style.getPropertyValue('--fl-wb-ui')).toBe('');
});

it('limits keyboard handles to their genuine movement axis and exposes coarse steps',()=>{
  expect(keyboardResizeDelta('right','ArrowDown',false)).toBeNull();
  expect(keyboardResizeDelta('bottom','ArrowLeft',true)).toBeNull();
  expect(keyboardResizeDelta('corner','ArrowLeft',true)).toEqual({x:-64,y:0});
  expect(keyboardResizeDelta('bottom','ArrowUp',false)).toEqual({x:0,y:-16});
  expect(keyboardResizeDelta('corner','Escape',true)).toBeNull();
});

it('keyboard adjustment calls the real controller without refitting camera or touching project files',async()=>{
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const ctrl=createWorkbenchController(kernel.ctx);
  try{
    ctrl.create();const before=ctrl.getDocument()!;
    const fitRegion=vi.fn(),toWorld=(p:{x:number;y:number})=>p;
    const canvas={fitRegion,toWorld,bounds:()=>null};
    const view=render(<div className="react-flow__viewport"><WorkbenchLayer ctx={kernel.ctx} canvas={canvas} controller={ctrl}/></div>);
    const handle=view.getByTestId('workbench-resize-right');
    fireEvent.keyDown(handle,{key:'ArrowDown'});
    expect(ctrl.getDocument()).toBe(before);
    fireEvent.keyDown(handle,{key:'ArrowRight',shiftKey:true});
    expect(ctrl.getDocument()?.width).toBe(before.width+64);
    expect(ctrl.getDocument()?.height).toBe(before.height);
    expect(kernel.state.getState().items.size).toBe(0);
    expect(fitRegion).not.toHaveBeenCalled();
    view.unmount();
  }finally{ctrl.dispose();kernel.dispose();}
});

it('only top-level gutters hide their grip; pointer and keyboard still resize without changing gap',async()=>{
  const folder=(id:string,path:string):CanvasItem=>({id,kind:'folder',title:id,sourcePath:path,archiveSource:null,
    mimeType:null,position:{x:100,y:100},size:{width:300,height:200},rotation:0,zIndex:1,parentGroupId:null,
    displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual'}});
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const ctrl=createWorkbenchController(kernel.ctx);
  try{
    const a=folder('a','C:/test/A'),b=folder('b','C:/test/B');
    kernel.state.commitGraph({upserts:[a,b]});ctrl.service.add(a);ctrl.service.add(b);
    ctrl.service.openChild(a.id,folder('child','C:/test/A/child'));
    const before=ctrl.getDocument()!;
    const frames=layoutFrames(before);
    const gutter=frames.dividers.find(d=>d.gap>0)!;
    const inner=frames.dividers.find(d=>d.gap===0)!;
    expect(gutter.gap).toBe(16);expect(inner).toBeTruthy();
    const fitRegion=vi.fn(),toWorld=(p:{x:number;y:number})=>p;
    const view=render(<div className="react-flow__viewport"><WorkbenchLayer ctx={kernel.ctx}
      canvas={{fitRegion,toWorld,bounds:()=>null}} controller={ctrl}/></div>);
    const handle=view.getByTestId('workbench-divider-'+gutter.id);
    const nested=view.getByTestId('workbench-divider-'+inner.id);
    expect(handle.classList.contains('fl-wb-divider--gutter')).toBe(true);
    expect(handle.getAttribute('data-workbench-gutter')).toBe('true');
    expect(handle.style.getPropertyValue('--fl-wb-gutter-size')).toBe('16px');
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe(gutter.axis==='x'?'vertical':'horizontal');
    expect(nested.classList.contains('fl-wb-divider--gutter')).toBe(false);
    expect(view.getByTestId('workbench-resize-right').classList.contains('fl-wb-divider--gutter')).toBe(false);
    const start={clientX:gutter.rect.x,clientY:gutter.rect.y};
    const end={clientX:start.clientX+(gutter.axis==='x'?16:0),clientY:start.clientY+(gutter.axis==='y'?16:0)};
    fireEvent.pointerDown(handle,{...start,button:0,pointerId:14});
    fireEvent.pointerMove(window,{...end,pointerId:14});
    expect(ctrl.getPreview()).not.toBeNull();
    fireEvent.pointerUp(window,{...end,pointerId:14});
    const moved=layoutFrames(ctrl.getDocument()!).dividers.find(d=>d.id===gutter.id)!;
    expect(moved.position).toBe(gutter.position+16);expect(moved.gap).toBe(16);
    fireEvent.keyDown(handle,{key:gutter.axis==='x'?'ArrowLeft':'ArrowUp'});
    const returned=layoutFrames(ctrl.getDocument()!).dividers.find(d=>d.id===gutter.id)!;
    expect(returned.position).toBe(gutter.position);expect(returned.gap).toBe(16);
    expect(ctrl.getDocument()?.width).toBe(before.width);
    expect(ctrl.getDocument()?.height).toBe(before.height);
    expect(fitRegion).not.toHaveBeenCalled();
    view.unmount();
  }finally{ctrl.dispose();kernel.dispose();}
});
it('the real corner pointer handler previews from its initial document, commits once, and survives undo and reopen',async()=>{
  const folder=(id:string,path:string):CanvasItem=>({id,kind:'folder',title:id,sourcePath:path,archiveSource:null,
    mimeType:null,position:{x:100,y:100},size:{width:300,height:200},rotation:0,zIndex:1,parentGroupId:null,
    displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual',folderGridTileSize:104}});
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const ctrl=createWorkbenchController(kernel.ctx),state=kernel.state;
  try{
    const a=folder('A','C:/test/A'),b=folder('B','D:/test/B');
    const free:CanvasItem={...folder('free','D:/free'),kind:'note',sourcePath:null,position:{x:2600,y:1800}};
    state.loadWorkspaceDocument({...state.toWorkspaceDocument(),rootPath:'C:/test',items:[a,b,free],
      relations:[{id:'r',sourceId:'A',targetId:'free',kind:'reference',label:'original'}]});
    ctrl.service.add(a);ctrl.service.add(b);ctrl.service.openChild(a.id,folder('child','C:/test/A/child'));
    const before=ctrl.getDocument()!,camera=state.getState().viewport,relations=state.getState().relations;
    const initial=state.getState(),past=state.getHistoryState().pastCount;
    const fitRegion=vi.fn(),toWorld=(p:{x:number;y:number})=>p;
    const view=render(<div className="react-flow__viewport"><WorkbenchLayer ctx={kernel.ctx}
      canvas={{fitRegion,toWorld,bounds:()=>null}} controller={ctrl}/></div>);
    const corner=view.getByTestId('workbench-resize-corner');
    const start={clientX:before.width,clientY:before.height};
    const end={clientX:before.width+120,clientY:before.height+80};
    fireEvent.pointerDown(corner,{...start,button:0,pointerId:20});
    fireEvent.pointerMove(window,{clientX:start.clientX+40,clientY:start.clientY+13,pointerId:20});
    expect(ctrl.getPreview()).not.toBeNull();
    fireEvent.pointerMove(window,{...end,pointerId:20});
    const expected=resizeProportional(before,end.clientX,end.clientY);
    expect(ctrl.getPreview()?.layout).toEqual(expected);
    expect(state.getState()).toBe(initial);
    expect(state.getHistoryState().pastCount).toBe(past);
    fireEvent.pointerUp(window,{...end,pointerId:20});
    expect(state.getHistoryState().pastCount).toBe(past+1);
    expect(ctrl.getDocument()).toEqual(expected);
    for(const frame of layoutFrames(expected).panes){
      expect(state.getState().items.get(frame.pane.id)).toMatchObject({position:{x:frame.rect.x,y:frame.rect.y},
        size:{width:frame.rect.width,height:frame.rect.height}});
    }
    expect(state.getState().viewport).toBe(camera);
    expect(state.getState().relations).toEqual(relations);
    expect(state.getState().items.get(free.id)).toEqual(free);
    expect(state.getState().items.get(a.id)?.metadata.folderGridTileSize).toBe(104);
    expect(fitRegion).not.toHaveBeenCalled();
    const saved=state.toWorkspaceDocument();
    expect(state.undo()).toBe(true);
    expect(ctrl.getDocument()).toEqual(before);
    expect(state.redo()).toBe(true);
    expect(ctrl.getDocument()).toEqual(expected);
    await kernel.bridge.invoke(IPC_COMMANDS.HOST_SAVE_WORKSPACE,{path:'resize-test',document:saved});
    const reopened=await kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_WORKSPACE,{path:'resize-test'});
    state.clearWorkspace();state.loadWorkspaceDocument(reopened);
    expect(ctrl.getDocument()).toEqual(expected);
    expect(state.getState().items.get(free.id)).toEqual(free);
    view.unmount();
  }finally{ctrl.dispose();kernel.dispose();}
});
