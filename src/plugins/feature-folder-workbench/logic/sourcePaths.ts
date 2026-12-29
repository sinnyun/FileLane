import type { CanvasItem } from '@shared/domain';
import {
  decodeLayout, expandChild, insertPane, layoutFrames, removePane,
  type FolderPane, type PaneFrame, type WorkbenchLayout, type WorkbenchTree,
} from './layout';
import { directChild, folderPathKey, type CollapsedChild } from './layoutModel';

export type ConfirmedPathRewrite = (path: string) => string;
export interface WorkbenchPathRebase {
  readonly layout: WorkbenchLayout;
  readonly closed: Record<string, string>;
  /** Confirmed paths could not be fitted without losing a view: leave last valid layout intact. */
  readonly unresolved: readonly string[];
}
type Items = ReadonlyMap<string, CanvasItem>;
const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const samePath = (a: string, b: string) => folderPathKey(a) === folderPathKey(b);
const depthOfPath = (path: string) => folderPathKey(path).split('/').length;
const folderPath = (item?: CanvasItem) => item?.kind === 'folder' && item.sourcePath ? item.sourcePath : undefined;

function confirmedPath(path: string, id: string, before: Items, after: Items, rewrite: ConfirmedPathRewrite): string {
  const mapped = rewrite(path);
  if (mapped && mapped !== path) return mapped;
  // Older saved layouts may disagree with their item reference. An operation on
  // that exact stable item can confirm its new path; the discrepancy alone cannot.
  const old = folderPath(before.get(id));
  const next = folderPath(after.get(id));
  if (old && next) {
    const verified = rewrite(old);
    if (verified && verified !== old && samePath(verified, next)) return next;
  }
  // Deleted/missing paths are retained: no inferred destination or file operation.
  return path;
}

function rootOf(frame: PaneFrame, frames: ReadonlyMap<string, PaneFrame>): string {
  let current = frame;
  while (current.parentId) {
    const parent = frames.get(current.parentId);
    if (!parent) break;
    current = parent;
  }
  return current.pane.id;
}
function withoutDuplicates(values: readonly CollapsedChild[]): CollapsedChild[] {
  return values.filter((entry, i) => values.findIndex(other => samePath(entry.path, other.path)) === i).slice(-128);
}
function appendRoot(layout: WorkbenchLayout, pane: FolderPane): WorkbenchLayout {
  if (!layout.root) return insertPane(layout, pane, {kind:'empty'});
  for (const side of ['right','bottom'] as const) {
    const next = insertPane(layout, pane, {kind:'outer',side});
    if (next !== layout) return next;
  }
  // At the extent limit a local split can sometimes be made without growing.
  for (const frame of layoutFrames(layout).panes.filter(f=>f.parentId===null)) {
    for (const side of ['right','bottom'] as const) {
      const next = insertPane(layout,pane,{kind:'pane',paneId:frame.pane.id,side});
      if(next!==layout)return next;
    }
  }
  return layout;
}

/**
 * Reconcile a workspace layout with a confirmed old->new disk mapping. Existing
 * root references remain independent; moved nested references attach only to an
 * unambiguous, displayed *direct* directory parent. Otherwise the reference
 * becomes an independent root, with its valid child subtree and state intact.
 *
 * No file operations, no name/mtime guesses and no reference removal. An
 * unknown external change leaves the mapping unchanged; deletions preserve the
 * old path. If a topology edit cannot fit the model, preserve the last valid
 * layout and report unresolved IDs instead of dropping a folder.
 */
