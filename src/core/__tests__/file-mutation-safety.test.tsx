import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_COMMANDS, type DiskChange } from '@shared/protocol';
import type { IndexedEntrySummary } from '@shared/domain';
import { FrontendKernel } from '../kernel/kernel';
import type { FileBrowserItem } from '../file-browser';
import { useOperations } from '../file-tools/useFileOperations';
import { confirmMove } from '../services/filePreferences';

const root = 'D:/synthetic/parent/source';
const parent = 'D:/synthetic/parent';
const folder: FileBrowserItem = { id: root, path: root, name:'source', isDir:true, ext:'', category:'folder', size:0, mtimeMs:1 };
const names = ['01.txt', '02.txt', '03.txt'];
const item = (name:string): IndexedEntrySummary => ({
  id: root+'/'+name, name, path:root+'/'+name, kind:'file', size:3, mtimeMs:1, mimeType:null,
});
const kernels: FrontendKernel[] = [];
function harness(initial:string[]=names) {
  const kernel=new FrontendKernel(); kernels.push(kernel);
  const left=new Set(initial);
  const moved:DiskChange[]=[];
  const list=vi.fn(async({parentPath,offset=0,limit=500}:{parentPath:string;offset?:number;limit?:number})=>{
    const all=Array.from(left).map(item);
    return {parentPath,entries:all.slice(offset,offset+limit),totalCount:all.length,
      directFolderCount:0,directFileCount:all.length,totalRecursiveCount:all.length};
  });
  const removeTree=vi.fn(async({paths,permanent=false}:{paths:string[];permanent?:boolean})=>({deleted:true,paths,permanent}));
  const removeEmpty=vi.fn(async({path}:{path:string})=>{
    if (left.size) throw new Error('synthetic directory still contains files');
    return {removed:true,path};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_REMOVE_EMPTY_DIR,removeEmpty);
  const transfer=vi.fn(async({sourcePath,targetDir}:{sourcePath:string;targetDir:string})=>{
    const name=sourcePath.split('/').pop()!;
    if(!left.delete(name)) throw new Error('missing fake source');
    const output = targetDir+'/'+name;
    moved.push({from:sourcePath,to:output});
    return {moved:true,simulated:false,oldPath:sourcePath,newPath:output};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,list);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_DELETE_ENTRY,removeTree);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_MOVE_ENTRY,transfer);
  const {result}=renderHook(()=>useOperations(kernel));
  return {kernel,result,left,moved,list,removeTree,removeEmpty,transfer};
}
afterEach(async()=>{
  cleanup();confirmMove.reset();vi.restoreAllMocks();
  await Promise.all(kernels.splice(0).map(kernel=>kernel.dispose()));
});
describe('user file action safety (mock bridge, not Windows shell evidence)',()=>{
  it('cancelled extraction leaves every source child and never submits a recursive disposal',async()=>{
    const {result,left,transfer,removeTree}=harness();confirmMove.change(true);
    vi.spyOn(window,'confirm').mockReturnValue(false);
    await act(async()=>{await result.current.actions.handleUnwrapFolder(folder)});
    expect(Array.from(left)).toEqual(names);
    expect(transfer).not.toHaveBeenCalled();
    expect(removeTree).not.toHaveBeenCalled();
  });
  it('a failed individual move never discards the source directory with the remaining file',async()=>{
    const {result,left,transfer,removeTree}=harness(); confirmMove.change(false);
    transfer.mockRejectedValueOnce(new Error('synthetic busy file'));
    await act(async()=>{await result.current.actions.handleUnwrapFolder(folder)});
    expect(left.has(names[0]!)).toBe(true);
    expect(removeTree).not.toHaveBeenCalled();
  });
  it('an incomplete second page cannot cause deletion of unprocessed entries',async()=>{
    const all=Array.from({length:507},(_,i)=>'item-'+i+'.txt');
    const {result,left,removeTree,removeEmpty}=harness(all);confirmMove.change(false);
    await act(async()=>{await result.current.actions.handleUnwrapFolder(folder)});
    // Pagination must move every originally listed child; no ordinary recursive disposal.
    expect(left.size).toBe(0);
    expect(removeTree).not.toHaveBeenCalled();expect(removeEmpty).toHaveBeenCalledWith({path:root});
  });
  it('a new arrival between the final scan and disposal is never recursively deleted',async()=>{
    const {result,left,removeTree,removeEmpty}=harness();confirmMove.change(false);
    removeEmpty.mockImplementationOnce(async()=>{
      left.add('arrived-after-final-list.txt');
      throw new Error('atomic remove_dir refuses new child');

    });
    await act(async()=>{await result.current.actions.handleUnwrapFolder(folder)});
    expect(removeTree).not.toHaveBeenCalled();expect(removeEmpty).toHaveBeenCalledWith({path:root});
    expect(left.has('arrived-after-final-list.txt')).toBe(true);
  });
  it('queued native extraction waits for its own transfer to finish before removing the empty directory',async()=>{
    const {kernel,result,left,removeTree,removeEmpty}=harness(['one.txt']);confirmMove.change(false);
    vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
    vi.spyOn(window.navigator,'platform','get').mockReturnValue('Win32');
    const hold=()=>{let go!:()=>void;const pending=new Promise<void>(r=>{go=r});return {pending,go}};
    const first=hold(),started=hold(),second=hold(),secondStarted=hold();
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS,async req=>{
      if(req.op!=='transfer')return {};
      const f=req.paths![0]!;
      if(req.mode==='copy'){started.go();await first.pending;return {changed:true,newPath:parent+'/dummy.txt'};}
      secondStarted.go();await second.pending;
      left.delete('one.txt');return {changed:true,newPath:parent+'/one.txt',changes:[{from:f,to:parent+'/one.txt'}]};
    });
    await act(async()=>{
      const running=result.current.actions.handleTransferPaths([root+'/dummy.txt'],parent,'copy');
      await started.pending;
      const extraction=result.current.actions.handleUnwrapFolder(folder);
      await new Promise(r=>setTimeout(r,15));
      expect(removeEmpty).not.toHaveBeenCalled();
      first.go();await running;await secondStarted.pending;
      expect(removeEmpty).not.toHaveBeenCalled();
      second.go();await extraction;
    });
    expect(removeEmpty).toHaveBeenCalledExactlyOnceWith({path:root});
    expect(removeTree).not.toHaveBeenCalled();
  });
  it('multi-move undo retries only unreverted entries after a partial error',async()=>{
    const {kernel,result}=harness();confirmMove.change(false);
    const to=parent+'/target', originals=names.map(n=>root+'/'+n);
    const files=new Set(originals); let fail=true;
    const transfer=vi.fn(async({sourcePath,targetDir}:{sourcePath:string;targetDir:string})=>{
      const name=sourcePath.replaceAll('\\','/').split('/').pop()!;
      const clean=(s:string)=>s.replaceAll('\\','/');
      const dst=clean(targetDir)+'/'+name;
      if(clean(targetDir)===root && name===names[1] && fail)throw new Error('busy');
      if(!files.delete(clean(sourcePath)) || files.has(dst)) throw new Error('duplicate or missing mock file');
      files.add(dst);return {moved:true,simulated:false,oldPath:sourcePath,newPath:dst};
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_MOVE_ENTRY,transfer);
    await act(async()=>{await result.current.actions.handleTransferPaths(originals,to,'move')});
    expect(Array.from(files).sort()).toEqual(names.map(n=>to+'/'+n).sort());
    await act(async()=>{await result.current.actions.handleUndo()});
    expect(files.has(root+'/'+names[2])).toBe(true);expect(files.has(to+'/'+names[1])).toBe(true);
    expect(result.current.actions.canUndo).toBe(true);
    transfer.mockClear();fail=false;
    await act(async()=>{await result.current.actions.handleUndo()});
    expect(Array.from(files).sort()).toEqual(originals.sort());
    expect(transfer.mock.calls.map(([r])=>r.sourcePath)).not.toContain(to+'/'+names[2]);
    expect(result.current.actions.canUndo).toBe(false);
  });
  it('Undo of creating a directory does not recycle files added later; can retry once empty',async()=>{
    const {kernel,result,left,removeTree,removeEmpty}=harness([]);
    const newDir=root+'/新增';
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_CREATE_DIR,async()=>({created:true,path:newDir}));
    act(()=>result.current.actions.createFolder(root));
    await act(async()=>{await result.current.submit()});
    left.add('external-file.txt');
    await act(async()=>{await result.current.actions.handleUndo()});
    expect(removeTree).not.toHaveBeenCalled();
    expect(removeEmpty).toHaveBeenCalledWith({path:newDir});
    expect(left.has('external-file.txt')).toBe(true);
    expect(result.current.actions.canUndo).toBe(true);
    left.clear();
    await act(async()=>{await result.current.actions.handleUndo()});
    expect(removeEmpty).toHaveBeenCalledTimes(2);expect(result.current.actions.canUndo).toBe(false);
  });
  it('keeps a failed rename Undo available for retry and only removes its entry after success',async()=>{
    const {result,kernel}=harness();
    const p=parent+'/before.txt', renamed=parent+'/after.txt';
    let actual=p, blockUndo=true;
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_RENAME_ENTRY,async({sourcePath,newName})=>{
      if(sourcePath!==actual || (newName==='before.txt' && blockUndo)) throw new Error('synthetic conflict');
      actual=parent+'/'+newName;
      return {renamed:true,oldPath:sourcePath,newPath:actual};
    });
    await act(async()=>{await result.current.actions.handleRenameItem({...folder,id:p,path:p,name:'before.txt',isDir:false,ext:'txt'},'after.txt')});
    expect(actual).toBe(renamed);
    await act(async()=>{await result.current.actions.handleUndo()});
    expect(actual).toBe(renamed);expect(result.current.actions.canUndo).toBe(true);
    blockUndo=false;
    await act(async()=>{await result.current.actions.handleUndo()});
    expect(actual).toBe(p);expect(result.current.actions.canUndo).toBe(false);
  });
});
