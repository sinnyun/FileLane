import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { BrowserWorkspace, FocusedFolderBrowser, FocusedFolderBrowserProvider, useOpenFolderInBrowser,
  addTabToPane, BROWSER_WORKSPACE_STORAGE_KEY, createInitialWorkspaceState, getActiveTab,
  loadBrowserWorkspaceState, saveBrowserWorkspaceState } from '../browser-workspace';
import { FrontendKernel } from '../kernel/kernel';
import { FileOperationsScope } from '../file-tools/FileOperations';
import type { BrowserFolderReferenceTarget } from '../shell/folderReference';

let kernel:FrontendKernel|undefined;
afterEach(async()=>{cleanup();localStorage.clear();await kernel?.dispose();kernel=undefined;});

const entry=(path:string,kind:IndexedEntrySummary['kind']):IndexedEntrySummary=>({
  id:path,path,name:path.split('/').at(-1)!,kind,size:12,mtimeMs:0,mimeType:null,
});
async function boot(){
  const k=kernel=new FrontendKernel();await k.boot({loadConfig:false});
  const listing:Record<string,IndexedEntrySummary[]>={
    'D:/normal':[entry('D:/normal/normal.txt','file')],
    'D:/focus':[entry('D:/focus/child','folder'),entry('D:/focus/focus.txt','file')],
    'D:/focus/child':[entry('D:/focus/child/nested.txt','file')],
    'E:/reference':[entry('E:/reference/external.txt','file')],
  };
  k.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,({parentPath})=>{
    const entries=listing[parentPath.replaceAll(String.fromCharCode(92),'/').replace(/\/$/,'')]??[];
    return {parentPath,entries,totalCount:entries.length,
      directFolderCount:entries.filter(e=>e.kind==='folder').length,
      directFileCount:entries.filter(e=>e.kind!=='folder').length,totalRecursiveCount:entries.length};
  });
  return k;
}

it('updates a mounted focused folder when visibility changes without saving the focused path', async () => {
  const k = await boot();
  const normal = createInitialWorkspaceState('D:/normal');
  saveBrowserWorkspaceState(normal);
  const list = vi.spyOn(k.bridge, 'invoke');
  render(<FocusedFolderBrowserProvider kernel={k}>
    <FocusedFolderBrowser initialPath="D:/focus" />
  </FocusedFolderBrowserProvider>);
  const request = (includeHidden: boolean) => expect(list).toHaveBeenCalledWith(
    IPC_COMMANDS.FS_LIST_CHILDREN,
    expect.objectContaining({ parentPath: 'D:/focus', includeHidden, readFromDisk: true }),
  );
  await waitFor(() => request(false));
  act(() => saveBrowserWorkspaceState({ ...normal, showHidden: true }));
  await waitFor(() => request(true));
  expect(getActiveTab(loadBrowserWorkspaceState().panes.left).path).toBe('D:/normal');
});

