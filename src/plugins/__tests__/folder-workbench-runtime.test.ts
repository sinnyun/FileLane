import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasItem, WorkspaceDocument } from '@shared/domain';
import { createLayout, decodeLayout, insertPane, TOP_LEVEL_GAP } from '../feature-folder-workbench/logic/layout';
import workbenchPlugin from '../feature-folder-workbench';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';

const key='feature-folder-workbench';
const live=new Set<FrontendKernel>();
afterEach(()=>{for(const kernel of live)kernel.dispose();live.clear();});
const folder=(id:string,path:string): CanvasItem=>({
  id,kind:'folder',title:id,sourcePath:path,archiveSource:null,mimeType:null,
  position:{x:100,y:100},size:{width:300,height:200},rotation:0,zIndex:1,
  parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual'},
});
const note:CanvasItem={...folder('free','C:/sample/free'),kind:'note',sourcePath:null,position:{x:-800,y:100}};
const a=folder('a','C:/sample/A');
const c=folder('c','D:/other/C');
const pane=(item:CanvasItem)=>({kind:'folder' as const,id:item.id,path:item.sourcePath!});
const rel={id:'r',sourceId:'a',targetId:'free',kind:'reference' as const,label:'original'};
const layout=(doc:WorkspaceDocument)=>doc.extensions?.[key];
async function openTestKernel(){
  const k=new FrontendKernel();
  live.add(k);
  await k.boot({loadConfig:false});
  return k;
}
it('persists graph + workbench extensions as one undo step and saves independent documents', async()=>{
  const kernel=await openTestKernel();
  const state=kernel.state;
  const startingDoc={...state.toWorkspaceDocument(),rootPath:'C:/sample',name:'sample',
    items:[a,note,c],relations:[rel],extensions:{'future-plugin':{keep:true}}};
  state.loadWorkspaceDocument(startingDoc);
  const empty=createLayout();
  const one=insertPane(empty,pane(a),{kind:'empty'});
  state.commitGraph({
    layoutApplied:true,
    extensions:{[key]:one},
    patches:[{id:'a',position:{x:0,y:0},size:{width:one.width,height:one.height}}],
  });
  expect(state.getHistoryState().pastCount).toBe(1);
  expect(state.getState().items.get('free')).toEqual(note);
  expect(state.getState().relations.get(rel.id)).toEqual(rel);
  expect(layout(state.toWorkspaceDocument())).toEqual(one);
  expect(state.toWorkspaceDocument().extensions?.['future-plugin']).toEqual({keep:true});
  expect(state.undo()).toBe(true);
  expect(state.getState().items.get('a')).toEqual(a);
  expect(layout(state.toWorkspaceDocument())).toBeUndefined();
  expect(state.redo()).toBe(true);
  expect(layout(state.toWorkspaceDocument())).toEqual(one);
  const two=insertPane(one,pane(c),{kind:'outer',side:'right'});
  state.commitGraph({extensions:{[key]:two}});
  const first=state.toWorkspaceDocument();
  const second={...startingDoc,rootPath:'D:/other',name:'other',items:[c],relations:[],
    extensions:{[key]:insertPane(createLayout(300,250),pane(c),{kind:'empty'})}};
  // Exercise actual WorkspaceDocument save/open path in the frontend mock; native
  // serde/disk read-back is independently verified by the isolated UI harness.
  await kernel.bridge.invoke(IPC_COMMANDS.HOST_SAVE_WORKSPACE,{path:'first',document:first});
  await kernel.bridge.invoke(IPC_COMMANDS.HOST_SAVE_WORKSPACE,{path:'second',document:second});
  state.loadWorkspaceDocument(await kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_WORKSPACE,{path:'second'}));
  expect(state.getState().items.has('a')).toBe(false);
  expect(layout(state.toWorkspaceDocument())).toEqual(layout(second));
  expect(state.getHistoryState().pastCount).toBe(0);
  state.loadWorkspaceDocument(await kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_WORKSPACE,{path:'first'}));
  expect(state.getState().items.get('free')).toEqual(note);
  expect(state.getState().relations.get(rel.id)).toEqual(rel);
  expect(layout(state.toWorkspaceDocument())).toEqual(two);
  state.clearWorkspace();
  expect(state.toWorkspaceDocument().extensions).toBeUndefined();
});

