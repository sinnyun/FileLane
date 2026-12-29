import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import { createWorkbenchController } from '../logic/controller';
import { WorkbenchToolbar } from './WorkbenchLayer';

afterEach(cleanup);
const folder=(id:string,path:string):CanvasItem=>({id,kind:'folder',title:id,sourcePath:path,archiveSource:null,
  mimeType:null,position:{x:100,y:100},size:{width:300,height:200},rotation:0,zIndex:1,parentGroupId:null,
  displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual'}});
it('only the explicit locator fits the reserved region, including an empty workbench; live color families distinguish actual panes',async()=>{
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const ctrl=createWorkbenchController(kernel.ctx);
  const fitRegion=vi.fn();
  const disconnect=ctrl.attachCanvas({bounds:()=>null,toWorld:p=>p,fitRegion});
  try {
    const view=render(<WorkbenchToolbar controller={ctrl}/>);
    fireEvent.click(view.getByRole('button',{name:'主容器'}));
    expect(fitRegion).not.toHaveBeenCalled();
    const emptyState=kernel.state.getState();
    fireEvent.click(view.getByRole('button',{name:'定位主工作台'}));
    expect(fitRegion).toHaveBeenCalledWith({x:0,y:-40,width:960,height:680});
    expect(kernel.state.getState()).toBe(emptyState);
    const a=folder('a','C:/p/A'),b=folder('b','C:/p/B');
    act(()=>{kernel.state.commitGraph({upserts:[a,b]});ctrl.service.add(a);ctrl.service.add(b);});
    const ca=ctrl.service.getPane('a')?.appearance, cb=ctrl.service.getPane('b')?.appearance;
    expect(ca?.family).not.toBe(cb?.family);
    act(()=>{ctrl.service.openChild('a',folder('index-h','C:/p/A/History'));});
    const nested=[...ctrl.service.managedIds()].find(id=>id!=='a'&&id!=='b')!;
    expect(ctrl.service.getPane(nested)?.appearance).toMatchObject({rootId:'a',family:ca?.family,depth:1});
    expect(ctrl.service.getPane(nested)?.appearance?.header).not.toBe(ca?.header);
  }finally{disconnect();ctrl.dispose();kernel.dispose();}
});