it('reuses the full central browser and shared file operations, but keeps its tabs/selection/settings transient',async()=>{
  const k=await boot();
  const normal=createInitialWorkspaceState('D:/normal');normal.layoutMode='single';
  saveBrowserWorkspaceState(normal);
  const copy=vi.fn().mockResolvedValue({supported:true,ok:true});
  k.bridge.setMockHandler(IPC_COMMANDS.FS_CLIPBOARD_SET,copy);
  const add=vi.fn(async()=>{
    return {status:'added' as const,message:'已引用'};
  });
  const target:BrowserFolderReferenceTarget={projectId:'P',projectName:'Project',add};
  const pathChange=vi.fn();
  const renderHost=(opened:boolean)=><FileOperationsScope kernel={k}>
    <BrowserWorkspace kernel={k}/>
    <FocusedFolderBrowserProvider kernel={k} folderReferenceTarget={target}>
      {opened?<FocusedFolderBrowser initialPath="D:/focus" onPathChange={pathChange} ctx={k.ctx}/>:null}
    </FocusedFolderBrowserProvider>
  </FileOperationsScope>;
  const view=render(renderHost(false));
  const main=view.getByTestId('browser-workspace');
  await within(main).findByText('normal.txt');
  const persisted=localStorage.getItem(BROWSER_WORKSPACE_STORAGE_KEY);
  const mainSettings=k.ui.getSnapshot().settings.find(s=>s.id==='browser');
  const canvas=k.state.getState();
  view.rerender(renderHost(true));
  const focus=view.getByTestId('focused-folder-browser');
  expect(focus).toHaveAttribute('data-browser-path','D:/focus');
  expect(focus.querySelectorAll('.fl-bw-pane')).toHaveLength(1);
  expect(focus.querySelector('.fl-bw-sidebar')).toBeNull();
  expect(focus.querySelector('.fl-bw-preview')).toBeNull();
  expect(within(focus).queryByRole('group',{name:'浏览布局'})).toBeNull();
  expect(within(focus).getByTestId('fb-address-bar')).toBeTruthy();
  const child=await within(focus).findByText('child');
  fireEvent.doubleClick(child);
  await within(focus).findByText('nested.txt');
  expect(focus).toHaveAttribute('data-browser-path','D:/focus/child');
  expect(pathChange).toHaveBeenLastCalledWith('D:/focus/child');
  fireEvent.click(within(focus).getByRole('button',{name:'网格'}));
  expect(focus.querySelector('.fl-fb-grid[data-view="grid"]')).toBeTruthy();
  fireEvent.click(await within(focus).findByText('nested.txt'));
  fireEvent.click(within(focus).getByRole('button',{name:/^复制$/}));
  await waitFor(()=>expect(copy).toHaveBeenCalledWith({paths:['D:/focus/child/nested.txt'],mode:'copy'}));
  expect(await within(main).findByText('已复制 1 项')).toBeTruthy();
  fireEvent.click(within(focus).getByLabelText('展开预览面板'));
  expect(within(focus).getByRole('complementary',{name:'预览与属性'})).toBeTruthy();
  const reference=within(focus).getByTestId('browser-add-folder-reference');
  fireEvent.click(reference);
  await waitFor(()=>expect(add).toHaveBeenCalledWith('D:/focus/child'));
  fireEvent.click(within(focus).getByLabelText('上级文件夹'));
  await within(focus).findByText('focus.txt');
  expect(within(focus).getByRole('button',{name:/^复制$/})).toBeDisabled();
  fireEvent.click(within(focus).getByLabelText('新建标签页'));
  expect(within(focus).getAllByRole('tab')).toHaveLength(2);
  expect(within(main).getAllByRole('tab')).toHaveLength(1);
  expect(main).toHaveAttribute('data-browser-path','D:/normal');
  expect(localStorage.getItem(BROWSER_WORKSPACE_STORAGE_KEY)).toBe(persisted);
  expect(k.ui.getSnapshot().settings.find(s=>s.id==='browser')).toBe(mainSettings);
  expect(k.state.getState()).toBe(canvas);
  view.rerender(renderHost(false));
  expect(view.queryByTestId('focused-folder-browser')).toBeNull();
  expect(localStorage.getItem(BROWSER_WORKSPACE_STORAGE_KEY)).toBe(persisted);
  expect(k.ui.getSnapshot().settings.find(s=>s.id==='browser')).toBe(mainSettings);
});

function ReverseLink(){
  const open=useOpenFolderInBrowser();
  return <button disabled={!open} onClick={()=>open?.('E:/reference')}>在浏览中查看</button>;
}
it('the reverse link uses new-tab navigation in the real browser, preserves old tabs and leaves focused browser untouched',async()=>{
  const k=await boot();
  let before=createInitialWorkspaceState('D:/normal');before=addTabToPane(before,'right','D:/normal');
  before={...before,activePane:'right',layoutMode:'columns'};
  saveBrowserWorkspaceState(before);
  function Harness(){
    const [request,setRequest]=useState<{path:string;nonce:number;newTab?:boolean}|null>(null);
    const seq=useRef(0);
    return <FileOperationsScope kernel={k}>
      <BrowserWorkspace kernel={k} externalPathRequest={request}/>
      <FocusedFolderBrowserProvider kernel={k} onOpenBrowsePath={(path,newTab)=>{
        if(path)setRequest({path,newTab,nonce:++seq.current});
      }}>
        <FocusedFolderBrowser initialPath="D:/focus"/>
        <ReverseLink/>
      </FocusedFolderBrowserProvider>
    </FileOperationsScope>;
  }
  const view=render(<Harness/>);
  const main=view.getByTestId('browser-workspace'),focus=view.getByTestId('focused-folder-browser');
  expect(within(main).getByTestId('bw-miller-columns')).toBeTruthy();
  const oldCanvas=k.state.getState();
  fireEvent.click(view.getByRole('button',{name:'在浏览中查看'}));
  await waitFor(()=>expect(main).toHaveAttribute('data-browser-path','E:/reference'));
  const right=within(main).getByTestId('bw-pane-right');
  await within(right).findByText('external.txt');
  expect(within(right).getAllByRole('tab')).toHaveLength(before.panes.right.tabs.length+1);
  const after=loadBrowserWorkspaceState();
  expect(after.panes.left.tabs.map(t=>t.path)).toEqual(before.panes.left.tabs.map(t=>t.path));
  expect(after.panes.right.tabs.slice(0,-1).map(t=>t.path)).toEqual(before.panes.right.tabs.map(t=>t.path));
  expect(getActiveTab(after.panes.right).path).toBe('E:/reference');
  expect(focus).toHaveAttribute('data-browser-path','D:/focus');
  expect(k.state.getState()).toBe(oldCanvas);
});