it('registers the real Cordis service, previews without mutation, and atomically applies only the selected pane geometry',async()=>{
  const kernel=new FrontendKernel();
  live.add(kernel);
  kernel.registerPlugin(workbenchPlugin);
  await kernel.boot({loadConfig:false});
  expect(kernel.getPlugin(key)?.active).toBe(true);
  expect(kernel.ui.getSnapshot().toolbarActions.map(s=>s.id)).toContain('folder-workbench');
  expect(kernel.ui.getSnapshot().canvasOverlays.map(s=>s.id)).toContain('folder-workbench');
  const svc=kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
  expect(svc).toBeDefined();
  const b=folder('b','C:/sample/B');
  const starting={...kernel.state.toWorkspaceDocument(),rootPath:'C:/sample',name:'initial',
    items:[a,b,c,note],relations:[rel]};
  kernel.state.loadWorkspaceDocument(starting);
  const invoke=vi.spyOn(kernel.bridge,'invoke');
  const before=()=>kernel.state.getState();
  const state0=before();
  const geometry=(id:string)=>({position:before().items.get(id)?.position,size:before().items.get(id)?.size});
  expect(svc.add(a)).toBe(true);
  const existing=before();
  expect(existing.items.get('a')).toMatchObject({ position:{x:0,y:0},size:{width:960,height:640} });
  expect(existing.items.get('free')).toEqual(note);
  expect(svc.previewDrag(b,{x:840,y:320})).toBe(true);
  expect(before()).toBe(existing);
  svc.cancelDrag();
  expect(before()).toBe(existing);
  expect(svc.dropDrag(b,{x:840,y:320})).toBe(true);
  const aRect=geometry('a'),bRect=geometry('b');
  expect(aRect.size?.width).toBe((960-TOP_LEVEL_GAP)/2);
  expect(bRect.position?.x).toBe((960+TOP_LEVEL_GAP)/2);
  const beforeGap=before();
  expect(svc.isDropRegion({x:480,y:300})).toBe(true);
  expect(svc.previewDrag(c,{x:480,y:300})).toBe(true);
  expect(before()).toBe(beforeGap);
  svc.cancelDrag();
  expect(svc.dropDrag(c,{x:959,y:300})).toBe(true);
  expect(geometry('a')).toEqual(aRect);
  expect(geometry('b')).toEqual(bRect);
  expect(geometry('c').position?.x).toBe(960+TOP_LEVEL_GAP);
  expect(before().items.get('free')).toEqual(note);
  expect(before().relations).toBe(existing.relations);
  // An unrelated generic canvas geometry update must not desynchronize a managed pane.
  kernel.state.commitGraph({layoutApplied:true,patches:[{id:'a',position:{x:999,y:999},size:{width:20,height:20}}]});
  expect(geometry('a')).toEqual(aRect);
  const nested=folder('native-index-id','C:/sample/A/history');
  expect(svc.openChild('a',nested)).toBe(true);
  const childId=[...svc.managedIds()].find(id=>!['a','b','c'].includes(id))!;
  expect(childId).toBeTruthy();
  expect(svc.getPane(childId)).toMatchObject({parentId:'a',path:nested.sourcePath});
  expect(svc.getPane('a')?.childKeys).toEqual(expect.arrayContaining([childId,nested.sourcePath!]));
  expect(svc.openChild('a',nested)).toBe(true);
  expect(svc.managedIds().size).toBe(4);
  const inside=before();
  expect(svc.openChild('a',folder('outside','D:/outside'))).toBe(true);
  expect(before().items).toBe(inside.items);
  expect(before().extensions).toBe(inside.extensions);
  svc.remove(childId);
  expect(svc.getPane(childId)).toBeUndefined();
  expect(svc.hiddenIds().has(childId)).toBe(true);
  expect(svc.openChild('a',nested)).toBe(true);
  expect(svc.getPane(childId)?.parentId).toBe('a');
  svc.recordScroll('a',123);
  expect(svc.getPane('a')?.scrollTop).toBe(123);
  expect(before().relations.get(rel.id)).toEqual(rel);
  expect(before().items.get('free')).toEqual(note);
  const noDisk=invoke.mock.calls.filter(([command])=>command===IPC_COMMANDS.FS_TOOLS||command===IPC_COMMANDS.FS_COPY_ENTRY||command===IPC_COMMANDS.FS_RENAME_ENTRY);
  expect(noDisk).toHaveLength(0);
  const saved=kernel.state.toWorkspaceDocument();
  expect(svc.previewDrag(a,{x:1000,y:500})).toBe(true);
  kernel.state.loadWorkspaceDocument({...starting,name:'other',rootPath:'D:/other',items:[c],relations:[]});
  expect(svc.managedIds().size).toBe(0);
  kernel.state.loadWorkspaceDocument(saved);
  expect(svc.getPane('a')?.scrollTop).toBe(123);
  await kernel.disablePlugin(key);
  expect(kernel.ctx.get('folderWorkbench')).toBeUndefined();
  expect(kernel.ui.getSnapshot().toolbarActions.map(s=>s.id)).not.toContain('folder-workbench');
  expect(kernel.state.getState().extensions).toEqual(saved.extensions);
  await kernel.enablePlugin(key);
  expect((kernel.ctx.get('folderWorkbench') as FolderWorkbenchService).getPane('a')?.scrollTop).toBe(123);
  expect(state0.items.get('a')).toEqual(a);
});

