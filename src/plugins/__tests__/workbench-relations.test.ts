import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { createElement, Fragment } from 'react';
import { WorkbenchRelationPanel, WorkbenchRelationToolbar } from '../feature-lineage-tracker/components/WorkbenchRelations';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import workbenchPlugin from '../feature-folder-workbench';
import { createWorkbenchRelationController } from '../feature-lineage-tracker/logic/workbenchRelationController';
import { collectWorkbenchRelations, pickVisiblePair, type WorkbenchFileAnchor } from '../feature-lineage-tracker/logic/workbenchRelationModel';
const kernels=new Set<FrontendKernel>();
const controllers=new Set<ReturnType<typeof createWorkbenchRelationController>>();
afterEach(()=>{cleanup();for(const ctrl of controllers)ctrl.dispose();controllers.clear();for(const k of kernels)k.dispose();kernels.clear();});
const folder=(id:string,path:string):CanvasItem=>({id,kind:'folder',title:id,sourcePath:path,archiveSource:null,mimeType:null,
  position:{x:0,y:0},size:{width:300,height:220},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual'}});
const a={paneId:'a',path:'C:/one/A/同名.txt'},b={paneId:'b',path:'D:/other/B/同名.txt'};
async function setup(){
  const k=new FrontendKernel();kernels.add(k);k.registerPlugin(workbenchPlugin);await k.boot({loadConfig:false});
  const folders=[folder('a','C:/one/A'),folder('b','D:/other/B')];
  const original:CanvasRelation={id:'old',sourceId:'a',targetId:'b',kind:'reference',label:'keep'};
  k.state.loadWorkspaceDocument({...k.state.toWorkspaceDocument(),name:'A',rootPath:'C:/one',items:folders,relations:[original]});
  const wb=k.ctx.get('folderWorkbench') as FolderWorkbenchService;
  wb.add(folders[0]!);wb.add(folders[1]!);
  const ctrl=createWorkbenchRelationController(k.ctx);controllers.add(ctrl);ctrl.toggle();
  return {k,ctrl,original};
}
it('creates, edits, reverses, locates and removes only the existing ObjectGraph relationship by path',async()=>{
  const {k,ctrl,original}=await setup();const before=k.state.getState().items;
  expect(ctrl.chooseFile(a)).toBe(true);expect(ctrl.chooseFile(b)).toBe(true);
  await ctrl.create();
  let graph=k.state.getState().objectGraph!;
  expect(Object.values(graph.paths).sort()).toEqual([a.path,b.path].sort());
  expect(graph.links).toHaveLength(1);expect(graph.paths[graph.links[0]!.from]).toBe(a.path);
  expect(k.state.getState().items).toBe(before);expect(k.state.getState().relations.get(original.id)).toEqual(original);
  const id=graph.links[0]!.id;
  ctrl.chooseSource(a);ctrl.chooseTarget(b);await ctrl.create();expect(k.state.getState().objectGraph).toBe(graph);
  ctrl.select('object-link:'+id);ctrl.setType('uses');ctrl.setLabel('材料出处');ctrl.swap();ctrl.save();
  graph=k.state.getState().objectGraph!;
  expect(graph.links[0]).toMatchObject({id,type:'uses',label:'材料出处'});
  expect(graph.paths[graph.links[0]!.from]).toBe(b.path);
  expect(k.state.toWorkspaceDocument().version).toBe(2);
  const fitRegion=vi.fn(),reveal=vi.fn((_event:Event)=>{});
  ctrl.attachCanvas({bounds:()=>null,toWorld:p=>p,fitRegion});
  window.addEventListener('filelane:workbench-reveal-file',reveal);
  try{ctrl.locate(b.path);expect(fitRegion).toHaveBeenCalled();
    expect((reveal.mock.calls[0]?.[0] as CustomEvent)?.detail).toEqual(b);expect(k.state.getState().objectGraph).toBe(graph);
  }finally{window.removeEventListener('filelane:workbench-reveal-file',reveal);}
  ctrl.remove();expect(k.state.getState().objectGraph?.links).toHaveLength(0);
  expect(k.state.getState().items).toBe(before);expect(k.state.getState().relations.get(original.id)).toEqual(original);
});
it('native file identity prevents the same actual file from being linked via two aliases and binds verified distinct sources',async()=>{
  const {k,ctrl}=await setup();
  vi.spyOn(k.bridge,'isTauri').mockReturnValue(true);
  const identity=vi.fn(async()=>['same','same']);
  k.bridge.setMockHandler(IPC_COMMANDS.HOST_FILE_IDENTITIES,identity);
  ctrl.chooseSource(a);ctrl.chooseTarget(b);await ctrl.create();
  expect(k.state.getState().objectGraph).toBeUndefined();
  identity.mockResolvedValueOnce(['volume-A:file-1','volume-B:file-2']);
  await ctrl.create();
  const graph=k.state.getState().objectGraph!;
  expect(graph.identities?.[graph.links[0]!.from]).toBe('volume-A:file-1');
  expect(graph.identities?.[graph.links[0]!.to]).toBe('volume-B:file-2');
});
it('mode resets on project switch, absent/hidden endpoints never become fake geometry, duplicated views yield one pair',async()=>{
  const {k,ctrl}=await setup();
  ctrl.chooseSource(a);ctrl.chooseTarget(b);await ctrl.create();
  const graph=k.state.getState().objectGraph!;
  const panes=[{id:'a',path:'C:/one/A'},{id:'a-copy',path:'C:/one/A'},{id:'b',path:'D:/other/B'}];
  const records=collectWorkbenchRelations(graph,new Map(),new Map(),null,panes);
  expect(records).toHaveLength(1);
  const anchor=(r:typeof a,x:number):WorkbenchFileAnchor=>({...r,x,y:0,width:80,height:80,portSize:16});
  expect(pickVisiblePair(records[0]!,[anchor(a,0),anchor({...a,paneId:'a-copy'},90),anchor(b,400)],{...a,paneId:'a-copy'})?.from.paneId).toBe('a-copy');
  expect(pickVisiblePair(records[0]!,[anchor(a,0)])).toBeNull();
  expect(pickVisiblePair({...records[0]!,missing:true},[anchor(a,0),anchor(b,400)])).toBeNull();
  const saved=k.state.toWorkspaceDocument();k.state.loadWorkspaceDocument({...saved,name:'B',rootPath:'D:/other',items:[],relations:[],objectGraph:undefined,extensions:undefined});
  expect(ctrl.getSnapshot().active).toBe(false);expect(ctrl.getSnapshot().from).toBeNull();expect(k.state.getState().objectGraph).toBeUndefined();
  k.state.loadWorkspaceDocument(saved);expect(k.state.getState().objectGraph).toEqual(graph);
});

it('hides the entire screen panel without leaving relation mode, retains drafts and restores them from the toolbar',async()=>{
  const {k,ctrl}=await setup();
  const view=render(createElement(Fragment,null,
    createElement(WorkbenchRelationToolbar,{controller:ctrl}),
    createElement(WorkbenchRelationPanel,{controller:ctrl})));
  const mode=view.getByTestId('workbench-relations-toggle');
  const toggle=view.getByTestId('workbench-relations-panel-toggle');
  const panel=()=>view.getByTestId('workbench-relations-panel');
  expect(toggle).toHaveAttribute('aria-expanded','true');
  expect(toggle).toHaveTextContent('0/2');
  act(()=>{ctrl.chooseSource(a);ctrl.setType('uses');ctrl.setLabel('未提交草稿');});
  fireEvent.change(within(panel()).getByLabelText('筛选跨区关系'),{target:{value:'同名'}});
  expect(toggle).toHaveTextContent('1/2');
  fireEvent.click(within(panel()).getByRole('button',{name:'收起关系面板'}));
  expect(view.queryByTestId('workbench-relations-panel')).toBeNull();
  expect(toggle).toHaveAttribute('aria-label','展开关系面板');
  expect(toggle).toHaveAttribute('aria-expanded','false');
  expect(toggle).toHaveFocus();
  expect(mode).toHaveAttribute('aria-pressed','true');
  expect(ctrl.getSnapshot()).toMatchObject({from:a,type:'uses',label:'未提交草稿',panelCollapsed:true});
  // The off-panel world interaction still chooses a target and keeps the draft.
  act(()=>{expect(ctrl.chooseTarget(b)).toBe(true);});
  expect(toggle).toHaveTextContent('2/2');
  expect(k.state.getState().objectGraph).toBeUndefined();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded','true');
  expect(within(panel()).getByLabelText('跨区关系类型')).toHaveValue('uses');
  expect(within(panel()).getByLabelText('关系备注')).toHaveValue('未提交草稿');
  expect(within(panel()).getByLabelText('筛选跨区关系')).toHaveValue('同名');
  await act(async()=>{fireEvent.click(within(panel()).getByRole('button',{name:'建立关系'}));});
  const graph=k.state.getState().objectGraph!;
  expect(graph.links).toHaveLength(1);
  expect(graph.links[0]).toMatchObject({type:'uses',label:'未提交草稿'});
  act(()=>{ctrl.setLabel('已有关系的新草稿');ctrl.swap();});
  const selected=ctrl.getSnapshot().selectedId;
  fireEvent.click(toggle);
  expect(view.queryByTestId('workbench-relations-panel')).toBeNull();
  expect(ctrl.getSnapshot()).toMatchObject({selectedId:selected,label:'已有关系的新草稿',reverse:true});
  fireEvent.click(toggle);
  expect(within(panel()).getByLabelText('关系备注')).toHaveValue('已有关系的新草稿');
  expect(ctrl.getSnapshot().reverse).toBe(true);
  expect(k.state.getState().objectGraph).toBe(graph);
  // Escape semantics remain the same even while the panel has been removed.
  fireEvent.click(toggle);
  act(()=>ctrl.cancel());
  expect(mode).toHaveAttribute('aria-pressed','true');
  expect(toggle).toHaveTextContent('0/2');
  expect(view.queryByTestId('workbench-relations-panel')).toBeNull();
  act(()=>ctrl.cancel());
  expect(mode).toHaveAttribute('aria-pressed','false');
  expect(toggle).toBeDisabled();
  expect(ctrl.getSnapshot().panelCollapsed).toBe(false);
  fireEvent.click(mode);
  expect(panel()).toBeInTheDocument();
  expect(within(panel()).getByLabelText('筛选跨区关系')).toHaveValue('');
});