export function rebaseWorkbenchPaths(
  layout: WorkbenchLayout, before: Items, after: Items, closed: Record<string,string>,
  rewrite: ConfirmedPathRewrite,
): WorkbenchPathRebase {
  if(!layout.root)return {layout,closed,unresolved:[]};
  const original=layoutFrames(layout).panes;
  const frames=new Map(original.map(frame=>[frame.pane.id,frame]));
  const paths=new Map(original.map(frame=>[frame.pane.id,
    confirmedPath(frame.pane.path,frame.pane.id,before,after,rewrite)]));
  const hiddenPaths=new Map<string,string>();
  const hiddenOriginal=new Map<string,string>();
  for(const id of Object.keys(closed)){
    if(frames.has(id))continue;
    const path=folderPath(before.get(id))??folderPath(after.get(id));
    if(!path)continue;
    hiddenOriginal.set(id,path);
    hiddenPaths.set(id,confirmedPath(path,id,before,after,rewrite));
  }

  const desiredParent=new Map<string,string|null>();
  const usedChildren=new Set<string>();
  const key=(parent:string,path:string)=>JSON.stringify([parent,folderPathKey(path)]);
  const ordered=[...original].sort((a,b)=>compareId(a.pane.id,b.pane.id));
  // Give already-valid direct relationships first claim on a local child path.
  // Multiple independent root copies of that path are deliberately legal.
  for(const frame of ordered){
    const id=frame.pane.id, parent=frame.parentId;
    if(parent===null){desiredParent.set(id,null);continue;}
    const path=paths.get(id)!,parentPath=paths.get(parent);
    if(parentPath&&directChild(parentPath,path)&&!usedChildren.has(key(parent,path))){
      desiredParent.set(id,parent);usedChildren.add(key(parent,path));
    }
  }
  for(const frame of ordered){
    const id=frame.pane.id;
    if(desiredParent.has(id))continue;
    const path=paths.get(id)!;
    const candidates=ordered.filter(candidate=>candidate.pane.id!==id&&directChild(paths.get(candidate.pane.id)!,path));
    const local=candidates.filter(candidate=>rootOf(candidate,frames)===rootOf(frame,frames));
    // Prefer the already displayed hierarchy of the original work group only
    // when it supplies exactly one real direct parent. No arbitrary duplicate.
    const target=candidates.length===1?candidates[0]:local.length===1?local[0]:undefined;
    const parent=target&&!usedChildren.has(key(target.pane.id,path))?target.pane.id:null;
    if(parent)usedChildren.add(key(parent,path));
    desiredParent.set(id,parent);
  }

  const nextClosed=new Map(Object.entries(closed));
  const promotedHidden:FolderPane[]=[];
  const memoryTransfer=new Map<string,CollapsedChild[]>();
  const allPaths=new Map([...paths,...hiddenPaths]);
  // A previously closed child should remain closed if its real parent still
  // exists in this project. A confirmed moved orphan becomes a visible root so
  // its stable reference can still be found; unavailable paths are never moved.
  for(const id of [...hiddenPaths.keys()].sort(compareId)){
    const path=hiddenPaths.get(id)!,oldPath=hiddenOriginal.get(id)!,parent=closed[id]!;
    const ownerPath=allPaths.get(parent);
    if(ownerPath&&directChild(ownerPath,path)&&!usedChildren.has(key(parent,path))){
      usedChildren.add(key(parent,path));continue;
    }
    const parentFrame=frames.get(parent);
    const oldOwnerPath=parentFrame?.pane.path??hiddenOriginal.get(parent);
    const confirmed=path!==oldPath||Boolean(oldOwnerPath&&ownerPath!==oldOwnerPath);
    if(!confirmed)continue;
    const candidates=[...allPaths].filter(([candidate,candidatePath])=>candidate!==id&&directChild(candidatePath,path));
    const target=candidates.length===1&&!usedChildren.has(key(candidates[0]![0],path))?candidates[0]![0]:null;
    if(target){
      nextClosed.set(id,target);usedChildren.add(key(target,path));
      const remembered=parentFrame?.pane.collapsed?.find(entry=>samePath(entry.path,oldPath));
      if(remembered&&frames.has(target)){
        const list=memoryTransfer.get(target)??[];list.push({...remembered,path});memoryTransfer.set(target,list);
      }
    }else{
      nextClosed.delete(id);
      promotedHidden.push({kind:'folder',id,path});
    }
  }
  const closedChanged=nextClosed.size!==Object.keys(closed).length||[...nextClosed].some(([id,parent])=>closed[id]!==parent);

  let working=layout;
  const detached:FolderPane[]=[];
  // Deepest first: a child that moved independently is taken out before its
  // parent subtree is moved. Remaining valid children travel with their parent.
  const moving=original.filter(frame=>frame.parentId!==desiredParent.get(frame.pane.id))
    .sort((a,b)=>b.depth-a.depth||compareId(a.pane.id,b.pane.id));
  for(const frame of moving){
    const current=layoutFrames(working).panes.find(f=>f.pane.id===frame.pane.id);
    if(!current)return {layout,closed,unresolved:moving.map(f=>f.pane.id)};
    detached.push(current.pane);
    working=removePane(working,current.pane.id);
  }

  function rewriteTree(tree:WorkbenchTree):WorkbenchTree{
    if(tree.kind==='body')return tree;
    if(tree.kind==='split'){
      const first=rewriteTree(tree.first),second=rewriteTree(tree.second);
      return first===tree.first&&second===tree.second?tree:{...tree,first,second};
    }
    const path=paths.get(tree.id)??tree.path;
    const nested=tree.nested&&rewriteTree(tree.nested);
    const previousMemory=tree.collapsed??[];
    const rebasedMemory=previousMemory.flatMap(entry=>{
      const hidden=[...hiddenOriginal].find(([id,from])=>closed[id]===tree.id&&samePath(from,entry.path));
      if(hidden&&nextClosed.get(hidden[0])!==tree.id)return [];
      const mapped=hidden?hiddenPaths.get(hidden[0])!:rewrite(entry.path)||entry.path;
      return directChild(path,mapped)?[{...entry,path:mapped}]:[];
    });
    const collapsed=withoutDuplicates([...rebasedMemory,...(memoryTransfer.get(tree.id)??[])]);
    const memoryChanged=collapsed.length!==previousMemory.length||collapsed.some((entry,i)=>
      entry.path!==previousMemory[i]?.path||entry.side!==previousMemory[i]?.side||entry.ratio!==previousMemory[i]?.ratio);
    if(path===tree.path&&nested===tree.nested&&!memoryChanged)return tree;
    return {...tree,path,...(nested?{nested}:{}),...(memoryChanged?{collapsed}:{})};
  }

  const rewritten=working.root&&rewriteTree(working.root);
  if(rewritten!==working.root)working={...working,root:rewritten};
  const ready=[...detached.map(p=>rewriteTree(p) as FolderPane),...promotedHidden]
    .sort((a,b)=>depthOfPath(a.path)-depthOfPath(b.path)||compareId(a.id,b.id));
  for(const pane of ready){
    const parent=desiredParent.get(pane.id);
    let next=parent?expandChild(working,parent,pane):working;
    // The real parent may exist but its slot cannot accommodate another group;
    // retain the view as a stand-alone directory rather than losing it.
    if(next===working)next=appendRoot(working,pane);
    if(next===working)return {layout,closed,unresolved:ready.map(p=>p.id)};
    working=next;
  }

  const expectedIds=new Set([...original.map(f=>f.pane.id),...promotedHidden.map(p=>p.id)]);
  const actual=layoutFrames(working).panes;
  if(actual.length!==expectedIds.size||actual.some(frame=>!expectedIds.has(frame.pane.id))||decodeLayout(working)===null){
    return {layout,closed,unresolved:ready.length?ready.map(p=>p.id):[...paths].filter(([id,path])=>frames.get(id)?.pane.path!==path).map(([id])=>id)};
  }
  return {layout:working,closed:closedChanged?Object.fromEntries(nextClosed):closed,unresolved:[]};
}
