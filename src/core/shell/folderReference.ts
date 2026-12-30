import type { CanvasItem, Point2D, Size2D, Viewport } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';
import { getPathBaseName, normalizePathKey, type ProjectRecord } from './projectStore';

type Box=Pick<CanvasItem,'position'|'size'>;
export interface BrowserFolderReferenceResult {
  status:'added'|'existing'|'hidden'|'invalid'|'stale';message:string;id?:string;
}
export interface BrowserFolderReferenceTarget {
  projectId:string;projectName:string;add:(path:string)=>Promise<BrowserFolderReferenceResult>;
}
const key=(p:string)=>normalizePathKey(p)||'/';
export function referencePathValid(path:string) {
  if(!path || !/^(?:[a-z]:[\\/]|[\\/]{2}|\/)/i.test(path))return false;
  return !path.replaceAll('\\','/').split('/').some(p=>['.filelane','.lane'].includes(p.toLowerCase()));
}
const gap=36;
const overlaps=(position:Point2D,size:Size2D,box:Box)=>
  position.x<box.position.x+box.size.width+gap&&position.x+size.width+gap>box.position.x&&
  position.y<box.position.y+box.size.height+gap&&position.y+size.height+gap>box.position.y;
/** Search near the visible view first, then a guaranteed free right-hand position.
 * Only the new node gets positioned; neighbors and the viewport stay untouched.
 */
export function placeFolderReference(viewport:Viewport,size:Size2D,occupied:readonly Box[]):Point2D {
  const usable=occupied.filter(b=>[b.position.x,b.position.y,b.size.width,b.size.height].every(Number.isFinite));
  const bounds=viewport.bounds;
  const finite=[bounds.minX,bounds.minY,bounds.maxX,bounds.maxY].every(Number.isFinite);
  const center=finite&&bounds.maxX>bounds.minX&&bounds.maxY>bounds.minY
    ? {x:(bounds.minX+bounds.maxX-size.width)/2,y:(bounds.minY+bounds.maxY-size.height)/2}
    : {x:120,y:100};
  const free=(p:Point2D)=>!usable.some(box=>overlaps(p,size,box));
  const round=(p:Point2D)=>({x:Math.round(p.x),y:Math.round(p.y)});
  if(free(round(center)))return round(center);
  const stepX=size.width+gap,stepY=size.height+gap;
  // A bounded neighborhood allows a small nearby opening without reflowing other nodes.
  for(let r=1;r<=3;r++){
    for(let y=-r;y<=r;y++)for(let x=-r;x<=r;x++){
      if(Math.max(Math.abs(x),Math.abs(y))!==r)continue;
      const p=round({x:center.x+x*stepX,y:center.y+y*stepY});
      if(free(p))return p;
    }
  }
  return {x:Math.ceil(usable.reduce((right,b)=>Math.max(right,b.position.x+b.size.width+gap),center.x)),y:Math.round(center.y)};
}
export interface FolderReferenceItemOptions {
  id?: string;
  title?: string;
  size?: Size2D;
  zIndex?: number;
  isRef?: boolean;
  externalFolderReference?: boolean;
  metadata?: CanvasItem['metadata'];
}
/** Creates the standard canvas folder node pointing at a real directory.
 * Shared by browser references and the canvas tree quick-placement flow. */