it('keeps an independently added deep path when the parent branch is removed, and tolerates malformed optional view metadata',async()=>{
  const kernel=new FrontendKernel();
  live.add(kernel);
  kernel.registerPlugin(workbenchPlugin);
  await kernel.boot({loadConfig:false});
  const svc=kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
  const document={...kernel.state.toWorkspaceDocument(),name:'branch scope',rootPath:'C:/sample',
    items:[a,note],relations:[rel],
    extensions:{[key]:{...createLayout(),closed:{fake:null},returns:{a:{position:{x:'bad'},size:{width:-20}}}}}};
  expect(()=>kernel.state.loadWorkspaceDocument(document)).not.toThrow();
  expect(svc.hiddenIds().size).toBe(0);
  expect(svc.add(a)).toBe(true);
  const history=folder('found-history','C:/sample/A/history');
  expect(svc.openChild('a',history)).toBe(true);
  const nestedId=[...svc.managedIds()].find(id=>id!=='a')!;
  expect(svc.getPane(nestedId)?.parentId).toBe('a');
  // An independently added view of the exact same directory remains a separate root.
  expect(svc.add(history)).toBe(true);
  const independentId=[...svc.managedIds()].find(id=>id!=='a'&&id!==nestedId)!;
  expect(independentId).toBeTruthy();
  expect(svc.getPane(independentId)).toMatchObject({parentId:null,path:history.sourcePath});
  svc.remove('a');
  expect(svc.managedIds()).toEqual(new Set([independentId]));
  expect(svc.hiddenIds().has(nestedId)).toBe(true);
  expect(svc.getPane(independentId)?.path).toBe(history.sourcePath);
  expect(kernel.state.getState().items.get('free')).toEqual(note);
  expect(kernel.state.getState().relations.get(rel.id)).toEqual(rel);
});

