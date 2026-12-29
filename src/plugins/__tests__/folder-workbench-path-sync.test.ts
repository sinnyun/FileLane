import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { syncDisk } from '@core/file-tools/sync';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import { IPC_COMMANDS } from '@shared/protocol';
import plugin from '../feature-folder-workbench';
import { decodeLayout, layoutFrames } from '../feature-folder-workbench/logic/layout';

const KEY='feature-folder-workbench';
const kernels=new Set<FrontendKernel>();
afterEach(()=>{vi.restoreAllMocks();for(const kernel of kernels)kernel.dispose();kernels.clear();});
const folder=(id:string,path:string):CanvasItem=>({
  id,kind:'folder',title:id,sourcePath:path,archiveSource:null,mimeType:null,
  position:{x:10,y:30},size:{width:320,height:210},rotation:0,zIndex:1,parentGroupId:null,
  displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual',lazyDirectory:true},
});
async function boot(){
  const k=new FrontendKernel();kernels.add(k);k.registerPlugin(plugin);await k.boot({loadConfig:false});
  const service=k.ctx.get('folderWorkbench') as FolderWorkbenchService;
  const a=folder('a','F:/p/A'),b=folder('b','F:/p/B');
  k.state.loadWorkspaceDocument({...k.state.toWorkspaceDocument(),rootPath:'F:/p',name:'p',items:[a,b],relations:[],extensions:{other:{preserved:true}}});
  service.add(a);service.add(b);
  return {k,service,a,b};
}
function assertGeometry(k:FrontendKernel){
  const current=k.state.getState(),layout=decodeLayout(current.extensions?.[KEY]);
  expect(layout).not.toBeNull();
  for(const frame of layoutFrames(layout!).panes){
    const item=current.items.get(frame.pane.id)!;
    expect(item.position).toEqual({x:frame.rect.x,y:frame.rect.y});
    expect(item.size).toEqual({width:frame.rect.width,height:frame.rect.height});
    expect(item.sourcePath).toBe(frame.pane.path);
  }
  return layout!;
}

