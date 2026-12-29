import { afterEach, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { syncDisk } from '@core/file-tools/sync';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import { applyAutoLayout } from '../feature-auto-layout';
import plugin from '../feature-folder-workbench';
import { decodeLayout, layoutFrames } from '../feature-folder-workbench/logic/layout';
import { buildCloseSubFolderPlan } from '../workspace-reactflow/logic/subfolderFlow';

const key='feature-folder-workbench';
const live=new Set<FrontendKernel>();
afterEach(()=>{for(const k of live)k.dispose();live.clear();});
const folder=(id:string,path:string,parent?:string):CanvasItem=>({
  id,kind:'folder',title:id,sourcePath:path,archiveSource:null,mimeType:null,
  position:{x:120,y:100},size:{width:300,height:220},rotation:0,zIndex:1,parentGroupId:null,
  displayUrl:null,loadedLod:'lod0',
  metadata:{sizePolicy:'manual',...(parent?{expandedSubfolder:true,expandedFromFolderId:parent}:{})},
});
const relation=(id:string,sourceId:string,targetId:string):CanvasRelation=>({id,sourceId,targetId,kind:'contains',label:null});
async function boot(){
  const k=new FrontendKernel();live.add(k);k.registerPlugin(plugin);await k.boot({loadConfig:false});
  return {k,svc:k.ctx.get('folderWorkbench') as FolderWorkbenchService};
}
it('rebases actual folder paths by ID across a real disk-sync rename and subsequent undo, retaining hidden child identity',async()=>{
  const {k,svc}=await boot();
  const a=folder('a','C:/sample/A');
  k.state.loadWorkspaceDocument({...k.state.toWorkspaceDocument(),items:[a],relations:[],
    extensions:{'future-other':{untouched:true}}});
  expect(svc.add(a)).toBe(true);
  expect(svc.openChild('a',folder('indexed-h','C:/sample/A/history'))).toBe(true);
  const child=[...svc.managedIds()].find(id=>id!=='a')!;
  svc.remove(child);expect(svc.hiddenIds().has(child)).toBe(true);
  syncDisk(k.state,[{from:'C:/sample/A',to:'C:/sample/Renamed'}]);
  const source=k.state.getState().items.get('a')!.sourcePath;
  expect(source).toBe('C:/sample/Renamed');
  expect(svc.getPane('a')?.path).toBe(source);
  await Promise.resolve();
  expect(layoutFrames(decodeLayout(k.state.toWorkspaceDocument().extensions?.[key])!).panes[0]!.pane.path).toBe(source);
  expect(svc.openChild('a',folder('indexed-new','C:/sample/Renamed/history'))).toBe(true);
  expect(svc.getPane(child)?.parentId).toBe('a');
  expect(svc.getPane(child)?.path).toBe('C:/sample/Renamed/history');
  expect(k.state.undo()).toBe(true);
  expect(svc.hiddenIds().has(child)).toBe(true);
  expect(svc.getPane('a')?.path).toBe(source);
  expect(k.state.toWorkspaceDocument().extensions?.['future-other']).toEqual({untouched:true});
  expect(svc.openChild('a',folder('indexed-again','C:/sample/Renamed/history'))).toBe(true);
  expect(svc.managedIds().has(child)).toBe(true);
});
it('keeps ordinary auto-arrangement completely outside the reserved workbench rectangle',async()=>{
  const {k,svc}=await boot();
  const a=folder('a','C:/sample/A');
  const free=(id:string)=>({...folder(id,'C:/free/'+id),kind:'note' as const,sourcePath:null});
  const one=free('one'),two=free('two');
  k.state.loadWorkspaceDocument({...k.state.toWorkspaceDocument(),items:[a,one,two],relations:[]});
  svc.add(a);
  const before=k.state.getState().items.get('a')!;
  const root=decodeLayout(k.state.toWorkspaceDocument().extensions?.[key])!;
  await applyAutoLayout(k.ctx,{algorithm:'grid',columns:2,nodeGap:40});
  expect(k.state.getState().items.get('a')).toEqual(before);
  for(const id of ['one','two']){
    const item=k.state.getState().items.get(id)!;
    expect(item.position.x).toBeGreaterThanOrEqual(root.width+48);
  }
  expect(k.state.getState().relations.size).toBe(0);
});
it('ordinary branch collapse skips a managed subtree and keeps the original path/edges to that adopted folder',()=>{
  const root=folder('root','C:/sample');
  const a=folder('a','C:/sample/A','root');
  const managed=folder('managed','C:/sample/A/Managed','a');
  const inside=folder('inside','C:/sample/A/Managed/Child','managed');
  const independent=folder('other','C:/sample/A/Other','a');
  const items=new Map([root,a,managed,inside,independent].map(i=>[i.id,i]));
  const relations=new Map([
    relation('ra','root','a'),relation('am','a','managed'),relation('mi','managed','inside'),
    relation('ao','a','other'),
  ].map(r=>[r.id,r]));
  const plan=buildCloseSubFolderPlan(items,relations,'a',{protectedIds:new Set(['managed'])})!;
  expect(plan.deletes).toEqual(['other']);
  expect(plan.preserved).toContain('a');
  expect(plan.patches.some(p=>p.id==='managed'||p.id==='inside')).toBe(false);
  expect(plan.relations.get('ra')).toEqual(relations.get('ra'));
  expect(plan.relations.get('am')).toEqual(relations.get('am'));
  expect(plan.relations.get('mi')).toEqual(relations.get('mi'));
  expect(plan.relations.has('ao')).toBe(false);
});