export function createFolderReferenceItem(
  path: string,
  position: Point2D,
  options: FolderReferenceItemOptions = {},
): CanvasItem {
  const size = options.size ?? { width: 320, height: 210 };
  return {
    id: options.id ?? 'folder-ref-' + crypto.randomUUID(),
    kind: 'folder',
    title: options.title ?? getPathBaseName(path),
    sourcePath: path,
    archiveSource: null,
    mimeType: null,
    position: { x: Math.round(position.x), y: Math.round(position.y) },
    size: { ...size },
    rotation: 0,
    zIndex: options.zIndex ?? 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      manual: true,
      ...(options.isRef ? { isRef: true } : {}),
      ...(options.externalFolderReference ? { externalFolderReference: true } : {}),
      lazyDirectory: true,
      collapsed: false,
      sizePolicy: 'manual',
      scanRevision: 0,
      ...options.metadata,
    },
  };
}
type FolderReferenceHost = Pick<FrontendKernel, 'ctx' | 'state' | 'bridge'>;
function workbench(kernel:FolderReferenceHost) {
  try{return kernel.ctx.get('folderWorkbench') as FolderWorkbenchService|undefined;}catch{return undefined;}
}
function matchingFolder(items:ReadonlyMap<string,CanvasItem>,path:string,hidden:ReadonlySet<string>) {
  const matches=[...items.values()].filter(i=>i.kind==='folder'&&i.sourcePath&&key(i.sourcePath)===key(path)&&!i.archiveSource);
  return matches.find(i=>!hidden.has(i.id)&&!i.parentGroupId)??matches.find(i=>!hidden.has(i.id))??matches[0];
}
/** The caller binds isCurrent to its active editor and document epoch.
 * Validation is read-only and late responses can never mutate another project. */
export async function addBrowserFolderReference(kernel:FolderReferenceHost,project:Pick<ProjectRecord,'id'|'name'|'rootPath'>,
    path:string,isCurrent:()=>boolean, source:'reference'|'local-copy'='reference'):Promise<BrowserFolderReferenceResult> {
  const stillCurrent=()=>isCurrent()&&kernel.state.getState().rootPath!==null&&key(kernel.state.getState().rootPath!)===key(project.rootPath);
  if(!stillCurrent())return {status:'stale',message:'当前编辑项目已切换，请重新操作'};
  if(!kernel.bridge.isTauri())return {status:'invalid',message:'添加真实文件夹引用需使用 Windows 桌面程序'};
  if(!referencePathValid(path))return {status:'invalid',message:'请选择真实文件夹，不能添加项目内部元数据目录'};
  try{
    // includeHidden forces the existing Rust list command to inspect disk directly,
    // rather than trusting stale index results for a disconnected external folder.
    const result=await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN,{parentPath:path,offset:0,limit:1,includeHidden:true});
    if(!result||key(result.parentPath)!==key(path))throw new Error('读取目录结果与请求不一致');
  }catch{
    return stillCurrent()?{status:'invalid',message:'目录无法读取，未添加：'+path}:{status:'stale',message:'当前编辑项目已切换，请重新操作'};
  }
  if(!stillCurrent())return {status:'stale',message:'当前编辑项目已切换，请重新操作'};
  const state=kernel.state.getState(),hidden=workbench(kernel)?.hiddenIds()??new Set<string>();
  const old=matchingFolder(state.items,path,hidden);
  if(old){
    if(hidden.has(old.id)||old.metadata.folderCapsule===true){
      return {status:'hidden',id:old.id,message:'项目「'+project.name+'」中已有此文件夹（已收起），展开原节点即可，不重复添加'};
    }
    kernel.state.setSelection([old.id],false);
    return {status:'existing',id:old.id,message:'项目「'+project.name+'」已有引用：'+path+'，已选中原节点'};
  }
  const size={width:450,height:390};
  const occupied=[...state.items.values()].filter(i=>!i.parentGroupId&&!hidden.has(i.id));
  const position=placeFolderReference(state.viewport,size,[...occupied,...kernel.state.getLayoutExclusions()]);
  const item=createFolderReferenceItem(path,position,{
    id:'folder-ref-'+crypto.randomUUID(),
    size,
    zIndex:occupied.reduce((z,i)=>Math.max(z,i.zIndex),0)+1,
    isRef:source==='reference',
    externalFolderReference:source==='reference',
  });
  kernel.state.commitGraph({upserts:[item],layoutApplied:true});
  kernel.state.setSelection([item.id],false);
  return {status:'added',id:item.id,message:'已添加到项目「'+project.name+'」：'+path+(source==='reference'?'（仅引用）':'（项目本地副本）')};
}

