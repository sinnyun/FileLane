import {useSyncExternalStore} from 'react';
import {ReactFlowProvider} from '@xyflow/react';
import {act,cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import type {CanvasItem} from '@shared/domain';
import {FrontendKernel} from '@core/kernel';
import type {FolderWorkbenchService} from '@shared/folderWorkbench';
import workbenchPlugin from '../feature-folder-workbench';
import {folderFocusPane} from '../feature-folder-focus';
import {FolderNode} from '../workspace-reactflow/components/nodes/FolderNode';
import {VersionFrameGrid} from '../workspace-reactflow/components/nodes/VersionFrameGrid';
import {EMPTY_WORKSPACE_ACTIONS,WorkspaceActionsContext,type WorkspaceActions} from '../workspace-reactflow/types/workspaceActions';
import type {FolderFoldViewLike} from '../workspace-reactflow/logic/services';
import {layoutVersionBlocks,readFolderVersionDisplay,versionBlocks,versionMembership} from '../workspace-reactflow/logic/folderVersionDisplay';

const root='C:/demo';
const folder:CanvasItem={id:'A',kind:'folder',title:'A',sourcePath:root+'/A',archiveSource:null,mimeType:null,
 position:{x:0,y:0},size:{width:500,height:340},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{sizePolicy:'manual',folderGridTileSize:100}};
const file=(id:string,name=id+'.pdf'):CanvasItem=>({...folder,id,kind:'file',title:name,sourcePath:folder.sourcePath+'/'+name,parentGroupId:'A',metadata:{}});
const latest=file('latest'), older=file('older'), old=file('old'), separate=file('separate'), atlas=file('cover'), hiddenAtlas=file('atlas-hidden'), ordinary=file('normal');
const rel=(item:CanvasItem)=>item.sourcePath!.slice(root.length+1);
const view:FolderFoldViewLike={folderRelPath:'A',stage:'other',policy:'full',stageLabel:'',policyLabel:'',totalCount:7,visibleCount:3,hiddenCount:3,
 hiddenRelPaths:new Set([rel(older),rel(old),rel(hiddenAtlas)]),
 groups:new Map([[rel(latest),{members:[rel(older),rel(old),rel(separate)],label:'版本'}]]),
 foldHiddenByPrimary:new Map([[rel(latest),[rel(older),rel(old),rel(separate)]]]),
 separateMembers:new Set([rel(separate)]),
 atlasByCover:new Map([[rel(atlas),{coverRelPath:rel(atlas),count:2,prefix:'image',memberRelPaths:[rel(atlas),rel(hiddenAtlas)]}]]),
 activeMaterialLens:null,lensMatchedRelPaths:new Set(),crossDirPairCount:0,inspectedRelPath:null,fileStatusByRelPath:new Map()};
const children=[older,latest,ordinary,old,atlas,hiddenAtlas,separate];
const all=new Set<FrontendKernel>();afterEach(()=>{cleanup();for(const k of all)k.dispose();all.clear();});
async function fixture(initial=folder){
 const kernel=new FrontendKernel();all.add(kernel);kernel.registerPlugin(workbenchPlugin);await kernel.boot({loadConfig:false});
 kernel.state.commitGraph({upserts:[initial]});
 const wb=kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;wb.add(initial);
 const menu=vi.fn(),lightbox=vi.fn(),drag=vi.fn<WorkspaceActions['startChildDrag']>(),exporter=vi.fn();
 const update=vi.fn((id:string,patch:Record<string,string|number|boolean|null|undefined>)=>{
   const current=kernel.state.getState().items.get(id)!;
   const metadata={...current.metadata};
   for(const [key,value] of Object.entries(patch))if(value===undefined)delete metadata[key];else metadata[key]=value;
   kernel.state.commitGraph({patches:[{id,metadata}]});
 });
 const actions:WorkspaceActions={...EMPTY_WORKSPACE_ACTIONS,folderWorkbench:wb,folderPane:folderFocusPane,
   openFolderMenu:menu,openLightbox:lightbox,startChildDrag:drag,exportOriginalFile:exporter,
   updateItemMetadata:update,getGridProject:()=>kernel.state.getDocumentEpoch(),
   getIntelligenceRootPath:()=>root,getFolderIntelligenceView:()=>view};
 const subscribe=(fn:()=>void)=>kernel.state.subscribe(fn);
 function App(){const current=useSyncExternalStore(subscribe,()=>kernel.state.getState().items.get(initial.id)!);
  return <WorkspaceActionsContext.Provider value={actions}><FolderNode item={current} childPreviews={children} childCount={children.length}/></WorkspaceActionsContext.Provider>;}
 const ui=render(<ReactFlowProvider><App/></ReactFlowProvider>),tile=(f:CanvasItem)=>ui.container.querySelector<HTMLElement>('[data-wb-file-path="'+f.sourcePath+'"]');
 const select=()=>ui.getByLabelText('版本显示') as HTMLSelectElement;
 return {ui,kernel,tile,select,menu,lightbox,drag,exporter,update};
}
it('preserves the old folded mode; switches one folder into a real framed group with original file selection, drag and persistent metadata',async()=>{
 const {ui,kernel,tile,select,menu,lightbox,drag,exporter,update}=await fixture();
 expect(readFolderVersionDisplay({})).toBe('folded');
 expect(select().value).toBe('folded');expect(tile(older)).toBeNull();expect(tile(latest)?.dataset.stacked).toBe('true');
 const before=kernel.state.getState();
 fireEvent.change(select(),{target:{value:'framed'}});
 expect(update).toHaveBeenCalledExactlyOnceWith('A',{folderVersionDisplay:'framed'});
 const frame=ui.container.querySelector<HTMLElement>('[data-folder-version-group="'+rel(latest)+'"]')!;
 expect(frame).toBeTruthy();
 expect([...frame.querySelectorAll<HTMLElement>('[data-grid-key]')].map(el=>el.dataset.wbFilePath)).toEqual([latest.sourcePath,older.sourcePath,old.sourcePath]);
 expect(frame.querySelector('[data-version-primary="true"]')?.contains(tile(latest)!)).toBe(true);
 expect(tile(older)?.closest('[data-folder-version-group]')).toBe(frame);
 expect(tile(latest)?.dataset.stacked).toBeUndefined();
 expect(tile(separate)?.closest('[data-folder-version-group]')).toBeNull();
 expect(tile(hiddenAtlas)).toBeNull();
 expect(frame.querySelector<HTMLElement>('.fl-folder-version-cell')?.style.width).toBe('100px');
 fireEvent.click(tile(older)!);fireEvent.click(tile(old)!,{ctrlKey:true});
 fireEvent.contextMenu(tile(old)!);
 expect(menu.mock.lastCall?.[2].map((f:CanvasItem)=>f.id)).toEqual(['older','old']);
 fireEvent.pointerDown(tile(old)!,{button:0});
 expect(drag.mock.lastCall?.[4]?.items.map(f=>f.id)).toEqual(['older','old']);
 fireEvent.dragStart(ui.getByRole('button',{name:'拖出原文件'}));
 expect(exporter.mock.lastCall?.[1].map((f:CanvasItem)=>f.id)).toEqual(['older','old']);
 fireEvent.doubleClick(tile(older)!);expect(lightbox.mock.lastCall?.[0].id).toBe('older');
 const saved=kernel.state.toWorkspaceDocument();
 expect(saved.items.find(i=>i.id==='A')?.metadata.folderVersionDisplay).toBe('framed');
 expect(kernel.state.getState().viewport).toEqual(before.viewport);
 expect(kernel.state.getState().items.get('A')?.size).toEqual(before.items.get('A')?.size);
 act(()=>kernel.state.loadWorkspaceDocument(saved));expect(select().value).toBe('framed');
 fireEvent.change(select(),{target:{value:'folded'}});
 expect(tile(older)).toBeNull();expect(tile(latest)?.dataset.stacked).toBe('true');
 expect(ui.container.querySelector('[data-folder-version-group]')).toBeNull();
});
it('focus and main apply same grid size separately without duplicate source entries; alternate displays retain folded behavior',async()=>{
 const mark=(f:CanvasItem)=>({id:f.id,path:f.sourcePath,name:f.title,kind:f.kind,size:1,mtimeMs:1,mimeType:null});
 const {ui,select,tile,update}=await fixture({...folder,metadata:{...folder.metadata,folderVersionDisplay:'framed',
   workingOpen:true,workingFiles:JSON.stringify([mark(older),mark(old)])}});
 const focus=ui.container.querySelector<HTMLElement>('[data-working-folder]')!;
 expect(within(focus).getByRole('group',{name:'版本组 · 2 项'})).toBeTruthy();
 expect(focus.contains(tile(older)!)).toBe(true);
 expect(focus.contains(tile(latest)!)).toBe(false);
 expect(ui.container.querySelectorAll('[data-grid-key="'+old.sourcePath!.toLowerCase()+'"]')).toHaveLength(1);
 expect([...ui.container.querySelectorAll<HTMLElement>('.fl-folder-version-cell')].every(e=>e.style.width==='100px')).toBe(true);
 act(()=>update('A',{viewMode:'list'}));expect(select().disabled).toBe(true);
 expect(ui.container.querySelector('[data-folder-version-group]')).toBeNull();
 act(()=>update('A',{viewMode:'grid'}));expect(select().value).toBe('framed');
 expect(ui.container.querySelector('[data-folder-version-group]')).toBeTruthy();
});
it('virtualizes even thousands of real members inside one frame and wraps without altering cell width',()=>{
 const members=Array.from({length:2000},(_,i)=>file('huge'+i));
 const huge={...view,groups:undefined,foldHiddenByPrimary:new Map([[rel(members[0]!),members.slice(1).map(rel)]])};
 const membership=versionMembership(root,huge);
 const blocks=versionBlocks(members,membership),narrow=layoutVersionBlocks(blocks,220,84,101,12),wide=layoutVersionBlocks(blocks,450,84,101,12);
 expect(narrow.blocks).toHaveLength(1);expect(narrow.columns).toBe(2);expect(wide.columns).toBe(4);
 expect(narrow.totalHeight).toBeGreaterThan(wide.totalHeight);
 const ui=render(<VersionFrameGrid items={members} membership={membership} size={84} rowHeight={101} gap={12} renderItem={f=><span data-test-file={f.id}>{f.id}</span>}/>);
 expect(ui.container.querySelectorAll('[data-folder-version-group]')).toHaveLength(1);
 expect(ui.container.querySelectorAll('[data-test-file]').length).toBeLessThan(40);
 expect(ui.container.querySelector<HTMLElement>('.fl-folder-version-cell')?.style.width).toBe('84px');
});
