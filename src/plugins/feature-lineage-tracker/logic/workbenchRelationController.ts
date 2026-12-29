import type { Context } from 'cordis';
import type { CanvasRelationKind } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import type { CanvasCoordinates } from '@core/services/ui.service';
import { IPC_COMMANDS } from '@shared/protocol';
import { getProjectIntelligenceLike } from './intelMerge';
import { connect, definitions, key, removeObjectLink, updateObjectLink } from './objectGraph';
import {
  collectWorkbenchRelations, paneCandidates, type WorkbenchFileRef, type WorkbenchPaneRef,
  type WorkbenchRelationRecord,
} from './workbenchRelationModel';

export interface WorkbenchRelationState {
  available:boolean;
  active:boolean;
  panelCollapsed:boolean;
  from:WorkbenchFileRef|null;
  to:WorkbenchFileRef|null;
  selectedId:string|null;
  type:string;
  label:string;
  reverse:boolean;
  records:WorkbenchRelationRecord[];
  busy:boolean;
}
const blank=():WorkbenchRelationState=>({available:false,active:false,panelCollapsed:false,from:null,to:null,selectedId:null,
  type:'link',label:'',reverse:false,records:[],busy:false});
function getWorkbench(ctx:Context):FolderWorkbenchService|undefined {
  try{return ctx.get('folderWorkbench') as FolderWorkbenchService|undefined;}catch{return undefined;}
}
export function createWorkbenchRelationController(ctx:Context) {
  let state=blank(),canvas:CanvasCoordinates|undefined,disposed=false;
  const listeners=new Set<()=>void>();
  const timers=new Set<ReturnType<typeof setTimeout>>();
  const readPanes=():WorkbenchPaneRef[]=>{
    const wb=getWorkbench(ctx);
    return wb?[...wb.managedIds()].flatMap(id=>{const p=wb.getPane(id);return p?[{id,path:p.path,status:p.pathStatus}]:[];}):[];
  };
  const emit=()=>listeners.forEach(fn=>fn());
  const update=(patch:Partial<WorkbenchRelationState>)=>{state={...state,...patch};emit();};
  const warn=(message:string)=>ctx.ui.pushToast(message,'warning',2200);
  const refresh=()=>{
    if(disposed)return;
    const panes=readPanes(),available=panes.length>0;
    if(!available){if(state.available||state.active){state=blank();emit();}return;}
    if(!state.active){if(!state.available)update({available:true});return;}
    const live=ctx.canvasState.getState();
    const records=collectWorkbenchRelations(live.objectGraph,live.items,live.relations,
      getProjectIntelligenceLike(ctx)?.getSnapshot()??null,panes);
    const selectedId=state.selectedId&&records.some(r=>r.id===state.selectedId)?state.selectedId:null;
    const valid=(ref:WorkbenchFileRef|null)=>ref&&paneCandidates(ref.path,panes).some(p=>p.id===ref.paneId&&!p.status)?ref:null;
    const from=valid(state.from),to=valid(state.to);
    const unchanged=records.length===state.records.length&&records.every((r,i)=>{
      const old=state.records[i];return old&&r.id===old.id&&r.type===old.type&&r.customLabel===old.customLabel&&
        r.from===old.from&&r.to===old.to&&r.missing===old.missing&&r.confidence===old.confidence;
    });
    if(!unchanged||selectedId!==state.selectedId||from!==state.from||to!==state.to||available!==state.available)
      update({available,records:unchanged?state.records:records,selectedId,from,to});
  };
  const reset=()=>{state={...blank(),available:readPanes().length>0};emit();};
  const clearChoice=()=>update({from:null,to:null,selectedId:null,reverse:false,label:''});
  const owner=()=>{const s=ctx.canvasState.getState();return JSON.stringify([s.rootPath,s.workspaceName]);};
  const isValid=(ref:WorkbenchFileRef)=>paneCandidates(ref.path,readPanes()).some(p=>p.id===ref.paneId&&!p.status);
  const preferred=(path:string):WorkbenchFileRef|null=>{
    const match=[state.from,state.to].find(ref=>ref&&key(ref.path)===key(path)&&isValid(ref));
    const candidate=paneCandidates(path,readPanes()).find(p=>!p.status);
    return match??(candidate?{path,paneId:candidate.id}:null);
  };
  const chooseSource=(ref:WorkbenchFileRef)=>{
    if(!state.active||!isValid(ref))return false;
    update({from:ref,to:null,selectedId:null,reverse:false,label:''});return true;
  };
  const chooseTarget=(ref:WorkbenchFileRef)=>{
    if(!state.active||!isValid(ref))return false;
    if(!state.from)return chooseSource(ref);
    if(key(state.from.path)===key(ref.path)){warn('不能关联同一个文件');return false;}
    if(state.from.paneId===ref.paneId){warn('请选择另一文件夹分区中的文件');return false;}
    update({to:ref,selectedId:null});return true;
  };
  const select=(id:string)=>{
    const record=state.records.find(r=>r.id===id);
    if(record)update({selectedId:id,from:null,to:null,type:record.type,label:record.customLabel??'',reverse:false});
  };
  const offState=ctx.canvasState.subscribeNonViewport((next,prev)=>{
    if(next.rootPath!==prev.rootPath||next.workspaceName!==prev.workspaceName){reset();return;}
    if(next.items!==prev.items||next.relations!==prev.relations||next.objectGraph!==prev.objectGraph||next.extensions!==prev.extensions)refresh();
  });
  let offIntel:(()=>void)|undefined;
  const attachIntel=()=>{offIntel?.();offIntel=getProjectIntelligenceLike(ctx)?.subscribe(refresh);};
  attachIntel();
  const offService=ctx.on('internal/service',(name:string)=>{
    if(name==='projectIntelligence'){attachIntel();refresh();}
    if(name==='folderWorkbench')refresh();
  });
  refresh();
  async function create(){
    if(state.busy||!state.from||!state.to||!state.active)return;
    const from=state.from,to=state.to,type=state.type,label=state.label.trim(),sameProject=owner();
    if(!isValid(from)||!isValid(to)||from.paneId===to.paneId||key(from.path)===key(to.path)||
      !definitions.some(d=>d.type===type)){warn('请选择两个不同分区中的有效文件及关系类型');return;}
    let identities:Array<string|null>|undefined;
    update({busy:true});
    try{
      if(ctx.bridge.isTauri()){
        identities=await ctx.bridge.invoke(IPC_COMMANDS.HOST_FILE_IDENTITIES,{paths:[from.path,to.path]});
        if(identities.length!==2||identities.some(id=>id===null)){warn('其中一个文件无法核对，请刷新目录后重试');return;}
        if(identities[0]&&identities[0]===identities[1]){warn('两个入口指向同一实际文件');return;}
      }
      if(disposed||owner()!==sameProject||!state.active||state.from!==from||state.to!==to||!isValid(from)||!isValid(to))return;
      const existingCanvas=state.records.find(r=>r.source==='canvas'&&r.type===type&&(
        key(r.from)===key(from.path)&&key(r.to)===key(to.path)||
        type==='link'&&key(r.from)===key(to.path)&&key(r.to)===key(from.path)));
      if(existingCanvas){warn('原画布中已存在这条关联');select(existingCanvas.id);return;}
      const current=ctx.canvasState.getState().objectGraph;
      // Preserve a missing/replaced endpoint's old fact instead of binding it to a new file.
      let base=current;
      if(identities&&current){
        const missing=new Set(current.missing);
        [from,to].forEach((ref,i)=>{
          const native=identities?.[i];if(!native)return;
          for(const [id,path] of Object.entries(current.paths)){
            if(key(path)===key(ref.path)&&current.identities?.[id]&&current.identities[id]!==native)missing.add(id);
          }
        });
        if(missing.size!==(current.missing?.length??0))base={...current,missing:[...missing]};
      }
      let next=connect(base,from.path,to.path,type);
      if(next===base){warn('这条关联已存在');return;}
      const edge=next.links.at(-1);
      if(edge){
        if(label)next={...next,links:next.links.map(e=>e===edge?{...e,label}:e)};
        if(identities){
          const bindings={...next.identities};
          if(identities[0])bindings[edge.from]=identities[0];
          if(identities[1])bindings[edge.to]=identities[1];
          next={...next,identities:bindings};
        }
        ctx.canvasState.setObjectGraph(next);
        clearChoice();select('object-link:'+edge.id);
        ctx.ui.pushToast('文件关联已建立，原文件未移动','success');
      }
    }catch(error){warn('无法核对文件身份：'+String(error));}
    finally{if(!disposed&&owner()===sameProject)update({busy:false});}
  }
  function save(){
    const record=state.records.find(r=>r.id===state.selectedId);if(!record)return;
    const live=ctx.canvasState.getState();
    if(record.source==='object'){
      if(!live.objectGraph)return;
      const next=updateObjectLink(live.objectGraph,record.id,{type:state.type,label:state.label.trim()||null,reverse:state.reverse});
      if(!next){warn('该类型/方向已存在，或关系已变更');return;}
      if(next!==live.objectGraph)ctx.canvasState.setObjectGraph(next);
      update({reverse:false});
      ctx.ui.pushToast('关系已保存','success');
    }else if(record.source==='canvas'){
      const edge=live.relations.get(record.id);if(!edge)return;
      if(!['link','reference','derived'].includes(state.type))return warn('现有画布连线不支持该类型');
      const kind=state.type as CanvasRelationKind;
      const verdict=ctx.canvasState.validateConnection({...edge,kind,excludeRelationId:edge.id});
      if(verdict!==true)return warn(verdict);
      ctx.emit('intent:set-relations',{relations:[...live.relations.values()].map(e=>e.id===edge.id?{...e,kind,label:state.label.trim()||null}:e)});
    }
  }
  function remove(){
    const record=state.records.find(r=>r.id===state.selectedId);if(!record)return;
    const live=ctx.canvasState.getState();
    if(record.source==='object'&&live.objectGraph)ctx.canvasState.setObjectGraph(removeObjectLink(live.objectGraph,record.id));
    else if(record.source==='canvas')ctx.emit('intent:remove-relations',{ids:[record.id]});
    else return;
    clearChoice();ctx.ui.pushToast('关联已解除，未删除原文件','info');
  }
  async function decideAnalysis(approve:boolean){
    const record=state.records.find(r=>r.id===state.selectedId),api=getProjectIntelligenceLike(ctx);
    if(!record?.analysis||!api)return;
    try{const {from,to,kind}=record.analysis;
      await (approve?api.confirmEdge(from,to,kind):api.rejectEdge(from,to,kind));refresh();
    }catch(error){warn('无法更新分析关系：'+String(error));}
  }
  function locate(path:string){
    const ref=preferred(path);if(!ref){warn('文件所在分区不可用或尚未加入工作台');return;}
    const item=ctx.canvasState.getState().items.get(ref.paneId);if(!item)return;
    if(canvas?.fitRegion)canvas.fitRegion({...item.position,...item.size});
    else ctx.emit('intent:fit-view',{nodeIds:[item.id],padding:.24});
    const sameProject=owner();
    const reveal=()=>{if(!disposed&&owner()===sameProject&&isValid(ref))
      window.dispatchEvent(new CustomEvent('filelane:workbench-reveal-file',{detail:ref}));};
    reveal();
    const timer=setTimeout(()=>{timers.delete(timer);reveal();},280);timers.add(timer);
  }
  return {
    subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},
    getSnapshot:()=>state,
    getPanes:readPanes,
    toggle(){if(state.active)reset();else{update({active:true,available:readPanes().length>0});refresh();}},
    cancel(){if(state.from||state.selectedId)clearChoice();else reset();},
    setPanelCollapsed(collapsed:boolean){if(state.active&&state.panelCollapsed!==collapsed)update({panelCollapsed:collapsed});},
    clearChoice,chooseSource,chooseTarget,chooseFile:(ref:WorkbenchFileRef)=>state.from?chooseTarget(ref):chooseSource(ref),
    select,create,save,remove,locate,decideAnalysis,
    setType:(type:string)=>update({type}),setLabel:(label:string)=>update({label}),
    swap(){if(state.selectedId){const record=state.records.find(r=>r.id===state.selectedId);if(record?.source==='object')update({reverse:!state.reverse});}
      else if(state.from&&state.to)update({from:state.to,to:state.from});},
    attachCanvas(value:CanvasCoordinates|undefined){canvas=value;return()=>{if(canvas===value)canvas=undefined;};},
    dispose(){disposed=true;offState();offService();offIntel?.();timers.forEach(clearTimeout);timers.clear();listeners.clear();},
  };
}
export type WorkbenchRelationController=ReturnType<typeof createWorkbenchRelationController>;
