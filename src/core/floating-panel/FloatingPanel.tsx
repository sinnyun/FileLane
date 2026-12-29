import { ChevronDownIcon, ChevronUpIcon, XIcon } from '@shared/icons';
import {
  useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { Context } from 'cordis';
import { centeredPanel, fitPanel, gestureRect, type PanelGesture, type PanelRect, type PanelSize, type ResizeDirection } from './geometry';
import './floating-panel.css';

type DataAttributes = Partial<Record<`data-${string}`, string | number>>;
export interface FloatingPanelProps {
  ctx: Context;
  /** Stable, globally unique ID. It is also the app-level geometry preference key. */
  panelId: string;
  mode?: 'native-modal' | 'overlay' | 'modeless';
  scope?: 'window' | 'parent';
  ariaLabel: string;
  header: ReactNode;
  children: ReactNode;
  initialSize: PanelSize;
  minSize?: PanelSize;
  onClose: () => void;
  className?: string;
  layerClassName?: string;
  headerClassName?: string;
  panelData?: DataAttributes;
  layerData?: DataAttributes;
  closeLabel?: ReactNode;
  closeAriaLabel?: string;
  closeTitle?: string;
  closeOnBackdrop?: boolean;
  /** Used when the original focused element no longer exists. */
  restoreFocus?: () => HTMLElement | null | undefined;
  /** Optional collapse-to-title-bar toggle for modeless workbenches. */
  collapsible?: boolean;
  defaultCollapsed?: boolean;
}

const directions: readonly ResizeDirection[]=['n','ne','e','se','s','sw','w','nw'];
const defaultMinimum: PanelSize={width:320,height:240};
const interactive='button,input,select,textarea,a[href],[contenteditable]:not([contenteditable="false"]),[role="button"],[role="menuitem"],[data-panel-no-drag]';
const focusable='button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';
const viewport=():PanelSize=>({
  width:Math.max(1,window.innerWidth||document.documentElement.clientWidth||1024),
  height:Math.max(1,window.innerHeight||document.documentElement.clientHeight||768),
});
const sameRect=(a:PanelRect,b:PanelRect)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
interface Drag {
  pointerId:number;
  handle:HTMLElement;
  gesture:PanelGesture;
  start:PanelRect;
  x:number;
  y:number;
  scaleX:number;
  scaleY:number;
}

/**
 * Shared floating shell. Content stays mounted during drag and resize.
 * Native modal uses the browser's top layer; overlay stays in regular DOM
 * so a pane's context menus/portals and native file operations remain intact.
 */
export function FloatingPanel({
  ctx,panelId,mode='modeless',scope='window',ariaLabel,header,children,initialSize,
  minSize=defaultMinimum,onClose,className='',layerClassName='',headerClassName='',
  panelData,layerData,closeLabel=<XIcon size={14} />,closeAriaLabel='关闭'+ariaLabel,closeTitle='关闭（Esc）',
  closeOnBackdrop=mode==='native-modal',restoreFocus,collapsible=false,defaultCollapsed=false,
}:FloatingPanelProps) {
  // Cordis may expose a fresh service proxy on each property access; keep the mount's service identity stable.
  const service=useRef(ctx.floatingPanels).current;
  const panelRef=useRef<HTMLElement|null>(null);
  const layerRef=useRef<HTMLDivElement|null>(null);
  const preferred=useRef<PanelRect|null>(service.load(panelId));
  const bounds=useRef<PanelSize>(viewport());
  const [rect,setRect]=useState(()=>preferred.current?fitPanel(preferred.current,bounds.current,minSize):
    centeredPanel(initialSize,bounds.current,minSize));
  const rectRef=useRef(rect);
  const drag=useRef<Drag|null>(null);
  // Pointer capture may be released when Escape restores geometry, but the
  // browser still generates a mouseup/click from the original pointer press.
  const gesturePress=useRef<number|null>(null);
  const suppressGestureClick=useRef(false);
  // Native dialogs can dispatch both Escape keydown and cancel for a single
  // press. Only one of those events may decide the gesture/panel outcome.
  const escapeGesture=useRef<{keySeen:boolean;until:number}|null>(null);
  const [dragging,setDragging]=useState(false);
  const [collapsed,setCollapsed]=useState(defaultCollapsed);
  const latest=useRef({onClose,restoreFocus,minSize,initialSize});
  latest.current={onClose,restoreFocus,minSize,initialSize};

  useSyncExternalStore(
    listener=>service.subscribe(listener),
    ()=>service.getSnapshot(),()=>service.getSnapshot(),
  );
  const apply=useCallback((next:PanelRect)=>{
    if(sameRect(rectRef.current,next))return;
    rectRef.current=next;
    setRect(next);
  },[]);
  const releaseDrag=useCallback((commit:boolean)=>{
    const active=drag.current;
    if(!active)return;
    drag.current=null;
    if(active.handle.hasPointerCapture?.(active.pointerId)){
      try{active.handle.releasePointerCapture(active.pointerId);}catch{/* Already released. */}
    }
    setDragging(false);
    if(commit && !sameRect(active.start,rectRef.current)){
      const next={...rectRef.current};
      preferred.current=next;
      service.commit(panelId,next);
    } else if(!commit) apply(fitPanel(active.start,bounds.current,latest.current.minSize));
  },[apply,service,panelId]);

  const readBounds=useCallback(()=>{
    const el=scope==='parent'?layerRef.current:null;
    if(!el)return viewport();
    const b=el.getBoundingClientRect();
    return {width:el.clientWidth||b.width||viewport().width,height:el.clientHeight||b.height||viewport().height};
  },[scope]);

  useLayoutEffect(()=>{
    const fit=()=>{
      const current=readBounds();
      const previous=bounds.current;
      if(previous.width!==current.width||previous.height!==current.height)releaseDrag(false);
      bounds.current=current;
      const {minSize,initialSize}=latest.current;
      apply(preferred.current?fitPanel(preferred.current,current,minSize):centeredPanel(initialSize,current,minSize));
    };
    fit();
    window.addEventListener('resize',fit);
    window.visualViewport?.addEventListener('resize',fit);
    const observer=scope==='parent'&&layerRef.current&&typeof ResizeObserver!=='undefined'?new ResizeObserver(fit):null;
    if(observer&&layerRef.current)observer.observe(layerRef.current);
    return()=>{
      observer?.disconnect();
      window.removeEventListener('resize',fit);
      window.visualViewport?.removeEventListener('resize',fit);
    };
  },[readBounds,scope,releaseDrag,apply,initialSize.width,initialSize.height,minSize.width,minSize.height]);

  useLayoutEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unregister=service.register(panelId);
    const panel=panelRef.current;
    if(mode==='native-modal'&&panel instanceof HTMLDialogElement&&!panel.open){
      if(typeof panel.showModal==='function')panel.showModal();else panel.setAttribute('open','');
    }
    panel?.focus({preventScroll:true});
    return()=>{
      const restore=service.isTop(panelId)||panel?.contains(document.activeElement);
      unregister();
      if(panel instanceof HTMLDialogElement&&panel.open){
        if(typeof panel.close==='function')panel.close();else panel.removeAttribute('open');
      }
      if(restore){
        if(previous?.isConnected&&previous!==document.body&&!previous.closest('[hidden],[inert]'))previous.focus({preventScroll:true});
        else latest.current.restoreFocus?.()?.focus({preventScroll:true});
      }
    };
  },[mode,panelId,service]);

  useLayoutEffect(()=>{
    const move=(e:PointerEvent)=>{
      const active=drag.current;
      if(!active||e.pointerId!==active.pointerId)return;
      apply(gestureRect(active.start,active.gesture,(e.clientX-active.x)/active.scaleX,
        (e.clientY-active.y)/active.scaleY,bounds.current,latest.current.minSize));
      if(e.cancelable)e.preventDefault();
      e.stopPropagation();
    };
    const end=(e:PointerEvent)=>{
      if(gesturePress.current===e.pointerId)gesturePress.current=null;
      if(drag.current?.pointerId!==e.pointerId)return;
      // Incorporate the final coordinates even when pointermove was coalesced.
      move(e);releaseDrag(true);
    };
    const cancel=(e:PointerEvent)=>{
      if(gesturePress.current===e.pointerId)gesturePress.current=null;
      if(drag.current?.pointerId!==e.pointerId)return;
      releaseDrag(false);
    };
    const blur=()=>{gesturePress.current=null;releaseDrag(false);};
    window.addEventListener('pointermove',move,{capture:true,passive:false});
    window.addEventListener('pointerup',end,true);
    window.addEventListener('pointercancel',cancel,true);
    window.addEventListener('blur',blur);
    return()=>{
      window.removeEventListener('pointermove',move,true);
      window.removeEventListener('pointerup',end,true);
      window.removeEventListener('pointercancel',cancel,true);
      window.removeEventListener('blur',blur);
      const active=drag.current;
      drag.current=null;
      if(active?.handle.hasPointerCapture?.(active.pointerId)){
        try{active.handle.releasePointerCapture(active.pointerId);}catch{/* Removed. */}
      }
    };
  },[apply,releaseDrag]);

  function begin(e:ReactPointerEvent<HTMLElement>,gesture:PanelGesture) {
    if(e.button!==0||drag.current)return;
    if(gesture==='move'&&e.target instanceof Element&&e.target.closest(interactive))return;
    e.preventDefault();e.stopPropagation();
    service.raise(panelId);
    panelRef.current?.focus({preventScroll:true});
    const layer=scope==='parent'?layerRef.current:null;
    const measured=layer?.getBoundingClientRect();
    gesturePress.current=e.pointerId;
    suppressGestureClick.current=true;
    drag.current={pointerId:e.pointerId,handle:e.currentTarget,gesture,start:{...rectRef.current},x:e.clientX,y:e.clientY,
      scaleX:measured?.width&&layer?.clientWidth?measured.width/layer.clientWidth:1,
      scaleY:measured?.height&&layer?.clientHeight?measured.height/layer.clientHeight:1};
    try{e.currentTarget.setPointerCapture?.(e.pointerId);}catch{/* Window listeners remain the fallback. */}
    setDragging(true);
  }
  function cancelGestureByEscape(keySeen:boolean){
    escapeGesture.current={keySeen,until:Date.now()+350};
    releaseDrag(false);
  }
  function onKeyDown(e:KeyboardEvent<HTMLElement>) {
    if(e.key==='Escape'&&!e.defaultPrevented){
      e.preventDefault();
      const guard=escapeGesture.current;
      if(drag.current||gesturePress.current!==null)cancelGestureByEscape(true);
      else if(e.repeat){
        // Holding the key must not turn a canceled gesture into a panel close.
        if(guard)guard.until=Date.now()+350;
      }else if(mode==='native-modal'&&guard&&!guard.keySeen&&Date.now()<=guard.until){
        // A native cancel event may be delivered before the DOM keydown.
        guard.keySeen=true;
      }else{
        escapeGesture.current=null;
        latest.current.onClose();
      }
    } else if(e.key==='Tab'&&!e.defaultPrevented&&mode!=='modeless'){
      const controls=Array.from(e.currentTarget.querySelectorAll<HTMLElement>(focusable))
        .filter(el=>el.getClientRects().length>0&&!el.closest('[inert],[hidden]')&&el.tabIndex>=0);
      const first=controls[0],last=controls.at(-1),active=document.activeElement;
      if(e.shiftKey&&(active===first||active===e.currentTarget)&&last){e.preventDefault();last.focus({preventScroll:true});}
      else if(!e.shiftKey&&(active===last||active===e.currentTarget)&&first){e.preventDefault();first.focus({preventScroll:true});}
    }
    e.stopPropagation();
  }

  function startPointerPress(){
    if(!drag.current){
      gesturePress.current=null;
      suppressGestureClick.current=false;
    }
    service.raise(panelId);
  }
  function consumeGestureClick(e:ReactMouseEvent<HTMLElement>){
    if(!suppressGestureClick.current)return;
    suppressGestureClick.current=false;
    if(e.detail===0)return; // keyboard activation is independent of the pointer gesture
    e.preventDefault();e.stopPropagation();
  }

  const body=<>
    <header className={'fl-floating-panel-header '+headerClassName}
      data-floating-panel-drag="" onPointerDown={e=>begin(e,'move')}
      onLostPointerCapture={e=>{if(drag.current?.pointerId===e.pointerId)releaseDrag(false);}}>
      {header}
      {collapsible && (
        <button type="button" data-panel-no-drag="" data-floating-panel-collapse=""
          className="fl-floating-panel-close" aria-label={collapsed?'展开'+ariaLabel:'收起'+ariaLabel}
          aria-expanded={!collapsed} title={collapsed?'展开':'收起'}
          onClick={()=>setCollapsed(prev=>!prev)}>
          {collapsed?<ChevronDownIcon size={14} />:<ChevronUpIcon size={14} />}
        </button>
      )}
      <button type="button" data-panel-no-drag="" className="fl-floating-panel-close" aria-label={closeAriaLabel}
        title={closeTitle} onClick={()=>latest.current.onClose()}>{closeLabel}</button>
    </header>
    {!collapsed && <div className="fl-floating-panel-body">{children}</div>}
    {!collapsed && directions.map(direction=><span key={direction} aria-hidden="true"
      className={'fl-floating-panel-resizer is-'+direction}
      data-floating-panel-resize={direction}
      onPointerDown={e=>begin(e,direction)}
      onLostPointerCapture={e=>{if(drag.current?.pointerId===e.pointerId)releaseDrag(false);}}/>)}
  </>;

  const style:CSSProperties={left:rect.x,top:rect.y,width:rect.width,height:collapsed?'auto':rect.height};
  const common={
    ...panelData,
    'data-floating-panel-id':panelId,
    'data-floating-panel-dragging':dragging?'true':undefined,
    'data-floating-panel-collapsed':collapsed?'true':undefined,
    'aria-label':ariaLabel,
    'aria-modal':mode!=='modeless' || undefined,
    tabIndex:-1,
    className:'fl-floating-panel '+className,
    style,
    onKeyDown,
    onPointerDownCapture:startPointerPress,
    onClickCapture:consumeGestureClick,
    onFocusCapture:()=>service.raise(panelId),
  };
  if(mode==='native-modal'){
    return createPortal(<dialog {...common} ref={node=>{panelRef.current=node;}}
      onCancel={e=>{
        e.preventDefault();
        if(drag.current||gesturePress.current!==null){cancelGestureByEscape(escapeGesture.current?.keySeen??false);return;}
        const guard=escapeGesture.current;
        if(guard&&Date.now()<=guard.until)return;
        escapeGesture.current=null;
        latest.current.onClose();
      }}
      onClick={e=>{
        if(e.target===e.currentTarget&&closeOnBackdrop&&!drag.current){
          const b=e.currentTarget.getBoundingClientRect();
          if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)latest.current.onClose();
        }
        e.stopPropagation();
      }} onPointerDown={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()}>
      {body}
    </dialog>,document.body);
  }
  const layer=<div {...layerData} ref={layerRef}
    data-floating-panel-layer={panelId} data-floating-panel-mode={mode} data-floating-panel-scope={scope}
    className={'fl-floating-panel-layer '+layerClassName}
    style={{zIndex:service.layer(panelId)}} onPointerDownCapture={startPointerPress}
    onClickCapture={consumeGestureClick} onPointerDown={e=>e.stopPropagation()}
    onDoubleClick={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()}
    onDragOver={e=>e.stopPropagation()} onDrop={e=>e.stopPropagation()}
    onClick={e=>{if(e.target===e.currentTarget&&closeOnBackdrop)latest.current.onClose();e.stopPropagation();}}>
    <section {...common} ref={node=>{panelRef.current=node;}} role="dialog">{body}</section>
  </div>;
  return scope==='window'?createPortal(layer,document.body):layer;
}
