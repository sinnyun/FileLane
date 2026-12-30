import type { Context } from 'cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_COMMANDS } from '@shared/protocol';
import { collectExternalShelfPaths, collectReferenceItems, collectionTarget, validShelfPath } from '../collectionDrop';
import { addToShelf, clearShelf, getShelfItems, isShelfOpen, setShelfOpen } from '../shelf';

const item=(path:string,name:string,kind='file')=>({path,name,kind,size:81,mtimeMs:100,mimeType:null,id:path});
const entry=(path:string,name:string,isDir=false)=>({path,name,isDir});
function fixture(){
  const invoke=vi.fn();const emit=vi.fn();const toast=vi.fn();
  return {invoke,emit,toast,ctx:{bridge:{invoke},emit,ui:{pushToast:toast}} as unknown as Context};
}
afterEach(()=>{clearShelf();setShelfOpen(false);document.body.innerHTML='';});

describe('shared collection drop routes',()=>{
  it('routes a real browser or canvas reference without copying into the public archive, deduplicates and records metadata',()=>{
    const {ctx,emit,toast}=fixture();
    document.body.innerHTML='<div data-drop-archive><div data-drop-shelf><span id="hit"></span></div></div>';
    const target=collectionTarget(document.querySelector('#hit'))!;
    expect(target.kind).toBe('shelf');
    const card={...entry('C:/temp/中文.jpg','中文.jpg'),size:81,mtimeMs:99,raw:{big:'not persisted'}};
    collectReferenceItems(ctx,target,[card,entry('C:/temp/folder','folder',true)],'project');
    collectReferenceItems(ctx,target,[entry('c:\\temp\\中文.jpg','中文.jpg')],'browse');
    expect(isShelfOpen()).toBe(true);
    expect(getShelfItems()).toEqual([
      {path:'C:/temp/中文.jpg',name:'中文.jpg',isDir:false,size:81,mtimeMs:99,source:'project'},
      {path:'C:/temp/folder',name:'folder',isDir:true,source:'project'},
    ]);
    expect(emit).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith('所选文件已在收集篮中','info');
    collectReferenceItems(ctx,target,[entry('virtual/placeholder','placeholder')],'project');
    expect(getShelfItems()).toHaveLength(2);
  });

  it('does not change existing public archive routing',()=>{
    const {ctx,emit}=fixture();
    document.body.innerHTML='<div data-drop-archive data-group="宣传" data-tag="活动"><span id="hit"></span></div>';
    collectReferenceItems(ctx,collectionTarget(document.querySelector('#hit'))!,[entry('D:/poster.jpg','poster.jpg')],'browse');
    expect(emit).toHaveBeenCalledWith('archive:collect',{paths:['D:/poster.jpg'],group:'宣传',tag:'活动'});
    expect(getShelfItems()).toHaveLength(0);
  });

  it('validates a native batch by parent folders, pages metadata, supports dotted folders and rejects missing paths',async()=>{
    const {ctx,invoke}=fixture();
    addToShelf([{...entry('C:/source/old.png','old.png'),source:'browse'}]);
    invoke.mockImplementation((command,req)=>{
      expect(command).toBe(IPC_COMMANDS.FS_LIST_CHILDREN);
      expect(req.includeHidden).toBe(true);
      if(req.parentPath.toLowerCase().includes('locked'))throw new Error('access denied');
      if(req.offset===0)return {entries:[item('C:/source/a.txt','a.txt')], totalCount:2};
      return {entries:[item('C:/source/images.v1','images.v1','folder')],totalCount:2};
    });
    const output=await collectExternalShelfPaths(ctx,
      ['C:/source/a.txt','C:/source/images.v1','c:\\source\\a.txt','C:/source/missing','C:/source/OLD.PNG','C:/locked/doc.txt','virtual/bad']);
    expect(output.added).toBe(2);
    expect(output.unavailable).toBe(3);
    expect(getShelfItems()).toHaveLength(3);
    expect(getShelfItems().find(i=>i.name==='images.v1')?.isDir).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(validShelfPath('C:/source/../x')).toBe(false);
  });
});
