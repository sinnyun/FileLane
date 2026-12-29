import { describe, expect, it } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { createLayout, decodeLayout, expandChild, insertPane, layoutFrames, removePane, setPaneView, type WorkbenchLayout } from './layout';
import { rebaseWorkbenchPaths } from './sourcePaths';
import { folderPathKey } from './layoutModel';

const folder=(id:string,path:string):CanvasItem=>({
  id,kind:'folder',title:id,sourcePath:path,archiveSource:null,mimeType:null,
  position:{x:0,y:0},size:{width:320,height:210},rotation:0,zIndex:1,parentGroupId:null,
  displayUrl:null,loadedLod:'lod0',metadata:{},
});
const pane=(id:string,path:string)=>({kind:'folder' as const,id,path});
const A=pane('A','F:/project/A'),B=pane('B','F:/project/B'),C=pane('C','E:/external/C');
const H=pane('H','F:/project/A/history'),G=pane('G','F:/project/A/history/2025');
function base(){
  const a=insertPane(createLayout(1440,960),A,{kind:'empty'});
  const b=insertPane(a,B,{kind:'pane',paneId:'A',side:'right'});
  return insertPane(b,C,{kind:'outer',side:'right'});
}
function nested(){
  const h=expandChild(base(),'A',H,'bottom');
  return expandChild(h,'H',G,'bottom');
}
const find=(layout:WorkbenchLayout,id:string)=>layoutFrames(layout).panes.find(f=>f.pane.id===id)!;
const paths=(layout:WorkbenchLayout)=>Object.fromEntries(layoutFrames(layout).panes.map(f=>[f.pane.id,[f.pane.path,f.parentId]]));
function items(layout:WorkbenchLayout,...extras:CanvasItem[]){
  return new Map([...layoutFrames(layout).panes.map(f=>folder(f.pane.id,f.pane.path)),...extras].map(i=>[i.id,i]));
}
/** Mirrors the core's simultaneous, longest-prefix confirmed operation mapping. */
function mapping(changes:Record<string,string>){
  const entries=Object.entries(changes).sort((a,b)=>b[0].length-a[0].length);
  return (path:string)=>{
    for(const [from,to] of entries){
      const key=folderPathKey(path),old=folderPathKey(from);
      if(key===old||key.startsWith(old+'/'))return to?to+path.slice(old.length):'';
    }
    return path;
  };
}
function rewritten(before:Map<string,CanvasItem>,rewrite:(path:string)=>string){
  return new Map([...before].map(([id,item])=>{
    const to=rewrite(item.sourcePath!);
    return [id,{...item,sourcePath:to||item.sourcePath,metadata:{diskMissing:!to}}];
  }));
}
function rebase(layout:WorkbenchLayout,changes:Record<string,string>,closed:Record<string,string>={},extras:CanvasItem[]=[]){
  const old=items(layout,...extras), rewrite=mapping(changes);
  return rebaseWorkbenchPaths(layout,old,rewritten(old,rewrite),closed,rewrite);
}
function valid(layout:WorkbenchLayout){expect(decodeLayout(JSON.parse(JSON.stringify(layout)))).not.toBeNull();}

