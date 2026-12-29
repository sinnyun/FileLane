import type { CanvasEdgeRoute, EdgeAnchor, EdgeRouteGeometry, RouteCanvasEdge } from '@shared/edgeAppearance';
import type { CanvasItem, CanvasRelation, IntelligenceSnapshot, ObjectGraph, Point2D } from '@shared/domain';
import { definitions, key, objectLinkId } from './objectGraph';

export interface WorkbenchRelationRecord {
  id:string;
  source:'object'|'canvas'|'analysis';
  type:string;
  label:string;
  customLabel?:string|null;
  from:string;
  to:string;
  missing?:boolean;
  confidence?:string;
  analysis?:{from:string;to:string;kind:'version'|'derive'|'split'|'export'};
}
export interface WorkbenchPaneRef {id:string;path:string;status?:'missing'|'unverified'}
export interface WorkbenchFileRef {paneId:string;path:string}
export interface WorkbenchFileAnchor extends WorkbenchFileRef {
  x:number;y:number;width:number;height:number;portSize:number;
}
export const relationshipLabel=(type:string)=>definitions.find(d=>d.type===type)?.forward??type;
export const fileName=(path:string)=>path.replaceAll('\\','/').replace(/\/+$/,'').split('/').at(-1)||path;
export const directoryKey=(path:string)=>{const p=key(path);return p.slice(0,p.lastIndexOf('/'));};
export function paneCandidates(path:string,panes:readonly WorkbenchPaneRef[]) {
  const dir=directoryKey(path);
  return panes.filter(p=>key(p.path)===dir).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}
export function isCrossPane(from:string,to:string,panes:readonly WorkbenchPaneRef[]) {
  if(key(from)===key(to))return false;
  const targets=paneCandidates(to,panes);
  return paneCandidates(from,panes).some(s=>targets.some(t=>t.id!==s.id));
}
function physical(item:CanvasItem|undefined):item is CanvasItem&{sourcePath:string} {
  return Boolean(item?.sourcePath&&!item.archiveSource&&item.kind!=='folder'&&item.kind!=='group');
}
const joinRoot=(root:string,path:string)=>root.replace(/[\\/]+$/,'')+'/'+path.replace(/^[\\/]+/,'');
const analysisLabel:Record<string,string>={version:'版本',derive:'加工',split:'拆分',export:'导出'};

/** Read-only projection of existing data. No new facts or canvas node IDs are created. */
export function collectWorkbenchRelations(
  graph:ObjectGraph|undefined,items:ReadonlyMap<string,CanvasItem>,links:ReadonlyMap<string,CanvasRelation>,
  snapshot:IntelligenceSnapshot|null,panes:readonly WorkbenchPaneRef[],
):WorkbenchRelationRecord[] {
  const records:WorkbenchRelationRecord[]=[];
  const byDirectory=new Map<string,Set<string>>();
  for(const pane of panes){const path=key(pane.path);const ids=byDirectory.get(path)??new Set<string>();ids.add(pane.id);byDirectory.set(path,ids);}
  const candidates=(from:string,to:string)=>{
    if(key(from)===key(to))return false;
    const a=byDirectory.get(directoryKey(from)),b=byDirectory.get(directoryKey(to));
    if(!a||!b)return false;
    return a.size>1||b.size>1||[...a][0]!==[...b][0];
  };
  for(const edge of graph?.links??[]){
    const from=graph?.paths[edge.from],to=graph?.paths[edge.to];
    if(!from||!to||!candidates(from,to))continue;
    records.push({id:objectLinkId(edge),source:'object',type:edge.type,label:relationshipLabel(edge.type),
      customLabel:edge.label,from,to,missing:graph?.missing?.includes(edge.from)||graph?.missing?.includes(edge.to)});
  }
  for(const edge of links.values()){
    if(edge.kind==='contains')continue;
    const a=items.get(edge.sourceId),b=items.get(edge.targetId);
    if(!physical(a)||!physical(b)||!candidates(a.sourcePath,b.sourcePath))continue;
    records.push({id:edge.id,source:'canvas',type:edge.kind,label:relationshipLabel(edge.kind),
      customLabel:edge.label,from:a.sourcePath,to:b.sourcePath});
  }
  if(snapshot)for(const edge of snapshot.edges){
    const from=joinRoot(snapshot.rootPath,edge.sourceRelPath),to=joinRoot(snapshot.rootPath,edge.targetRelPath);
    if(!candidates(from,to))continue;
    records.push({id:'analysis:'+JSON.stringify([edge.kind,edge.sourceRelPath,edge.targetRelPath]),source:'analysis',
      type:edge.kind,label:analysisLabel[edge.kind]??edge.kind,from,to,confidence:edge.confidence,
      analysis:{from:edge.sourceRelPath,to:edge.targetRelPath,kind:edge.kind}});
  }
  return records;
}
export const anchorKey=(ref:WorkbenchFileRef)=>JSON.stringify([ref.paneId,key(ref.path)]);
export function pickVisiblePair(record:WorkbenchRelationRecord,anchors:readonly WorkbenchFileAnchor[],
  preferred?:WorkbenchFileRef|null) {
  if(record.missing)return null;
  const from=anchors.filter(a=>key(a.path)===key(record.from));
  const to=anchors.filter(a=>key(a.path)===key(record.to));
  const choices=from.flatMap(a=>to.filter(b=>b.paneId!==a.paneId).map(b=>({from:a,to:b})));
  choices.sort((a,b)=>{
    const score=(p:typeof a)=>preferred&&(anchorKey(p.from)===anchorKey(preferred)||anchorKey(p.to)===anchorKey(preferred))?0:1;
    const d=score(a)-score(b);if(d)return d;
    const k1=anchorKey(a.from)+anchorKey(a.to),k2=anchorKey(b.from)+anchorKey(b.to);return k1<k2?-1:k1>k2?1:0;
  });
  return choices[0]??null;
}
export function anchorPoint(a:WorkbenchFileAnchor,right:boolean):Point2D {
  return {x:right?a.x+a.width:a.x,y:a.y+a.height/2};
}
export function relationCurve(from:Point2D,to:Point2D) {
  const d=Math.max(24,Math.abs(to.x-from.x)*.4),sign=to.x>=from.x?1:-1;
  return 'M '+from.x+' '+from.y+' C '+(from.x+sign*d)+' '+from.y+', '+(to.x-sign*d)+' '+to.y+', '+to.x+' '+to.y;
}


/** Default keeps the original workbench curve. Explicit modes use the active
 * canvas's own geometry implementation, including its real anchor direction. */
export function routeWorkbenchRelation(
  route: CanvasEdgeRoute, from: EdgeAnchor, to: EdgeAnchor, nativeRoute?: RouteCanvasEdge,
): EdgeRouteGeometry {
  if (route !== 'default' && nativeRoute) return nativeRoute(route, from, to);
  return { path: relationCurve(from, to), centerX: (from.x+to.x)/2, centerY: (from.y+to.y)/2 };
}
