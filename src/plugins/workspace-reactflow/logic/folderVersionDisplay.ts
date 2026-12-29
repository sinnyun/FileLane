import type { CanvasItem } from '@shared/domain';
import type { FolderFoldViewLike } from './services';
import { fileKey } from './folderGrid';

export const FOLDER_VERSION_DISPLAY_KEY = 'folderVersionDisplay';
export type FolderVersionDisplay = 'folded' | 'framed';
export function readFolderVersionDisplay(metadata:CanvasItem['metadata']):FolderVersionDisplay {
  return metadata[FOLDER_VERSION_DISPLAY_KEY]==='framed'?'framed':'folded';
}
const norm=(path:string)=>path.replaceAll('\\','/').toLowerCase();
const rel=(root:string|null,path:string|null)=>{
  if(!root||!path)return '';
  const base=norm(root).replace(/\/+$/,'');
  const full=norm(path);
  return full.startsWith(base+'/')?full.slice(base.length+1):full;
};
export interface VersionGroup {key:string; primary:string; label:string; members:readonly string[];}
export interface VersionMembership {
  lookup:(item:CanvasItem)=>VersionGroup|undefined;
  lookupRelative:(path:string)=>VersionGroup|undefined;
  isPrimary:(item:CanvasItem,group:VersionGroup)=>boolean;
}

/** Use the actual analysis groups, not filename similarity. A manually separated
 * member remains separate; the atlas projection retains its existing behavior. */
export function versionMembership(root:string|null,view:FolderFoldViewLike|null):VersionMembership {
  const byPath=new Map<string,VersionGroup>();
  if(view && root){
    const atlasMembers=new Set([...view.atlasByCover.values()].flatMap(atlas=>[atlas.coverRelPath,...atlas.memberRelPaths]).map(norm));
    const separate=new Set([...view.separateMembers??[]].map(norm));
    const groups:VersionGroup[]=[];
    for(const [primary,hidden] of view.foldHiddenByPrimary){
      if(atlasMembers.has(norm(primary))) continue;
      const existing=view.groups?.get(primary);
      const members=[...new Set((existing?.members??hidden).map(norm))].filter(path=>path!==norm(primary)&&!atlasMembers.has(path)&&!separate.has(path));
      if(!members.length) continue;
      groups.push({key:primary,primary:norm(primary),label:existing?.label??'版本',members});
    }
    for(const group of groups)byPath.set(group.primary,group);
    for(const group of groups) for(const member of group.members)if(!byPath.has(member))byPath.set(member,group);
  }
  return {
    lookup:item=>item.kind==='folder'||item.kind==='group'?undefined:byPath.get(rel(root,item.sourcePath)),
    lookupRelative:path=>byPath.get(norm(path)),
    isPrimary:(item,group)=>rel(root,item.sourcePath)===group.primary,
  };
}

export interface VersionBlock {
  key:string;
  files:readonly CanvasItem[];
  group?:VersionGroup;
  primaryKey?:string;
}
export function versionBlocks(items:readonly CanvasItem[],membership:VersionMembership):VersionBlock[]{
  const grouped=new Map<string,CanvasItem[]>(),unique:CanvasItem[]=[],seen=new Set<string>();
  for(const item of items){
    if(seen.has(fileKey(item)))continue;
    seen.add(fileKey(item));unique.push(item);
    const group=membership.lookup(item);
    if(group){const list=grouped.get(group.key)??[];list.push(item);grouped.set(group.key,list);}
  }
  const blocks:VersionBlock[]=[],emitted=new Set<string>();
  let plain:CanvasItem[]=[];
  const flush=()=>{if(plain.length){blocks.push({key:'plain:'+fileKey(plain[0]!),files:plain});plain=[];}};
  for(const item of unique){
    const group=membership.lookup(item);
    const members=group&&grouped.get(group.key);
    if(!group||!members||members.length<2){plain.push(item);continue;}
    if(emitted.has(group.key))continue;
    flush();emitted.add(group.key);
    // Preserve existing sort order among history files; keep authoritative primary first.
    const primary=members.find(child=>membership.isPrimary(child,group));
    const files=primary?[primary,...members.filter(f=>f!==primary)]:members;
    blocks.push({key:'group:'+group.key,files,group,...(primary?{primaryKey:fileKey(primary)}:{})});
  }
  flush();
  return blocks;
}

export const VERSION_FRAME_PAD=4;
export const VERSION_FRAME_HEADER=20;
export interface PositionedVersionBlock extends VersionBlock {
  top:number; height:number; width:number; first:number; inset:number;
}
export function layoutVersionBlocks(blocks:readonly VersionBlock[],width:number,size:number,rowHeight:number,gap:number){
  const stride=rowHeight+gap, horizontal=size+gap;
  const columns=Math.max(1,Math.floor((width+gap-VERSION_FRAME_PAD*2)/horizontal));
  let y=0,first=0;
  const placed:PositionedVersionBlock[]=blocks.map(block=>{
    const rows=Math.ceil(block.files.length/columns);
    const inset=block.group?VERSION_FRAME_PAD+VERSION_FRAME_HEADER:0;
    const height=Math.max(0,rows*stride-gap)+inset+(block.group?VERSION_FRAME_PAD:0);
    const w=Math.min(columns,block.files.length)*horizontal-gap+(block.group?VERSION_FRAME_PAD*2:0);
    const next={...block,top:y,height,width:w,first,inset};
    y+=height+gap;first+=block.files.length;return next;
  });
  return {columns,blocks:placed,totalHeight:Math.max(0,y-gap),count:first};
}
export function visibleVersionBlocks(blocks:readonly PositionedVersionBlock[],top:number,bottom:number){
  let lo=0,hi=blocks.length;
  while(lo<hi){const middle=(lo+hi)>>>1;if(blocks[middle]!.top+blocks[middle]!.height<top)lo=middle+1;else hi=middle;}
  const visible:PositionedVersionBlock[]=[];
  for(let i=lo;i<blocks.length&&blocks[i]!.top<bottom;i++)visible.push(blocks[i]!);
  return visible;
}
export function versionBlockRange(block:PositionedVersionBlock,columns:number,stride:number,top:number,bottom:number):[number,number]{
  const start=Math.max(0,Math.floor((top-block.top-block.inset)/stride));
  const end=Math.max(0,Math.ceil((bottom-block.top-block.inset)/stride));
  return [Math.min(block.files.length,start*columns),Math.min(block.files.length,end*columns)];
}