describe('real disk-sync workbench state integration',()=>{
  it('reparents a visible subtree atomically and rebases every undo/redo layout snapshot without reversing disk paths',async()=>{
    const {k,service}=await boot();
    service.openChild('a',folder('indexed','F:/p/A/history'));
    const h=[...service.managedIds()].find(id=>id!=='a'&&id!=='b')!;
    service.openChild(h,folder('indexed2','F:/p/A/history/2025'));
    const g=[...service.managedIds()].find(id=>id!==h&&id!=='a'&&id!=='b')!;
    const relation:CanvasRelation={id:'relation',sourceId:h,targetId:'b',kind:'reference',label:null};
    k.state.commitGraph({relations:new Map([[relation.id,relation]])});
    // Populate the future stack too; only canvas state is undone.
    expect(k.state.undo()).toBe(true);
    const beforeHistory=k.state.getHistoryState();
    syncDisk(k.state,[{from:'F:/p/A/history',to:'F:/p/B/history'}]);
    expect(service.getPane(h)).toMatchObject({path:'F:/p/B/history',parentId:'b'});
    expect(service.getPane(g)).toMatchObject({path:'F:/p/B/history/2025',parentId:h});
    assertGeometry(k);
    expect(k.state.getHistoryState().pastCount).toBe(beforeHistory.pastCount);
    expect(k.state.getHistoryState().futureCount).toBe(beforeHistory.futureCount);
    const history=k.state.temporal.getState();
    for(const entry of [...history.pastStates,...history.futureStates]){
      if(!entry.extensions?.[KEY])continue;
      const layout=decodeLayout(entry.extensions[KEY]);expect(layout).not.toBeNull();
      const hframe=layoutFrames(layout!).panes.find(f=>f.pane.id===h);
      if(hframe){
        expect(hframe.pane.path).toBe('F:/p/B/history');
        expect(hframe.parentId).toBe('b');
        expect(entry.items?.get(h)?.sourcePath).toBe(hframe.pane.path);
      }
    }
    expect(k.state.redo()).toBe(true);
    expect(k.state.getState().relations.get(relation.id)).toEqual(relation);
    expect(service.getPane(h)?.parentId).toBe('b');
    assertGeometry(k);
    expect(k.state.undo()).toBe(true);
    expect(service.getPane(h)?.path).toBe('F:/p/B/history');
    assertGeometry(k);
    expect(k.state.toWorkspaceDocument().extensions?.other).toEqual({preserved:true});
  });

  it('retains a collapsed stable ID when its directory moves to a different displayed parent',async()=>{
    const {k,service}=await boot();
    service.openChild('a',folder('indexed','F:/p/A/history'));
    const id=[...service.managedIds()].find(key=>key!=='a'&&key!=='b')!;
    service.remove(id);expect(service.hiddenIds().has(id)).toBe(true);
    syncDisk(k.state,[{from:'F:/p/A/history',to:'F:/p/B/history'}]);
    expect(service.hiddenIds().has(id)).toBe(true);
    expect(k.state.getState().items.get(id)?.sourcePath).toBe('F:/p/B/history');
    service.openChild('b',folder('reindexed','F:/p/B/history'));
    expect(service.getPane(id)).toMatchObject({path:'F:/p/B/history',parentId:'b'});
    assertGeometry(k);
  });

  it('marks externally missing references without guessing where a similarly named folder appeared, and checks the original path read-only',async()=>{
    const {k,service}=await boot();
    const layoutBefore=decodeLayout(k.state.getState().extensions?.[KEY]);
    k.ctx.emit('fs:items-changed',{rootPath:'F:/p',changes:[
      {kind:'removed',path:'F:/p/A',entry:null},
      {kind:'created',path:'F:/p/Another/A',entry:{id:'new-path-hash',name:'A',path:'F:/p/Another/A',kind:'folder',size:0,mtimeMs:1,mimeType:null}},
    ],rescanRequired:false});
    k.state.flush();
    expect(service.getPane('a')).toMatchObject({path:'F:/p/A',pathStatus:'missing'});
    expect(decodeLayout(k.state.getState().extensions?.[KEY])).toEqual(layoutBefore);
    expect(service.openChild('a',folder('unknown','F:/p/A/unknown'))).toBe(true);
    expect(service.managedIds().size).toBe(2);
    vi.spyOn(k.bridge,'isTauri').mockReturnValue(true);
    const invoke=vi.spyOn(k.bridge,'invoke');
    invoke.mockRejectedValueOnce(new Error('missing'));
    expect(await service.retryPath('a')).toBe(false);
    expect(service.getPane('a')?.pathStatus).toBe('missing');
    invoke.mockResolvedValueOnce({parentPath:'F:/p/A',entries:[],totalCount:0,directFolderCount:0,directFileCount:0,totalRecursiveCount:0} as never);
    expect(await service.retryPath('a')).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith(IPC_COMMANDS.FS_LIST_CHILDREN,{parentPath:'F:/p/A',offset:0,limit:1,includeHidden:true});
    expect(service.getPane('a')?.pathStatus).toBeUndefined();
    expect(service.getPane('a')?.path).toBe('F:/p/A');
    expect(decodeLayout(k.state.getState().extensions?.[KEY])).toEqual(layoutBefore);
  });

  it('retains mismatching item and layout paths without silently rebinding from an unconfirmed mutation',async()=>{
    const {k,service}=await boot();
    const before=decodeLayout(k.state.getState().extensions?.[KEY]);
    k.state.commitGraph({patches:[{id:'a',sourcePath:'E:/unverified/A'}]});
    expect(service.getPane('a')).toMatchObject({path:'F:/p/A',pathStatus:'unverified'});
    expect(k.state.getState().items.get('a')?.sourcePath).toBe('E:/unverified/A');
    expect(decodeLayout(k.state.getState().extensions?.[KEY])).toEqual(before);
    const invoke=vi.spyOn(k.bridge,'invoke');
    expect(await service.retryPath('a')).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});
