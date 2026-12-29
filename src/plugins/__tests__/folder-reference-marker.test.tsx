import { act,cleanup,render,within } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach,expect,it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import workbench from '../feature-folder-workbench';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import { FolderCapsule } from '../workspace-reactflow/components/nodes/FolderCapsule';
import { EMPTY_WORKSPACE_ACTIONS,WorkspaceActionsContext,type WorkspaceActions } from '../workspace-reactflow/types/workspaceActions';
let kernel:FrontendKernel|undefined;
afterEach(()=>{cleanup();kernel?.dispose();});
function folder(id:string,path:string,metadata:CanvasItem['metadata']={}):CanvasItem {
 return {id,kind:'folder',title:id,sourcePath:path,metadata,size:{width:420,height:300},position:{x:100,y:100},
 parentGroupId:null,archiveSource:null,mimeType:null,displayUrl:null,rotation:0,zIndex:1,loadedLod:'lod0'};
}
it('free→managed→workspace reload retains the same marker and stable ID; family color and selection remain independent',async()=>{
 const k=kernel=new FrontendKernel();k.registerPlugin(workbench);await k.boot({loadConfig:false});
 k.state.setWorkspaceMeta('P','C:/Projects/P');
 const ext=folder('browser-ext','D:/Reference',{manual:true,isRef:true,externalFolderReference:true,lazyDirectory:true});
 const internal=folder('internal','C:/Projects/P/internal');
 const legacy=folder('legacy','C:/Projects/P-old');
 const normalRef=folder('reference','C:/Projects/P/refs',{isRef:true});
 k.state.commitGraph({upserts:[ext,internal,legacy,normalRef]});
 const wb=k.ctx.get('folderWorkbench') as FolderWorkbenchService;
 const a:WorkspaceActions={...EMPTY_WORKSPACE_ACTIONS,folderWorkbench:wb,getCanvasRootPath:()=>k.state.getState().rootPath};
 const ui=(selected=true)=><ReactFlowProvider><WorkspaceActionsContext.Provider value={a}>
  <div data-workbench-detail="overview" style={{'--fl-wb-ui':2.6} as React.CSSProperties}>
  {[ext,internal,legacy,normalRef].map(item=><FolderNode key={item.id} item={k.state.getState().items.get(item.id)!} selected={selected}/>)}
  </div></WorkspaceActionsContext.Provider></ReactFlowProvider>;
 const view=render(ui());
 const node=(id:string)=>view.container.querySelector<HTMLElement>('[data-item-id="'+id+'"]')!;
 const badge=(id:string)=>node(id).querySelector<HTMLElement>('[data-folder-reference-marker]');
 expect(badge(ext.id)?.textContent).toBe('外联');expect(badge(ext.id)?.title).toContain(ext.sourcePath);
 expect(badge(internal.id)).toBeNull();expect(badge(legacy.id)?.textContent).toBe('外联');
 expect(badge(normalRef.id)?.textContent).toBe('引用');
 expect(node(ext.id)).not.toHaveClass('fl-rf-workbench-pane');
 expect(node(normalRef.id)).not.toHaveClass('fl-rf-workbench-pane--reference');
 act(()=>{expect(wb.add(ext)).toBe(true);});
 view.rerender(ui());const marker=node(ext.id).querySelector<HTMLElement>('[data-folder-reference="external"]')!;
 expect(marker.dataset.workbenchPane).toBe(ext.id);expect(marker.dataset.workbenchFamily).toBeTruthy();
 expect(marker.style.getPropertyValue('--fl-wb-accent')).not.toBe('');
 expect(within(marker).getByText('外联')).toBeTruthy();
 expect(node(ext.id).classList.contains('fl-rf-node--selected')).toBe(true);
 expect(node(ext.id)).toHaveClass('fl-rf-workbench-pane','fl-rf-workbench-pane--external');
 expect(node(ext.id).style.getPropertyValue('--fl-wb-border')).toBe(marker.style.getPropertyValue('--fl-wb-border'));
 expect(node(normalRef.id)).not.toHaveClass('fl-rf-workbench-pane');
 act(()=>{expect(wb.add(normalRef)).toBe(true);});view.rerender(ui());
 expect(node(normalRef.id)).toHaveClass('fl-rf-workbench-pane--reference');
 expect(badge(normalRef.id)?.textContent).toBe('引用');
 const saved=k.state.toWorkspaceDocument();act(()=>{k.state.loadWorkspaceDocument(saved);});view.rerender(ui());
 expect(node(ext.id).querySelector('[data-folder-reference="external"]')?.getAttribute('data-workbench-pane')).toBe(ext.id);
 expect(k.state.getState().items.get(ext.id)?.sourcePath).toBe(ext.sourcePath);
 expect(node(ext.id)).toHaveClass('fl-rf-workbench-pane--external');
 expect(node(normalRef.id)).toHaveClass('fl-rf-workbench-pane--reference');
 expect(k.state.getState().items.size).toBe(4);
});
it('capsules use the same marker without changing the folder display or incoming metadata',()=>{
 const item=folder('collapsed','D:/refs',{folderCapsule:true});
 const a:WorkspaceActions={...EMPTY_WORKSPACE_ACTIONS,getCanvasRootPath:()=> 'C:/P'};
 const {container}=render(<ReactFlowProvider><WorkspaceActionsContext.Provider value={a}><FolderCapsule item={item}/></WorkspaceActionsContext.Provider></ReactFlowProvider>);
 expect(container.querySelector('[data-folder-reference="external"] [data-folder-reference-marker]')?.textContent).toBe('外联');
 expect(item.metadata).toEqual({folderCapsule:true});
});

