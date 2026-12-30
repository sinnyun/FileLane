import { isDiskEntry } from '@shared/diskEntry';
import type { CanvasItem } from '@shared/domain';

export const pathKey = (path: string) => path.replaceAll('\\','/').replace(/\/+$/, '').toLowerCase();
export const physicalFile = (f: CanvasItem) => f.kind !== 'folder' && isDiskEntry(f);
export const fileKey = (f: CanvasItem) => f.sourcePath ? pathKey(f.sourcePath) : 'id:' + f.id;
export const fileParent = (p: string) => pathKey(p).split('/').slice(0,-1).join('/');
/** A visible child card may represent a reference or an archived item; its disk
 * destination must be a real direct child of its owning grid, never its sibling. */
export function isImmediateDirectory(path:string,parent:string):boolean {
  const clean=path.replaceAll('\\','/').replace(/\/+$/,'');
  return !clean.split('/').some(part=>part==='.'||part==='..') && fileParent(clean)===pathKey(parent) && !!clean.split('/').at(-1);
}
export type GridSelection = {keys: string[]; anchor: string | null};
export const emptyGridSelection = (): GridSelection => ({keys: [], anchor: null});
export function chooseGridFile(state: GridSelection, ordered: readonly string[], key: string, toggle: boolean, range: boolean): GridSelection {
  const at=ordered.indexOf(key);
  if(at<0) return emptyGridSelection();
  const available=new Set(ordered), selected=new Set(state.keys.filter(k=>available.has(k)));
  const from=state.anchor ? ordered.indexOf(state.anchor) : -1;
  if(range && from>=0) {
    if(!toggle)selected.clear();
    for(const k of ordered.slice(Math.min(from,at),Math.max(from,at)+1))selected.add(k);
    return {keys:[...selected],anchor:state.anchor};
  }
  if(toggle) { if(selected.has(key))selected.delete(key); else selected.add(key);return {keys:[...selected],anchor:key}; }
  return {keys:[key],anchor:key};
}
export function readGridOrder(raw:unknown):string[] {
  if(typeof raw!=='string')return [];
  try {const a:unknown=JSON.parse(raw);return Array.isArray(a)?[...new Set(a.filter((k):k is string=>typeof k==='string'))]:[];}catch{return [];}
}
export function applyGridOrder<T>(values: readonly T[], key: (v:T)=>string, saved:readonly string[]):readonly T[] {
  if(!saved.length)return values;
  const rank=new Map(saved.map((k,i)=>[k,i]));
  return [...values].sort((a,b)=>(rank.get(key(a))??Infinity)-(rank.get(key(b))??Infinity));
}
export function reorderGrid(visible:readonly string[], saved:readonly string[], moving:readonly string[], before:string):string[]|null {
  const bag=new Set(moving), known=new Set(visible);
  if(!bag.size||!known.has(before)||bag.has(before)||moving.some(k=>!known.has(k)))return null;
  const block=visible.filter(k=>bag.has(k)), rest=visible.filter(k=>!bag.has(k));
  rest.splice(rest.indexOf(before),0,...block);
  if(rest.every((k,i)=>k===visible[i]))return null;
  // Retain hidden, unloaded and focus-pane entries at their previous slots.
  let i=0;const result=saved.map(k=>known.has(k)?rest[i++]!:k);result.push(...rest.slice(i));
  return [...new Set(result)];
}
export interface GridDragBatch {
  items:readonly CanvasItem[];
  isCurrent:()=>boolean;
  reorder:(target:string)=>void;
}
export function transferPaths(items:readonly CanvasItem[],source:string,target:string):string[]|null {
  if(!source||!target||pathKey(source)===pathKey(target)||!items.length)return null;
  const found=new Map<string,string>();
  for(const f of items){
    if(!physicalFile(f)||!f.sourcePath||fileParent(f.sourcePath)!==pathKey(source)||f.metadata.locked===true)return null;
    found.set(pathKey(f.sourcePath),f.sourcePath);
  }
  return [...found.values()];
}