it('upgrades a legacy gapless workbench in place without moving free nodes or its camera',async()=>{
  const k=new FrontendKernel();live.add(k);k.registerPlugin(workbenchPlugin);await k.boot({loadConfig:false});
  const second=folder('b','C:/sample/B');
  const firstOld={...a,position:{x:0,y:0},size:{width:480,height:640}};
  const secondOld={...second,position:{x:480,y:0},size:{width:480,height:640}};
  const free={...note,position:{x:961,y:12}};
  const before=k.state.toWorkspaceDocument();
  const viewport={...before.viewport,x:-123,y:58,zoom:.8};
  const legacy={version:1,width:960,height:640,root:{kind:'split',id:'legacy-divider',axis:'x',cut:480,first:pane(a),second:pane(second)}};
  k.state.loadWorkspaceDocument({...before,rootPath:'C:/sample',name:'legacy',viewport,
    items:[firstOld,secondOld,free],relations:[rel],extensions:{[key]:legacy}});
  await Promise.resolve();
  const current=k.state.getState();
  expect(current.items.get('a')).toMatchObject({position:{x:0,y:0},size:{width:472,height:640}});
  expect(current.items.get('b')).toMatchObject({position:{x:488,y:0},size:{width:472,height:640}});
  expect(current.items.get('free')).toEqual(free);
  expect(current.viewport).toMatchObject({x:viewport.x,y:viewport.y,zoom:viewport.zoom});
  expect(current.relations.get(rel.id)).toEqual(rel);
  expect(current.extensions?.[key]).toMatchObject({width:960,height:640,root:{gap:TOP_LEVEL_GAP}});
  expect(decodeLayout(current.extensions?.[key])).not.toBeNull();
  expect(k.state.getHistoryState().pastCount).toBe(0);
});
it('opens in a clear direction without moving free cards, and clears obstructing cards atomically when every direction is blocked',async()=>{
  const kernel=new FrontendKernel();live.add(kernel);kernel.registerPlugin(workbenchPlugin);
  await kernel.boot({loadConfig:false});
  const svc=kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
  const state=kernel.state, child=folder('entry','C:/sample/A/child');
  const right={...note,id:'right-blocker',position:{x:970,y:50},size:{width:175,height:200}};
  const bottom={...note,id:'bottom-blocker',position:{x:50,y:650},size:{width:200,height:175}};
  state.loadWorkspaceDocument({...state.toWorkspaceDocument(),rootPath:'C:/sample',name:'clearance',items:[a,right],relations:[]});
  svc.add(a);
  const start=state.toWorkspaceDocument();
  svc.openChild('a',child);
  const id=[...svc.managedIds()].find(id=>id!=='a')!;
  expect(state.getState().items.get(id)?.position).toEqual({x:0,y:640});
  expect(state.getState().items.get('a')?.size).toEqual({width:960,height:640});
  expect(state.getState().items.get('right-blocker')).toEqual(right);
  expect(state.undo()).toBe(true);
  expect(state.toWorkspaceDocument().extensions).toEqual(start.extensions);
  expect(state.redo()).toBe(true);
  expect(state.getState().items.get(id)?.position).toEqual({x:0,y:640});
  state.loadWorkspaceDocument({...start,items:[...start.items,bottom]});
  svc.openChild('a',child);
  expect(svc.managedIds().size).toBe(2);
  expect(state.getState().items.get(right.id)!.position.y).toBeLessThanOrEqual(-right.size.height);
  expect(state.getState().items.get(bottom.id)).toEqual(bottom);
  expect(state.getHistoryState().pastCount).toBe(1);
  state.undo();
  expect(state.getState().items.get(right.id)).toEqual(right);
});

it('clears existing, inserted and dragged nodes and scopes a nested drag to its parent',async()=>{
  const kernel=new FrontendKernel();live.add(kernel);kernel.registerPlugin(workbenchPlugin);
  await kernel.boot({loadConfig:false});
  const svc=kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
  const state=kernel.state;
  const card={...note,position:{x:100,y:10}};
  state.loadWorkspaceDocument({...state.toWorkspaceDocument(),rootPath:'C:/sample',name:'drag',items:[a,card],relations:[]});
  svc.add(a);
  const first=state.getState().items.get(card.id)!;
  expect(first.position.y).toBeLessThanOrEqual(-200);
  state.commitGraph({upserts:[{...card,id:'second'}],layoutApplied:true});
  const second = state.getState().items.get('second')!;
  expect(second.position).not.toEqual(first.position);
  expect(second.position.x <= -card.size.width || second.position.y <= -card.size.height).toBe(true);
  state.commitGraph({patches:[{id:'second',position:{x:950,y:200}}],layoutApplied:true});
  expect(state.getState().items.get('second')!.position.x).toBeGreaterThanOrEqual(960);
  svc.openChild('a',folder('entry','C:/sample/A/child'));
  const id=[...svc.managedIds()].find(id=>id!=='a')!;
  const child=state.getState().items.get(id)!;
  expect(svc.previewDrag(child,{x:480,y:5})).toBe(true);
  expect(state.getState().items.get(id)).toBe(child);
  expect(svc.dropDrag(child,{x:480,y:5})).toBe(true);
  expect(state.getState().items.get('a')!.position.y).toBeGreaterThan(0);
  expect(svc.dropDrag(child,{x:2000,y:100})).toBe(false);
  expect(svc.getPane(id)?.parentId).toBe('a');
  const saved = state.toWorkspaceDocument();
  state.loadWorkspaceDocument({...saved, items:saved.items.map(item => item.id === card.id ? card : item)});
  await Promise.resolve();
  expect(state.getState().items.get('a')!.position.y).toBeGreaterThan(0);
  expect(state.getState().items.get(card.id)!.position.y).toBeLessThanOrEqual(-card.size.height);
  expect(state.getHistoryState().pastCount).toBe(0);
});
