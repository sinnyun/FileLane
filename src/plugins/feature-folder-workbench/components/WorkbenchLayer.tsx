import { LayoutDashboardIcon, SearchIcon, FolderPlusIcon, FolderOpenIcon } from '@shared/icons';
import { useEffect, useRef, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { Context } from 'cordis';
import type { CanvasCoordinates } from '@core/services/ui.service';
import type { WorkbenchController } from '../logic/controller';
import { layoutFrames, type DividerFrame, type Rect } from '../logic/layout';
import { bindWorkbenchZoom, keyboardResizeDelta, type ResizeEdge } from './workbenchChrome';
import './WorkbenchLayer.css';

export function WorkbenchToolbar({controller}:{controller:WorkbenchController}) {
  const layout=useSyncExternalStore(controller.subscribe,controller.getDocument,controller.getDocument);
  return <span className="fl-wb-toolbar-actions">
    <button type="button" className="fl-btn nodrag nopan" title={layout?'选择文件夹加入主工作台':'创建固定原点的主容器'}
      onClick={()=>layout?void controller.pickFolder():controller.create()}><LayoutDashboardIcon size={13} aria-hidden="true" />主容器{layout?' · 添加文件夹':''}</button>
    {layout?<button type="button" className="fl-btn nodrag nopan" title="把主工作台定位到当前视野" onClick={controller.locate}><SearchIcon size={13} aria-hidden="true" />定位主工作台</button>:null}
  </span>;
}
const rectStyle=(r:Rect):CSSProperties=>({left:r.x,top:r.y,width:r.width,height:r.height});
export function WorkbenchLayer({ctx,canvas,controller}:{ctx:Context;canvas?:CanvasCoordinates;controller:WorkbenchController}) {
  const layout=useSyncExternalStore(controller.subscribe,controller.getDocument,controller.getDocument);
  return <DocumentLayer key={ctx.canvasState.getDocumentEpoch()} {...{ctx,canvas,controller,layout}}/>;
}
function DocumentLayer({ctx,canvas,controller,layout}:{ctx:Context;canvas?:CanvasCoordinates;controller:WorkbenchController;layout:ReturnType<WorkbenchController['getDocument']>}) {
  const pending=useSyncExternalStore(controller.subscribe,controller.getPreview,controller.getPreview);
  const cleanupRef=useRef<(()=>void)|null>(null);
  useEffect(()=>()=>{cleanupRef.current?.();controller.service.cancelDrag();},[controller]);
  useEffect(()=>controller.attachCanvas(canvas),[canvas,controller]);
  const rootRef=useRef<HTMLElement>(null);
  const mounted=Boolean(layout && canvas);
  useEffect(()=>{
    if(!mounted)return;
    const host=rootRef.current?.closest<HTMLElement>('.react-flow__viewport');
    if(!host)return;
    return bindWorkbenchZoom(host,()=>ctx.canvasState.getState().viewport.zoom,
      refresh=>ctx.canvasState.subscribeViewport(refresh));
  },[ctx,mounted]);
  if(!layout || !canvas)return null;
  const {panes,dividers}=layoutFrames(layout);
  const pendingFrames=pending?layoutFrames(pending.layout):null;
  const expandedParents=new Set(panes.map(frame=>frame.parentId));
  const startResize=(event:ReactPointerEvent<HTMLButtonElement>,edge:'right'|'bottom'|'corner'|DividerFrame)=>{
    if(event.button!==0)return;
    event.preventDefault();event.stopPropagation();
    cleanupRef.current?.();event.currentTarget.focus({preventScroll:true});
    const pointer=event.pointerId;
    const start=canvas.toWorld({x:event.clientX,y:event.clientY});
    const move=(e:PointerEvent)=>{
      if(e.pointerId!==pointer)return;
      e.preventDefault();
      const world=canvas.toWorld({x:e.clientX,y:e.clientY});
      if(typeof edge==='string')controller.previewResize(layout,edge,{
        x:layout.width+world.x-start.x,y:layout.height+world.y-start.y});
      else controller.previewDivider(layout,edge.id,edge.position+(edge.axis==='x'?world.x-start.x:world.y-start.y));
    };
    const cancel=()=>{clean();controller.service.cancelDrag();};
    const up=(e:PointerEvent)=>{if(e.pointerId!==pointer)return;clean();controller.finishResize();};
    const clean=()=>{
      window.removeEventListener('pointermove',move,true);
      window.removeEventListener('pointerup',up,true);
      window.removeEventListener('pointercancel',cancel,true);
      window.removeEventListener('blur',cancel);
      cleanupRef.current=null;
    };
    controller.beginResize(clean);
    cleanupRef.current=clean;
    window.addEventListener('pointermove',move,true);
    window.addEventListener('pointerup',up,true);
    window.addEventListener('pointercancel',cancel,true);
    window.addEventListener('blur',cancel);
  };
  const keys=(event:React.KeyboardEvent,edge:ResizeEdge)=>{
    if(event.key==='Escape' && controller.hasGesture()){
      event.stopPropagation(); cleanupRef.current?.();controller.service.cancelDrag();return;
    }
    if(event.altKey||event.ctrlKey||event.metaKey||controller.hasGesture())return;
    const delta=keyboardResizeDelta(edge,event.key,event.shiftKey);if(!delta)return;
    event.preventDefault();event.stopPropagation();
    if(typeof edge==='string')controller.previewResize(layout,edge,{x:layout.width+delta.x,y:layout.height+delta.y});
    else controller.previewDivider(layout,edge.id,edge.position+(edge.axis==='x'?delta.x:delta.y));
    controller.finishResize();
  };
  return <>
    <section ref={rootRef} aria-label="文件夹主工作台" className="fl-wb-root" data-workbench data-workbench-populated={panes.length?true:undefined} data-testid="workbench-root"
      style={{width:layout.width,height:layout.height}}>
      <div className="fl-wb-titlebar nodrag nopan">
        <span className="fl-wb-heading" title={Math.round(layout.width)+'×'+Math.round(layout.height)}><strong>主工作台</strong><small>{panes.length} 个分区</small></span>
        <button className="fl-btn" type="button" onClick={()=>void controller.pickFolder()}><FolderPlusIcon size={13} aria-hidden="true" />添加文件夹</button>
      </div>
      {!panes.length?<div className="fl-wb-empty">
        <span>拖入第一个文件夹</span>
        <button className="fl-btn nodrag nopan" type="button" onClick={()=>void controller.pickFolder()}><FolderOpenIcon size={13} aria-hidden="true" />选择文件夹</button></div>:null}
      {panes.filter(f=>expandedParents.has(f.pane.id)).map(f=>{
        const appearance=controller.service.getPane(f.pane.id)?.appearance;
        return <div key={f.pane.id} className="fl-wb-parent-frame" data-workbench-group={f.pane.id}
          data-workbench-family={appearance?.family} data-workbench-depth={appearance?.depth}
          title={'父目录 · '+f.pane.path} style={{...rectStyle(f.groupRect),
            '--fl-wb-accent':appearance?.accent,'--fl-wb-border':appearance?.border} as CSSProperties}>

        </div>;
      })}
      {dividers.map(d=><button key={d.id} type="button" role="separator" aria-label={d.axis==='x'?'调整左右分区分隔线':'调整上下分区分隔线'}
        aria-orientation={d.axis==='x'?'vertical':'horizontal'} aria-valuenow={Math.round(d.position)}
        aria-valuemin={Math.round(d.min)} aria-valuemax={Math.round(d.max)} title="拖动或用方向键调整分区 · Shift 加大步幅"
        data-testid={'workbench-divider-'+d.id}
        data-workbench-gutter={d.gap>0?'true':undefined}
        className={'fl-wb-divider fl-wb-divider--'+d.axis+(d.gap>0?' fl-wb-divider--gutter':'')+' nodrag nopan'}
        style={{...rectStyle(d.rect),'--fl-wb-gutter-size':d.gap+'px'} as CSSProperties}
        onPointerDown={e=>startResize(e,d)} onKeyDown={e=>keys(e,d)}/>)}
      {(['right','bottom','corner'] as const).map(edge=><button key={edge} type="button" title={edge==='corner'?'等比调整所有可见分区大小 · Shift 加大步幅':'仅调整此边缘分区大小 · Shift 加大步幅'}
        aria-label={'调整主容器'+({right:'右边界',bottom:'下边界',corner:'右下角'} as const)[edge]} data-testid={'workbench-resize-'+edge}
        className={'fl-wb-resize fl-wb-resize--'+edge+' nodrag nopan'} onPointerDown={e=>startResize(e,edge)} onKeyDown={e=>keys(e,edge)}/>)}
    </section>
    {pending&&pendingFrames?<div className="fl-wb-preview" data-testid="workbench-preview" style={{width:pending.layout.width,height:pending.layout.height}}>
      {pendingFrames.panes.map(f=><div className={'fl-wb-preview-pane'+(f.pane.id===pending.activeId?' is-target':'')} key={f.pane.id} style={rectStyle(f.rect)}/>)}
    </div>:null}
  </>;
}
