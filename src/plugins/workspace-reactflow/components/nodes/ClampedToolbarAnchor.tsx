import { useLayoutEffect, useRef } from 'react';

type Rectangle = { left:number; top:number; width:number; height:number };

/** All coordinates are screen CSS pixels; the upstream toolbar stays anchored
 * to its node and only its out-of-bounds portion is compensated. */
export function clampNodeToolbar(toolbar: Rectangle, canvas: Rectangle, margin=8) {
  const minX=canvas.left+margin,minY=canvas.top+margin;
  const maxX=Math.max(minX,canvas.left+canvas.width-margin-toolbar.width);
  const maxY=Math.max(minY,canvas.top+canvas.height-margin-toolbar.height);
  const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
  return {x:clamp(toolbar.left,minX,maxX)-toolbar.left,y:clamp(toolbar.top,minY,maxY)-toolbar.top};
}

/** Observe only existing, selected XYFlow toolbar portals. No extra graph or
 * selection subscription and no style override of XYFlow's camera transform. */
export function ClampedToolbarAnchor() {
  const anchor=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const toolbar=anchor.current?.closest<HTMLElement>('.fl-rf-node-toolbar');
    const canvas=toolbar?.closest<HTMLElement>('.react-flow');
    if (!toolbar || !canvas) return;
    let x=0,y=0,frame:number|undefined;
    const value=(key:string,next:string)=>{
      if(toolbar.style.getPropertyValue(key)!==next) toolbar.style.setProperty(key,next);
    };
    const update=()=>{
      frame=undefined;
      const bounds=canvas.getBoundingClientRect();
      if(!Number.isFinite(bounds.width)||!Number.isFinite(bounds.height)||bounds.width<=0||bounds.height<=0)return;
      const margin=Math.min(8,bounds.width/4,bounds.height/4);
      // If the actions cannot fit in one row, the existing flex children wrap
      // within the available viewport instead of becoming unreachable.
      value('--fl-node-toolbar-max-width',Math.max(1,Math.floor(bounds.width-2*margin))+'px');
      value('--fl-node-toolbar-max-height',Math.max(1,Math.floor(bounds.height-2*margin))+'px');
      toolbar.toggleAttribute('data-toolbar-scroll',toolbar.scrollHeight>toolbar.clientHeight+1);
      const rect=toolbar.getBoundingClientRect();
      if(![rect.left,rect.top,rect.width,rect.height].every(Number.isFinite))return;
      const next=clampNodeToolbar({left:rect.left-x,top:rect.top-y,width:rect.width,height:rect.height},bounds,margin);
      x=next.x;y=next.y;
      value('--fl-node-toolbar-shift-x',x+'px');
      value('--fl-node-toolbar-shift-y',y+'px');
    };
    const schedule=()=>{if(frame===undefined)frame=requestAnimationFrame(update);};
    update();
    // XYFlow updates its inline transform during drag/pan/zoom. CSS custom
    // properties are independent; observing writes is safe since identical
    // values are never written back.
    const changes=typeof MutationObserver==='undefined'?null:new MutationObserver(schedule);
    changes?.observe(toolbar,{attributes:true,attributeFilter:['style']});
    const resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(schedule);
    resize?.observe(toolbar);resize?.observe(canvas);
    window.addEventListener('resize',schedule);
    return ()=>{
      if(frame!==undefined)cancelAnimationFrame(frame);
      changes?.disconnect();resize?.disconnect();window.removeEventListener('resize',schedule);
      toolbar.removeAttribute('data-toolbar-scroll');
      for(const key of ['--fl-node-toolbar-max-width','--fl-node-toolbar-max-height','--fl-node-toolbar-shift-x','--fl-node-toolbar-shift-y'])toolbar.style.removeProperty(key);
    };
  },[]);
  return <span hidden ref={anchor} aria-hidden="true"/>;
}
