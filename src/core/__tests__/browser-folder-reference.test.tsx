import { cleanup,fireEvent,render,screen,within,waitFor } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import { createInitialWorkspaceState,saveBrowserWorkspaceState } from '../browser-workspace/logic/store';
import { FrontendKernel } from '../kernel/kernel';
import type { BrowserFolderReferenceTarget } from '../shell/folderReference';
let kernel:FrontendKernel|undefined;
afterEach(async()=>{cleanup();localStorage.clear();await kernel?.dispose();});
it('browser commandbar targets current project, chooses single folder or current directory, blocks multi-select and missing project',async()=>{
 const k=kernel=new FrontendKernel();await k.boot({loadConfig:false});
 const current='D:/Work', folder=current+'/Docs', file=current+'/readme.txt';
 const ws=createInitialWorkspaceState(current);ws.layoutMode='single';saveBrowserWorkspaceState(ws);
 const make=(path:string,kind:IndexedEntrySummary['kind']):IndexedEntrySummary=>({id:path,path,name:path.split('/').at(-1)!,kind,size:0,mtimeMs:0,mimeType:null});
 k.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,({parentPath})=>{
   const entries=parentPath===current?[make(folder,'folder'),make(file,'file')]:[];
   return {parentPath,entries,totalCount:entries.length,directFolderCount:1,directFileCount:1,totalRecursiveCount:entries.length};
 });
 const add=vi.fn(async(path:string)=>({status:'added' as const,message:'已添加到项目「A」：'+path,id:'ref'}));
 const target:BrowserFolderReferenceTarget={projectId:'A',projectName:'A',add};
 const ui=render(<BrowserWorkspace kernel={k}/>);
 const btn=()=>screen.getByTestId('browser-add-folder-reference') as HTMLButtonElement;
 expect(btn()).toBeDisabled();
 ui.rerender(<BrowserWorkspace kernel={k} folderReferenceTarget={target}/>);
 const pane=await screen.findByTestId('bw-pane-left');
 const docs=await within(pane).findByText('Docs'),txt=await within(pane).findByText('readme.txt');
 expect(btn()).toBeEnabled();expect(btn().title).toContain(current);
 fireEvent.click(btn());await waitFor(()=>expect(add).toHaveBeenLastCalledWith(current));
 fireEvent.click(docs);expect(btn().title).toContain(folder);fireEvent.click(btn());
 await waitFor(()=>expect(add).toHaveBeenLastCalledWith(folder));
 fireEvent.click(txt,{ctrlKey:true});expect(btn()).toBeDisabled();
 fireEvent.click(txt);expect(btn()).toBeEnabled();fireEvent.click(btn());
 await waitFor(()=>expect(add).toHaveBeenLastCalledWith(current));
 expect(await screen.findByText('已添加到项目「A」：'+current)).toBeInTheDocument();
 const count=add.mock.calls.length;
 ui.rerender(<BrowserWorkspace kernel={k} folderReferenceTarget={null}/>);expect(btn()).toBeDisabled();fireEvent.click(btn());expect(add).toHaveBeenCalledTimes(count);
});

