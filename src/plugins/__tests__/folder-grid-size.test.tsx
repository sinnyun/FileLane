import { useSyncExternalStore } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { folderFocusPane } from '@plugins/feature-folder-focus';
import type { CanvasItem } from '@shared/domain';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import { EMPTY_WORKSPACE_ACTIONS, WorkspaceActionsContext } from '../workspace-reactflow/types/workspaceActions';
import { folderGridMetrics, readFolderGridSize } from '../workspace-reactflow/logic/folderGridSize';

afterEach(cleanup);
const item=(id:string,kind:CanvasItem['kind']='file'):CanvasItem=>({
  id,kind,title:id,sourcePath:'C:/grid-fixture/'+id,archiveSource:null,mimeType:null,
  position:{x:0,y:0},size:{width:480,height:320},rotation:0,zIndex:1,parentGroupId:null,
  displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual'},
});
const marked=(file:CanvasItem)=>({id:file.id,name:file.title,path:file.sourcePath,kind:file.kind,size:1,mtimeMs:4,mimeType:null});

it('preserves the legacy 84px grid and clamps invalid or temporarily oversized values',()=>{
  expect(readFolderGridSize({})).toBe(84);
  expect(readFolderGridSize({folderGridTileSize:'100'})).toBe(84);
  expect(readFolderGridSize({folderGridTileSize:-5})).toBe(48);
  expect(readFolderGridSize({folderGridTileSize:190})).toBe(180);
  expect(readFolderGridSize({folderGridTileSize:113})).toBe(112);
  expect(folderGridMetrics(84,480)).toEqual({size:84,rowHeight:101,gap:12});
  expect(folderGridMetrics(180,160)).toEqual({size:124,rowHeight:141,gap:12});
});

it('uses independent host and focus grid sizes, previews without writing then commits once, preserving geometry and project scope',async()=>{
  const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const fa=item('focus-file'),main=item('main-file'),other=item('other-file');
  const a={...item('A','folder'),metadata:{sizePolicy:'manual',viewMode:'grid',workingOpen:true,workingFiles:JSON.stringify([marked(fa)])}};
  const b={...item('B','folder'),position:{x:600,y:0}};
  kernel.state.commitGraph({upserts:[a,b]});
  const update=vi.fn((id:string,patch:Record<string,string|number|boolean|null|undefined>)=>{
    const old=kernel.state.getState().items.get(id)!;
    const metadata={...old.metadata};
    for(const [key,value] of Object.entries(patch)){
      if(value===undefined||value===null)delete metadata[key];
      else metadata[key]=value;
    }
    kernel.state.commitGraph({patches:[{id,metadata}]});
  });
  const actions={...EMPTY_WORKSPACE_ACTIONS,folderPane:folderFocusPane,updateItemMetadata:update,getGridProject:()=>kernel.state.getDocumentEpoch()};
  const subscribe=(fn:()=>void)=>kernel.state.subscribe(fn);
  function Nodes(){
    const snap=useSyncExternalStore(subscribe,()=>kernel.state.getState());
    return <WorkspaceActionsContext.Provider value={actions}>
      <FolderNode item={snap.items.get(a.id)!} childPreviews={[fa,main]}/>
      <FolderNode item={snap.items.get(b.id)!} childPreviews={[other]}/>
    </WorkspaceActionsContext.Provider>;
  }
  const ui=render(<ReactFlowProvider><Nodes/></ReactFlowProvider>);
  try {
    const sliderA=()=>ui.getByRole('slider',{name:'A 缩略图大小'}) as HTMLInputElement;
    const sliderB=()=>ui.getByRole('slider',{name:'B 缩略图大小'}) as HTMLInputElement;
    const node=(id:string)=>ui.container.querySelector<HTMLElement>('[data-item-id="'+id+'"]')!;
    const gridWidth=(id:string)=>Array.from(node(id).querySelectorAll<HTMLElement>('.fl-rf-folder-grid--virtual > div > div')).map(e=>({columns:e.style.gridTemplateColumns,row:e.style.gridAutoRows}));
    const initialState=kernel.state.getState();
    expect(sliderA().value).toBe('84');
    expect(sliderB().value).toBe('84');
    expect(gridWidth('A')).toHaveLength(2);
    expect(gridWidth('A').every(g=>g.columns.includes('84px')&&g.row==='101px')).toBe(true);
    fireEvent.pointerDown(sliderA(),{button:0,pointerId:41});
    fireEvent.change(sliderA(),{target:{value:'124'}});
    expect(sliderA().value).toBe('124');
    expect(gridWidth('A').every(g=>g.columns.includes('124px')&&g.row==='141px')).toBe(true);
    expect(gridWidth('B').every(g=>g.columns.includes('84px')&&g.row==='101px')).toBe(true);
    expect(update).not.toHaveBeenCalled();
    fireEvent.change(sliderA(),{target:{value:'132'}});
    fireEvent.pointerUp(sliderA(),{button:0,pointerId:41});
    expect(update).toHaveBeenCalledExactlyOnceWith('A',{folderGridTileSize:132});
    expect(kernel.state.getState().items.get('A')?.metadata.folderGridTileSize).toBe(132);
    expect(kernel.state.getState().items.get('B')?.metadata.folderGridTileSize).toBeUndefined();

    fireEvent.pointerDown(sliderA(),{button:0,pointerId:42});
    fireEvent.change(sliderA(),{target:{value:'140'}});
    fireEvent.keyDown(sliderA(),{key:'Escape'});
    expect(sliderA().value).toBe('132');
    fireEvent.change(sliderA(),{target:{value:'144'}});
    fireEvent.pointerUp(sliderA(),{button:0,pointerId:42});
    expect(update).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(sliderB(),{key:'ArrowRight'});fireEvent.change(sliderB(),{target:{value:'88'}});
    expect(update).toHaveBeenLastCalledWith('B',{folderGridTileSize:88});
    expect(sliderA().value).toBe('132');
    const final=kernel.state.getState();
    expect(final.items.get(a.id)?.size).toEqual(initialState.items.get(a.id)?.size);
    expect(final.items.get(b.id)?.position).toEqual(initialState.items.get(b.id)?.position);
    expect(final.viewport).toEqual(initialState.viewport);
    expect(final.relations).toBe(initialState.relations);
    const saved=kernel.state.toWorkspaceDocument();
    fireEvent.pointerDown(sliderA(),{button:0,pointerId:43});
    fireEvent.change(sliderA(),{target:{value:'160'}});
    const stale=sliderA();
    act(()=>kernel.state.loadWorkspaceDocument(saved));
    fireEvent.pointerUp(stale,{button:0,pointerId:43});
    expect(update).toHaveBeenCalledTimes(2);
    expect(sliderA().value).toBe('132');
    expect(sliderB().value).toBe('88');
    act(()=>update('A',{viewMode:'list'}));
    expect(ui.queryByRole('slider',{name:'A 缩略图大小'})).toBeNull();
    expect(sliderB().value).toBe('88');
    act(()=>update('A',{viewMode:'grid'}));
    expect(sliderA().value).toBe('132');
  } finally {ui.unmount();kernel.dispose();}
});