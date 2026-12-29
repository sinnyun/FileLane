import { afterEach,expect,it,vi } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { FrontendKernel } from '../kernel/kernel';
import { addBrowserFolderReference, placeFolderReference, referencePathValid } from '../shell/folderReference';
import { resolveBrowserReferencePath } from '../browser-workspace/logic/referencePath';
const active=new Set<FrontendKernel>();
afterEach(()=>{for(const k of active)k.dispose();active.clear();vi.restoreAllMocks();});
const project={id:'first',name:'Project A',rootPath:'C:/work/A'};
const source='D:/other/外部参考';
const root:CanvasItem={id:'root',kind:'folder',title:'A',sourcePath:project.rootPath,archiveSource:null,mimeType:null,
 position:{x:0,y:0},size:{width:520,height:380},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{lazyDirectory:true,isProjectRoot:true}};
const list=(parentPath:string)=>({parentPath,entries:[],totalCount:0,directFolderCount:0,directFileCount:0,totalRecursiveCount:0});
async function setup(){
 const k=new FrontendKernel();active.add(k);await k.boot({loadConfig:false});
 k.state.setWorkspaceMeta(project.name,project.rootPath);
 k.state.commitGraph({upserts:[root]});
 vi.spyOn(k.bridge,'isTauri').mockReturnValue(true);
 const read=vi.fn(({parentPath}:{parentPath:string})=>list(parentPath));
 k.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,read);
 return {k,read};
}
it('resolves explicit current directory, a selected folder, single file, and ambiguous selection without using stale paths',()=>{
 expect(resolveBrowserReferencePath('C:/A',[])).toBe('C:/A');
 expect(resolveBrowserReferencePath('C:/A',[{path:'C:/a/ref',isDir:true}])).toBe('C:/a/ref');
 expect(resolveBrowserReferencePath('C:/A',[{path:'C:/A/a.txt',isDir:false}])).toBe('C:/A');
 expect(resolveBrowserReferencePath('C:/A',[{path:'C:/Else/x',isDir:true}])).toBe('C:/A');
 expect(resolveBrowserReferencePath('C:/A',[{path:'C:/A/a',isDir:true},{path:'C:/A/b',isDir:true}])).toBeNull();
 expect(referencePathValid('C:/A/.filelane/cache')).toBe(false);
 expect(referencePathValid('C:/A/.lane')).toBe(false);
 expect(referencePathValid('relative')).toBe(false);
});
it('creates a lazily browsable external folder, without writing source or moving the current graph or reserved layout; reuses normalized paths',async()=>{
 const {k,read}=await setup();
 const reflow=vi.fn(()=>new Map([[root.id,{x:900,y:100}]]));
 const unregister=k.state.registerItemLayout({group:()=>'',reflow});
 const exclusion={position:{x:0,y:0},size:{width:1200,height:900}};
 const release=k.state.registerLayoutExclusion('fixture',()=>exclusion);
 const before=k.state.getState().viewport;
 const result=await addBrowserFolderReference(k,project,source,()=>true);
 unregister();
 expect(reflow).not.toHaveBeenCalled();
 expect(result.status).toBe('added');const created=k.state.getState().items.get(result.id!)!;
 expect(created).toMatchObject({sourcePath:source,kind:'folder',parentGroupId:null,metadata:{isRef:true,lazyDirectory:true,externalFolderReference:true,sizePolicy:'manual'}});
 expect(created.position.x+created.size.width<=0||created.position.x>=1200||created.position.y+created.size.height<=0||created.position.y>=900).toBe(true);
 expect(k.state.getState().items.get(root.id)).toEqual(root);
 expect(k.state.getState().viewport).toEqual(before);
 expect(k.state.getState().relations.size).toBe(0);
 expect(read.mock.calls[0]?.[0]).toEqual({parentPath:source,offset:0,limit:1,includeHidden:true});
 const duplicate=await addBrowserFolderReference(k,project,source.replaceAll('/','\\').toUpperCase()+'\\',()=>true);
 expect(duplicate).toMatchObject({status:'existing',id:created.id});
 expect(k.state.getState().items.size).toBe(2);
 expect([...k.state.getState().selection]).toEqual([created.id]);release();
});
it('won’t insert unreadable directories, a late response after project/document change, or a missing editor',async()=>{
 const {k}=await setup();
 k.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,()=>{throw new Error('not directory');});
 expect((await addBrowserFolderReference(k,project,source,()=>true)).status).toBe('invalid');
 let finish:(v:ReturnType<typeof list>)=>void=()=>{};
 k.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,()=>new Promise(resolve=>{finish=resolve;}));
 const epoch=k.state.getDocumentEpoch();
 const pending=addBrowserFolderReference(k,project,source,()=>epoch===k.state.getDocumentEpoch());
 k.state.loadWorkspaceDocument(k.state.toWorkspaceDocument());finish(list(source));
 expect((await pending).status).toBe('stale');
 expect(k.state.getState().items.size).toBe(1);
 expect((await addBrowserFolderReference(k,project,source,()=>false)).status).toBe('stale');
});
it('external reference path, ID, size, position, grid settings and relations persist across project close, reload and change events',async()=>{
 const {k}=await setup();const result=await addBrowserFolderReference(k,project,source,()=>true);const id=result.id!;
 const created=k.state.getState().items.get(id)!;
 const edited={...created,position:{x:913,y:812},size:{width:490,height:405},metadata:{...created.metadata,folderGridTileSize:128,workingHeight:153,workingOpen:true}};
 const laterRel={id:'edge',sourceId:root.id,targetId:id,kind:'reference' as const,label:'manual'};
 k.state.commitGraph({upserts:[edited],relations:new Map([[laterRel.id,laterRel]])});
 const save=k.state.toWorkspaceDocument();vi.mocked(k.bridge.isTauri).mockReturnValue(false);
 await k.bridge.invoke(IPC_COMMANDS.HOST_SAVE_WORKSPACE,{path:'virtual project A.json',document:save});
 k.state.clearWorkspace();k.state.setWorkspaceMeta('Other','C:/other');
 expect(k.state.getState().items.has(id)).toBe(false);
 k.state.loadWorkspaceDocument(await k.bridge.invoke(IPC_COMMANDS.HOST_OPEN_WORKSPACE,{path:'virtual project A.json'}));
 expect(k.state.getState().items.get(id)).toEqual(edited);
 expect(k.state.getState().relations.get('edge')).toEqual(laterRel);
 // A project scan event is only background indexing, not graph replacement.
 k.ctx.emit('fs:items-changed',{rootPath:project.rootPath,changes:[{kind:'removed',path:source,entry:null}],rescanRequired:false});
 k.state.flush();expect(k.state.getState().items.get(id)?.metadata.diskMissing).toBe(true);
 expect(k.state.getState().items.get(id)?.sourcePath).toBe(source);
 expect(k.state.getState().relations.get('edge')).toEqual(laterRel);
});
it('placement searches outside a filled viewport and never overlaps occupied boxes',async()=>{
 const {k}=await setup(),vp=k.state.getState().viewport,obs=[{position:{x:-10000,y:-10000},size:{width:20000,height:20000}}];
 const p=placeFolderReference(vp,{width:450,height:390},obs);
 expect(p.x).toBeGreaterThanOrEqual(10036);
});

