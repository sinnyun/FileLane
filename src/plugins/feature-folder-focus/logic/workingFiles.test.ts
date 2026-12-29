import {expect,it} from 'vitest';
import {effectiveFocusHeight,preferredFocusHeight,clampFocusHeight,getWorkingToggleSize,markWorkingFile,unmarkWorkingFile,readWorkingFiles} from './workingFiles';
import type {CanvasItem} from '@shared/domain';
const item=(id:string,path:string,metadata:CanvasItem['metadata']={}):CanvasItem=>({
 id,title:id,kind:'file',sourcePath:path,metadata,archiveSource:null,mimeType:null,
 position:{x:0,y:0},size:{width:340,height:280},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0'});
it('migrates an old width only as a bounded fallback, never writes the old field',()=>{
 const meta={workingWidth:204,workingOpen:true};
 expect(preferredFocusHeight(meta)).toBe(153);expect(meta).toEqual({workingWidth:204,workingOpen:true});
 expect(preferredFocusHeight({...meta,workingHeight:236})).toBe(236);
 expect(clampFocusHeight(-20)).toBe(80);expect(clampFocusHeight(1000)).toBe(420);
 expect(effectiveFocusHeight(236,230)).toBe(128);expect(effectiveFocusHeight(200,100)).toBe(56);
});
it('opens without changing existing width or normal size and does not shrink the node on collapse',()=>{
 expect(getWorkingToggleSize({width:340,height:280},true)).toEqual({width:340,height:280});
 expect(getWorkingToggleSize({width:340,height:280},false)).toEqual({width:340,height:280});
 expect(getWorkingToggleSize({width:340,height:120},true)).toEqual({width:340,height:220});
});
it('returns a focus file by exact path regardless of case or alias ID, not by name; no disk action',()=>{
 const f=item('A','C:/A/x.jpg',{}),a=item('a','C:/A/one.jpg'),b=item('b','C:/B/one.jpg');
 Object.assign(f.metadata,markWorkingFile(f,b));Object.assign(f.metadata,markWorkingFile(f,a));
 Object.assign(f.metadata,unmarkWorkingFile(f,item('different','c:/a/ONE.jpg')));
 expect(readWorkingFiles(f.metadata.workingFiles).map(e=>e.path)).toEqual(['C:/B/one.jpg']);
 expect(f.metadata.workingOpen).toBe(true);
});

