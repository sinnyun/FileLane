import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import { createInitialWorkspaceState, saveBrowserWorkspaceState } from '../browser-workspace/logic/store';
import { FrontendKernel } from '../kernel/kernel';

it('applies external file saves, creation, rename and delete in Browse without project or F5',async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({loadConfig:false});
  const root='D:/external', state=createInitialWorkspaceState(root);
  state.layoutMode='single'; saveBrowserWorkspaceState(state);
  const entry=(name:string):IndexedEntrySummary=>({id:name,name,path:root+'/'+name,kind:'file',size:1,mtimeMs:1,mimeType:null});
  const start=entry('before.txt'), other=entry('new.txt'), renamed=entry('renamed.txt');
  const list=vi.fn(async({parentPath}:{parentPath:string})=>({
    entries:[start],parentPath,totalCount:1,directFolderCount:0,directFileCount:1,totalRecursiveCount:1,
  }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,list);
  const watch=vi.fn(async({rootPath}:{rootPath:string})=>({watching:true,rootPath}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WATCH_DIRECTORY,watch);
  const emit=(k:'modified'|'removed',e:IndexedEntrySummary)=>act(()=>{
    kernel.ctx.emit('fs:items-changed',{rootPath:root,rescanRequired:false,changes:[{kind:k,path:e.path,entry:k==='removed'?null:e}]});
  });
  try{
    render(<BrowserWorkspace kernel={kernel}/>);
    const pane=within(await screen.findByTestId('bw-pane-left'));
    expect(await pane.findByText(start.name)).toBeInTheDocument();
    expect(watch).toHaveBeenCalledWith({rootPath:root,recursive:false});
    const before=list.mock.calls.length;
    emit('modified',other); expect(await pane.findByText(other.name)).toBeInTheDocument();
    emit('modified',{...other,size:200,mtimeMs:2});
    emit('removed',other); emit('modified',renamed);
    expect(await pane.findByText(renamed.name)).toBeInTheDocument();
    expect(pane.queryByText(other.name)).toBeNull();
    emit('removed',start); expect(pane.queryByText(start.name)).toBeNull();
    expect(list).toHaveBeenCalledTimes(before);
  }finally{ cleanup();localStorage.clear();await kernel.dispose(); }
});

it('watches visible Miller columns nonrecursively; editing one column does not reread its ancestors',async () => {
  const kernel = new FrontendKernel(); await kernel.boot({loadConfig:false});
  const state=createInitialWorkspaceState('D:/external/sub');
  state.layoutMode='columns'; saveBrowserWorkspaceState(state);
  const key=(path:string)=>path.replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
  let label='old.txt';
  const list=vi.fn(async({parentPath}:{parentPath:string})=>{
    const path=key(parentPath);
    const name=path==='d:'?'external':path==='d:/external'?'sub':label;
    const entries:IndexedEntrySummary[]=[{id:path+'/'+name,name,path:path+'/'+name,kind:name===label?'file':'folder',size:0,mtimeMs:1,mimeType:null}];
    return {entries,parentPath,totalCount:1,directFolderCount:0,directFileCount:1,totalRecursiveCount:1};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,list);
  const watch=vi.fn(async({rootPath}:{rootPath:string})=>({watching:true,rootPath}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WATCH_DIRECTORY,watch);
  try {
    render(<BrowserWorkspace kernel={kernel}/>);
    const columns=within(await screen.findByTestId('bw-miller-columns'));
    expect(await columns.findByText('old.txt')).toBeInTheDocument();
    expect(watch.mock.calls.map(([args])=>key(args.rootPath))).toEqual(['d:','d:/external','d:/external/sub']);
    const prev=list.mock.calls.length;
    label='changed.txt';
    act(()=>kernel.ctx.emit('fs:items-changed',{rootPath:'D:/external/sub',rescanRequired:false,
      changes:[{kind:'removed',entry:null,path:'D:/external/sub/old.txt'}]}));
    expect(await columns.findByText(label)).toBeInTheDocument();
    expect(list.mock.calls.slice(prev).map(([args])=>key(args.parentPath))).toEqual(['d:/external/sub']);
  } finally { cleanup();localStorage.clear();await kernel.dispose(); }
});

it('keeps already loaded pages across an overflow or an unknown change in a partial directory',async()=>{
  const kernel=new FrontendKernel(); await kernel.boot({loadConfig:false});
  const root='D:/paged', state=createInitialWorkspaceState(root); state.layoutMode='single';saveBrowserWorkspaceState(state);
  const make=(i:number):IndexedEntrySummary=>({id:String(i),name:i+'.txt',path:root+'/'+i+'.txt',kind:'file',size:1,mtimeMs:1,mimeType:null});
  const files=Array.from({length:1200},(_,i)=>make(i));
  const list=vi.fn(async({parentPath,offset=0,limit=500}:{parentPath:string;offset?:number;limit?:number})=>({
    parentPath,entries:files.slice(offset,offset+limit),totalCount:files.length,directFolderCount:0,directFileCount:files.length,totalRecursiveCount:files.length,
  }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,list);
  try{
    render(<BrowserWorkspace kernel={kernel}/>);
    const pane=within(await screen.findByTestId('bw-pane-left'));
    fireEvent.click(await pane.findByRole('button',{name:/500\/1200/}));
    expect(await pane.findByRole('button',{name:/1000\/1200/})).toBeInTheDocument();
    const before=list.mock.calls.length;
    const introduced=make(files.length);files.push(introduced);
    act(()=>kernel.ctx.emit('fs:items-changed',{rootPath:root,rescanRequired:false,changes:[{path:introduced.path,entry:introduced,kind:'modified'}]}));
    expect(await pane.findByRole('button',{name:/1000\/1201/})).toBeInTheDocument();
    expect(list.mock.calls.slice(before).map(([r])=>r.offset)).toEqual([0,500]);
    files.pop();
    act(()=>kernel.ctx.emit('fs:items-changed',{rootPath:root,rescanRequired:true,changes:[]}));
    expect(await pane.findByRole('button',{name:/1000\/1200/})).toBeInTheDocument();
    expect(list.mock.calls.slice(before).map(([r])=>r.offset)).toEqual([0,500,0,500]);
  }finally{cleanup();localStorage.clear();await kernel.dispose();}
});