it('branches a focused folder file using its original disk path',async()=>{
  const k=await boot();
  const branch=vi.fn().mockResolvedValue({changed:true,text:'focus_v001.txt'});
  k.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS,branch);
  const view=render(<FileOperationsScope kernel={k}>
    <FocusedFolderBrowserProvider kernel={k}><FocusedFolderBrowser initialPath="D:/focus"/></FocusedFolderBrowserProvider>
  </FileOperationsScope>);
  fireEvent.contextMenu(await view.findByText('focus.txt'));
  fireEvent.click(await view.findByRole('menuitem',{name:'复制创建分支'}));
  await waitFor(()=>expect(branch).toHaveBeenCalledWith({op:'branchFile',paths:['D:/focus/focus.txt']}));
});

it('normal and focused browser single-file QuickLook goes through the system command; controls, multi, directory and repeat do not',async()=>{
  const k=await boot();
  const normal=createInitialWorkspaceState('D:/normal');normal.layoutMode='single';saveBrowserWorkspaceState(normal);
  const system=vi.fn().mockResolvedValue({sent:true}),internal=vi.fn().mockResolvedValue({opened:true,windowLabel:'internal'});
  k.bridge.setMockHandler(IPC_COMMANDS.HOST_SYSTEM_QUICKLOOK,system);
  k.bridge.setMockHandler(IPC_COMMANDS.HOST_OPEN_QUICKLOOK,internal);
  const view=render(<FileOperationsScope kernel={k}>
    <BrowserWorkspace kernel={k}/>
    <FocusedFolderBrowserProvider kernel={k}><FocusedFolderBrowser initialPath="D:/focus"/></FocusedFolderBrowserProvider>
  </FileOperationsScope>);
  const main=view.getByTestId('browser-workspace'),focus=view.getByTestId('focused-folder-browser');
  const normalFile=await within(main).findByText('normal.txt');
  fireEvent.click(normalFile);
  fireEvent.keyDown(main.querySelector('.fl-fb-scroll')!,{key:' '});
  await waitFor(()=>expect(system).toHaveBeenCalledExactlyOnceWith({path:'D:/normal/normal.txt'}));
  const folder=await within(focus).findByText('child'),file=within(focus).getByText('focus.txt');
  const pane=focus.querySelector('.fl-fb-scroll')!;
  fireEvent.click(folder);fireEvent.keyDown(pane,{key:' '});
  fireEvent.click(file,{ctrlKey:true});fireEvent.keyDown(pane,{key:' '});
  expect(system).toHaveBeenCalledTimes(1);
  fireEvent.click(file);
  fireEvent.keyDown(pane,{key:' ',repeat:true});
  fireEvent.keyDown(pane,{key:' ',ctrlKey:true});
  fireEvent.keyDown(pane,{key:' ',shiftKey:true});
  fireEvent.keyDown(within(focus).getByRole('searchbox'),{key:' '});
  fireEvent.keyDown(within(focus).getByRole('button',{name:'新建文件夹'}),{key:' '});
  expect(system).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(pane,{key:' '});
  await waitFor(()=>expect(system).toHaveBeenCalledTimes(2));
  expect(system).toHaveBeenLastCalledWith({path:'D:/focus/focus.txt'});
  fireEvent.contextMenu(file);
  const preview=await view.findByRole('menuitem',{name:/快速预览/});
  fireEvent.click(preview);
  await waitFor(()=>expect(system).toHaveBeenCalledTimes(3));
  expect(system).toHaveBeenLastCalledWith({path:'D:/focus/focus.txt'});
  expect(internal).not.toHaveBeenCalled();
});