describe('confirmed directory hierarchy path synchronization',()=>{
  it('renames a whole directory and all nested paths while preserving geometry and view options',()=>{
    const old=setPaneView(nested(),'H',{scrollTop:175});
    const result=rebase(old,{'F:/project/A':'F:/project/Renamed'});
    expect(paths(result.layout)).toMatchObject({
      A:['F:/project/Renamed',null],H:['F:/project/Renamed/history','A'],
      G:['F:/project/Renamed/history/2025','H'],C:[C.path,null],
    });
    for(const id of Object.keys(paths(old)))expect(find(result.layout,id).rect).toEqual(find(old,id).rect);
    expect(find(result.layout,'H').pane.view?.scrollTop).toBe(175);
    expect(result.unresolved).toEqual([]);valid(result.layout);
  });

  it('reparents a moved nested subtree to its unique displayed direct parent without losing independent references',()=>{
    let old=setPaneView(nested(),'H',{scrollTop:50});
    old=insertPane(old,pane('H-independent',H.path),{kind:'outer',side:'right'});
    const result=rebase(old,{[H.path]:'F:/project/B/history'});
    expect(paths(result.layout)).toMatchObject({
      H:['F:/project/B/history','B'],G:['F:/project/B/history/2025','H'],
      'H-independent':['F:/project/B/history',null],A:[A.path,null],B:[B.path,null],C:[C.path,null],
    });
    expect(find(result.layout,'H').pane.view?.scrollTop).toBe(50);
    const c=find(old,'C').rect;
    expect(find(result.layout,'C').rect).toEqual({...c,x:c.x+320});
    expect(new Set(layoutFrames(result.layout).panes.map(f=>f.pane.id))).toEqual(new Set(layoutFrames(old).panes.map(f=>f.pane.id)));
    valid(result.layout);
  });

  it('promotes a nested directory to an independent root when the real direct parent is not displayed, even if a distant ancestor is',()=>{
    const old=nested();
    const out=rebase(old,{[H.path]:'E:/external/C/other/deep/history'}).layout;
    expect(paths(out)).toMatchObject({H:['E:/external/C/other/deep/history',null],G:['E:/external/C/other/deep/history/2025','H'],C:[C.path,null]});
    valid(out);
  });

  it('does not choose an arbitrary displayed duplicate parent from another root group',()=>{
    const old=insertPane(nested(),pane('B-copy',B.path),{kind:'outer',side:'bottom'});
    const next=rebase(old,{[H.path]:'F:/project/B/history'}).layout;
    expect(find(next,'H').parentId).toBeNull();
    expect(find(next,'G').parentId).toBe('H');
    valid(next);
  });

  it('updates collapsed child memory and hidden parentage for a real cross-folder move',()=>{
    const h=expandChild(base(),'A',H,'bottom');
    const closed=removePane(h,'H');
    const result=rebase(closed,{[H.path]:'F:/project/B/history'},{H:'A'},[folder('H',H.path)]);
    expect(result.closed).toEqual({H:'B'});
    expect(find(result.layout,'A').pane.collapsed?.some(e=>e.path===H.path)).toBe(false);
    expect(find(result.layout,'B').pane.collapsed).toEqual([{...find(closed,'A').pane.collapsed![0]!,path:'F:/project/B/history'}]);
    const opened=expandChild(result.layout,'B',pane('H','F:/project/B/history'));
    expect(find(opened,'H').parentId).toBe('B');
    valid(opened);
  });

  it('makes a confirmed moved collapsed orphan reachable and retains its still-closed children',()=>{
    const old=removePane(nested(),'H');
    const result=rebase(old,{[H.path]:'D:/new/location'},{H:'A',G:'H'},[folder('H',H.path),folder('G',G.path)]);
    expect(result.closed).toEqual({G:'H'});
    expect(paths(result.layout).H).toEqual(['D:/new/location',null]);
    const opened=expandChild(result.layout,'H',pane('G','D:/new/location/2025'));
    expect(find(opened,'G').parentId).toBe('H');
    valid(opened);
  });

  it('handles simultaneous mapped swap without cascading or dropping either reference',()=>{
    const old=expandChild(expandChild(base(),'A',H,'bottom'),'B',pane('K',B.path+'/draft'),'bottom');
    const result=rebase(old,{[H.path]:B.path+'/draft',[B.path+'/draft']:H.path});
    expect(paths(result.layout)).toMatchObject({H:[B.path+'/draft','B'],K:[H.path,'A']});
    expect(result.unresolved).toEqual([]);
    valid(result.layout);
  });

  it('preserves deleted/offline/unverified paths and never guesses from an item path change alone',()=>{
    const old=nested(),oldItems=items(old);
    expect(rebase(old,{[H.path]:''}).layout).toBe(old);
    const unverified=new Map(oldItems);
    unverified.set('H',{...unverified.get('H')!,sourcePath:B.path+'/history'});
    const result=rebaseWorkbenchPaths(old,oldItems,unverified,{},p=>p);
    expect(result.layout).toBe(old);
    expect(paths(result.layout).H).toEqual([H.path,'A']);
    expect(rebaseWorkbenchPaths(old,oldItems,new Map(),{},p=>p).layout).toBe(old);
  });
});
