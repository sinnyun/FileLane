import { CheckIcon, ChevronDownIcon, LinkIcon, NetworkIcon, PanelRightCloseIcon, PanelRightIcon, PlusIcon, RotateCwIcon, SaveIcon, SearchIcon, TrashIcon, XIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import type { Context } from 'cordis';
import type { CanvasCoordinates } from '@core/services/ui.service';
import type { Point2D } from '@shared/domain';
import { edgeDashPattern, type EdgeAnchor } from '@shared/edgeAppearance';
import { useCanvasEdgeAppearance } from '@core/services/canvasEdgeAppearance';
import { definitions, key } from '../logic/objectGraph';
import type { WorkbenchRelationController } from '../logic/workbenchRelationController';
import {
  anchorKey, anchorPoint, fileName, pickVisiblePair, routeWorkbenchRelation,
  type WorkbenchFileAnchor, type WorkbenchFileRef, type WorkbenchRelationRecord,
} from '../logic/workbenchRelationModel';
import './WorkbenchRelations.css';

const FILE_ANCHOR='[data-wb-file-path][data-wb-file-pane]';
const MAX_EDGES=160;
function refOf(el:Element|null):WorkbenchFileRef|null{
  const card=el instanceof Element?el.closest<HTMLElement>(FILE_ANCHOR):null;
  return card?.dataset.wbFilePath&&card.dataset.wbFilePane?
    {path:card.dataset.wbFilePath,paneId:card.dataset.wbFilePane}:null;
}
function readAnchors(root:HTMLElement,canvas:CanvasCoordinates):WorkbenchFileAnchor[]{
  const visible:WorkbenchFileAnchor[]=[];
  const used=new Set<string>();
  const bounds=canvas.bounds();
  if(!bounds)return visible;
  for(const el of root.querySelectorAll<HTMLElement>(FILE_ANCHOR)){
    const ref=refOf(el);if(!ref)continue;
    const id=anchorKey(ref);if(used.has(id))continue;
    const r=el.getBoundingClientRect();
    const scroll=el.closest<HTMLElement>('.fl-rf-folder-grid--virtual,.fl-rf-folder-list--virtual,.fl-rf-folder-content');
    const clip=scroll?.getBoundingClientRect()??bounds;
    const left=Math.max(r.left,bounds.left,clip.left),right=Math.min(r.right,bounds.right,clip.right);
    const top=Math.max(r.top,bounds.top,clip.top),bottom=Math.min(r.bottom,bounds.bottom,clip.bottom);
    if(right-left<4||bottom-top<4)continue;
    const a=canvas.toWorld({x:left,y:top}),b=canvas.toWorld({x:right,y:bottom});
    const width=b.x-a.x,height=b.y-a.y,scale=(right-left)/Math.max(width,.001);
    if(![a.x,a.y,width,height,scale].every(Number.isFinite)||width<=0||height<=0||scale<=0)continue;
    visible.push({...ref,x:a.x,y:a.y,width,height,portSize:Math.min(42,Math.max(16,14/scale))});
    used.add(id);
  }
  return visible;
}
const sameAnchors=(a:WorkbenchFileAnchor[],b:WorkbenchFileAnchor[])=>a.length===b.length&&a.every((v,i)=>{
  const w=b[i]!;return anchorKey(v)===anchorKey(w)&&Math.abs(v.x-w.x)<.2&&Math.abs(v.y-w.y)<.2&&
    Math.abs(v.width-w.width)<.2&&Math.abs(v.height-w.height)<.2&&Math.abs(v.portSize-w.portSize)<.2;
});
export function WorkbenchRelationToolbar({controller}:{controller:WorkbenchRelationController}){
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  if(!state.available)return null;
  const endpoints=state.selectedId?2:Number(!!state.from)+Number(!!state.to);
  const panelOpen=state.active&&!state.panelCollapsed;
  const panelAction=panelOpen?'收起关系面板':'展开关系面板';
  return <div className="fl-wb-rel-toolbar">
    <button type="button" data-testid="workbench-relations-toggle" className="fl-btn fl-wb-rel-toolbar-mode nodrag nopan"
      aria-pressed={state.active} title="查看和建立不同文件夹分区中的关联"
      onClick={controller.toggle}><NetworkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />跨区关联{state.active?' · 已开启':''}</button>
    <button type="button" id="workbench-relations-panel-toggle" data-testid="workbench-relations-panel-toggle"
      className="fl-btn fl-wb-rel-toolbar-panel nodrag nopan" disabled={!state.active}
      aria-label={panelAction} aria-expanded={panelOpen}
      title={state.active?panelAction+' · 已选 '+endpoints+'/2 个端点':'先进入跨区关联模式'}
      onClick={()=>controller.setPanelCollapsed(!state.panelCollapsed)}>
      {panelOpen?<PanelRightCloseIcon size={14}/>:<PanelRightIcon size={14}/>}
      <span aria-hidden="true">{panelOpen?'收起':'展开'}</span>
      <span className="fl-wb-rel-count" aria-hidden="true">{state.active?endpoints+'/2':'—'}</span>
    </button>
  </div>;
}
function relationColor(record:WorkbenchRelationRecord){
  return record.source==='analysis'?'var(--muted-foreground,#a5b4c7)':
    record.source==='canvas'?'var(--accent-foreground,#a5b4c7)':'var(--ring,#6d9bdb)';
}
export function WorkbenchRelationWorld({ctx,canvas,controller}:{ctx:Context;canvas?:CanvasCoordinates;controller:WorkbenchRelationController}){
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  const appearance=useCanvasEdgeAppearance(ctx.canvasState);
  const rootRef=useRef<HTMLDivElement>(null);
  const dragCleanup=useRef<(()=>void)|null>(null);
  const [anchors,setAnchors]=useState<WorkbenchFileAnchor[]>([]);
  const [drag,setDrag]=useState<{from:WorkbenchFileRef;point:Point2D}|null>(null);
  useEffect(()=>controller.attachCanvas(canvas),[controller,canvas]);
  useEffect(()=>{
    if(!state.active||!canvas)return;
    const root=rootRef.current?.closest<HTMLElement>('[data-testid=rf-workspace]');
    if(!root)return;
    root.dataset.wbRelationsActive='true';
    let frame=0;
    const schedule=()=>{if(frame)return;frame=requestAnimationFrame(()=>{
      frame=0;const next=readAnchors(root,canvas);
      setAnchors(prev=>sameAnchors(prev,next)?prev:next);
    });};
    const onClick=(event:MouseEvent)=>{
      const ref=refOf(event.target as Element|null);
      if(!ref||event.button!==0)return;
      event.stopPropagation();event.preventDefault();
      if(event.type==='click'&&event.detail<=1)controller.chooseFile(ref);
    };
    const observer=new MutationObserver(records=>{
      if(records.some(r=>!(r.target instanceof Element)||!r.target.closest('.fl-wb-rel-world')))schedule();
    });
    observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class','data-wb-file-path','data-wb-file-pane']});
    const resize=typeof ResizeObserver!=='undefined'?new ResizeObserver(schedule):null;
    resize?.observe(root);
    root.addEventListener('scroll',schedule,true);
    root.addEventListener('click',onClick,true);
    root.addEventListener('dblclick',onClick,true);
    const offViewport=ctx.on('viewport:changed',schedule);
    schedule();
    return()=>{
      delete root.dataset.wbRelationsActive;
      observer.disconnect();resize?.disconnect();root.removeEventListener('scroll',schedule,true);
      root.removeEventListener('click',onClick,true);root.removeEventListener('dblclick',onClick,true);
      offViewport();if(frame)cancelAnimationFrame(frame);
    };
  },[state.active,canvas,controller,ctx]);
  useEffect(()=>{if(!state.active||!state.from){dragCleanup.current?.();}},[state.active,state.from]);
  useEffect(()=>()=>{dragCleanup.current?.();},[]);
  if(!state.active||!canvas)return null;
  const selected=state.records.find(r=>r.id===state.selectedId);
  const priority=selected?[selected,...state.records.filter(r=>r.id!==selected.id)]:state.records;
  // Only one visible endpoint pair per actual relation, even for duplicate views of a path.
  const byPath=new Map<string,WorkbenchFileAnchor[]>();
  for(const a of anchors){const k=key(a.path),existing=byPath.get(k);
    if(existing)existing.push(a);else byPath.set(k,[a]);}
  const curves:Array<{record:WorkbenchRelationRecord;from:EdgeAnchor;to:EdgeAnchor}>=[];
  for(const record of priority){
    const a=byPath.get(key(record.from)),b=byPath.get(key(record.to));
    if(!a||!b)continue;
    const pair=pickVisiblePair(record,[...a,...b],state.from);
    if(!pair)continue;
    const forward=pair.to.x+pair.to.width/2>=pair.from.x+pair.from.width/2;
    curves.push({record,
      from:{...anchorPoint(pair.from,forward),side:forward?'right':'left'},
      to:{...anchorPoint(pair.to,!forward),side:forward?'left':'right'}});
    if(curves.length===MAX_EDGES)break;
  }
  const mark=(anchor:WorkbenchFileAnchor)=>{
    const id=anchorKey(anchor);
    return state.from&&anchorKey(state.from)===id?'from':state.to&&anchorKey(state.to)===id?'to':
      selected&&key(anchor.path)===key(selected.from)?'from':selected&&key(anchor.path)===key(selected.to)?'to':null;
  };
  const startPort=(event:ReactPointerEvent<HTMLButtonElement>,ref:WorkbenchFileAnchor)=>{
    if(event.button!==0)return;event.stopPropagation();event.preventDefault();
    dragCleanup.current?.();
    const id=event.pointerId,start={x:event.clientX,y:event.clientY};let moved=false;
    const move=(e:PointerEvent)=>{
      if(e.pointerId!==id)return;
      if(!moved&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>5){moved=true;controller.chooseSource(ref);}
      if(moved){e.preventDefault();setDrag({from:ref,point:canvas.toWorld({x:e.clientX,y:e.clientY})});}
    };
    const clear=()=>{
      window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',up,true);
      window.removeEventListener('pointercancel',clear,true);window.removeEventListener('blur',clear);
      dragCleanup.current=null;setDrag(null);
    };
    const up=(e:PointerEvent)=>{
      if(e.pointerId!==id)return;
      clear();
      if(!moved){controller.chooseFile(ref);return;}
      const hit=document.elementFromPoint(e.clientX,e.clientY);
      const port=hit?.closest<HTMLElement>('[data-wb-relation-port][data-wb-relation-pane]');
      const target=refOf(hit)??(port?.dataset.wbRelationPort&&port.dataset.wbRelationPane?
        {path:port.dataset.wbRelationPort,paneId:port.dataset.wbRelationPane}:null);
      if(target)controller.chooseTarget(target);
    };
    dragCleanup.current=clear;
    window.addEventListener('pointermove',move,true);window.addEventListener('pointerup',up,true);
    window.addEventListener('pointercancel',clear,true);window.addEventListener('blur',clear);
  };
  const dragAnchor=drag?anchors.find(a=>anchorKey(a)===anchorKey(drag.from)):undefined;
  return <div className="fl-wb-rel-world" ref={rootRef}>
    <svg className="fl-wb-rel-svg" aria-label="跨分区文件关联线">
      <defs><marker id="wb-rel-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
        <path d="M0 0 L7 3.5 L0 7Z" fill="var(--ring,#6d9bdb)"/>
      </marker></defs>
      {curves.map(({record,from,to})=>{
        const {path,centerX,centerY}=routeWorkbenchRelation(appearance.route,from,to,canvas.routeEdge),active=record.id===state.selectedId;
        return <g key={record.id}>
          <path d={path} className="fl-wb-rel-hit" data-wb-relation-edge={record.id} onClick={e=>{e.stopPropagation();controller.select(record.id);}}/>
          <path d={path} fill="none" stroke={active?'var(--foreground)':relationColor(record)} strokeWidth={active?3:1.8}
            strokeDasharray={edgeDashPattern(appearance,record.source==='analysis'?'5 4':undefined)}
            data-wb-relation-visible-edge={record.id} markerEnd="url(#wb-rel-arrow)" className="fl-wb-rel-path"/>
          {active?<text x={centerX} y={centerY-7} className="fl-wb-rel-edge-label">{record.label}</text>:null}
        </g>;
      })}
      {anchors.map(a=>{const role=mark(a);return role?<rect key={anchorKey(a)} x={a.x} y={a.y} width={a.width} height={a.height}
        className={'fl-wb-rel-file-mark '+role} rx={3}/>:null;})}
      {dragAnchor&&drag?<path className="fl-wb-rel-path" d={routeWorkbenchRelation(appearance.route,
        {...anchorPoint(dragAnchor,true),side:'right'},
        {...drag.point,side:drag.point.x>=dragAnchor.x+dragAnchor.width?'left':'right'},canvas.routeEdge).path}
        stroke="var(--ring)" strokeDasharray="5 3" fill="none" strokeWidth={2.5}/>:null}
    </svg>
    {anchors.slice(0,240).map(anchor=><button type="button" className="fl-wb-rel-port nodrag nopan" key={anchorKey(anchor)}
      data-wb-relation-port={anchor.path} data-wb-relation-pane={anchor.paneId}
      aria-label={'关联端口 '+fileName(anchor.path)} title={'拖动关联端口，或单击选取 · '+anchor.path}
      style={{left:anchor.x+anchor.width-anchor.portSize/2,top:anchor.y+anchor.height/2-anchor.portSize/2,
        width:anchor.portSize,height:anchor.portSize}}
      onPointerDown={e=>startPort(e,anchor)} onClick={e=>{e.stopPropagation();if(e.detail===0)controller.chooseFile(anchor);}}><PlusIcon size={14} /></button>)}
  </div>;
}

const provenance=(record:WorkbenchRelationRecord)=>record.source==='object'?'文件关系':
  record.source==='canvas'?'原画布连线':record.confidence==='confirmed'?'项目分析·已确认':'项目分析·待确认';
export function WorkbenchRelationPanel({controller}:{controller:WorkbenchRelationController}){
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  const [filter,setFilter]=useState('');
  const [limit,setLimit]=useState(40);
  if(!state.active && (filter || limit!==40)){setFilter('');setLimit(40);}
  // Removing the screen overlay entirely keeps every file card available to
  // pointer hit-testing, while the separate world layer stays active.
  if(!state.active||state.panelCollapsed)return null;
  const selected=state.records.find(r=>r.id===state.selectedId);
  const start=selected?(state.reverse?selected.to:selected.from):state.from?.path;
  const end=selected?(state.reverse?selected.from:selected.to):state.to?.path;
  const query=filter.trim().toLowerCase();
  const all=state.records.filter(r=>!query||[r.from,r.to,r.label,r.customLabel??''].some(v=>v.toLowerCase().includes(query)));
  const options=selected?.source==='canvas'?definitions.filter(d=>['link','reference','derived'].includes(d.type)):definitions;
  return <aside className="fl-wb-rel-panel nodrag nopan" data-testid="workbench-relations-panel" aria-label="跨分区文件关系">
    <header><strong><NetworkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />跨区关联</strong><div className="fl-wb-rel-header-actions">
      <button type="button" title="收起关系面板（保留当前关联选择）" aria-label="收起关系面板"
        onClick={()=>{
          controller.setPanelCollapsed(true);
          document.getElementById('workbench-relations-panel-toggle')?.focus({preventScroll:true});
        }}><PanelRightCloseIcon size={14}/></button>
      <button type="button" title="退出关系模式" aria-label="退出关系模式" onClick={controller.toggle}><XIcon size={14} /></button>
    </div></header>
    <small>点击两个不同分区的文件，或拖动卡片旁的 + 端口。仅编辑关联，不移动文件。</small>
    <section className="fl-wb-rel-editor">
      <div className="fl-wb-rel-endpoint"><b>起点</b><MiddleEllipsis text={start?fileName(start):'请选择源文件'} title={start}/>
        <button type="button" disabled={!start} onClick={()=>start&&controller.locate(start)}><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />定位起点</button></div>
      {start?<div className="fl-wb-rel-path-text">{start}</div>:null}
      <div className="fl-wb-rel-endpoint"><b>终点</b><MiddleEllipsis text={end?fileName(end):'请选择目标文件'} title={end}/>
        <button type="button" disabled={!end} onClick={()=>end&&controller.locate(end)}><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />定位终点</button></div>
      {end?<div className="fl-wb-rel-path-text">{end}</div>:null}
      {selected?.source==='analysis'?(
        <div className="fl-wb-rel-actions"><span>{selected.label} · {provenance(selected)}</span>
          {selected.confidence!=='confirmed'?<button type="button" onClick={()=>void controller.decideAnalysis(true)}><CheckIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />确认分析关联</button>:null}
          <button type="button" onClick={()=>void controller.decideAnalysis(false)}><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />拒绝分析关联</button></div>
      ):<>
        <div className="fl-wb-rel-actions">
          <span className="inline-flex min-w-0 flex-1 items-center"><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /><select aria-label="跨区关系类型" disabled={state.busy} value={state.type} onChange={e=>controller.setType(e.target.value)}>
            {options.map(d=><option key={d.type} value={d.type}>{d.forward}</option>)}
          </select></span>
          {selected?.source!=='canvas'?<button type="button" disabled={!start||!end||state.busy} onClick={controller.swap}><RotateCwIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />交换起终点</button>:null}
        </div>
        <input aria-label="关系备注" disabled={state.busy} placeholder="备注（可选）" value={state.label} maxLength={240} onChange={e=>controller.setLabel(e.target.value)}/>
        <div className="fl-wb-rel-actions">
          {selected?<><button type="button" onClick={controller.save}><SaveIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />保存关系</button>
            <button type="button" onClick={controller.remove}><TrashIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />删除关系</button></>:
            <button type="button" disabled={!start||!end||state.busy} onClick={()=>void controller.create()}><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />{state.busy?'正在核对文件':'建立关系'}</button>}
          <button type="button" onClick={controller.clearChoice}><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />取消选择</button>
        </div>
      </>}
    </section>
    <div className="fl-wb-rel-list-title"><b>分区关系 · {state.records.length}</b><input aria-label="筛选跨区关系" placeholder="筛选文件、类型" value={filter}
      onChange={e=>{setFilter(e.target.value);setLimit(40);}}/></div>
    <div className="fl-wb-rel-list">
      {all.slice(0,limit).map(r=><button type="button" key={r.id} data-wb-relation-id={r.id}
        aria-pressed={r.id===state.selectedId} className="fl-wb-rel-record" onClick={()=>controller.select(r.id)}>
        <span className="fl-wb-rel-filename-pair"><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /><MiddleEllipsis className="fl-wb-rel-filename" text={fileName(r.from)} title={r.from}/> → <MiddleEllipsis className="fl-wb-rel-filename" text={fileName(r.to)} title={r.to}/></span>
        <small>{r.label} · {provenance(r)}{r.missing?' · 文件缺失或已替换':''}{r.customLabel?' · '+r.customLabel:''}</small>
      </button>)}
      {!all.length?<span className="fl-wb-rel-empty">暂无跨区关系</span>:null}
      {all.length>limit?<button type="button" onClick={()=>setLimit(n=>n+40)}><ChevronDownIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />显示更多（{all.length-limit}）</button>:null}
    </div>
    {state.records.length>MAX_EDGES?<small>为保持流畅，仅绘制当前可见的前 {MAX_EDGES} 条线，选中关系优先显示。</small>:null}
  </aside>;
}
