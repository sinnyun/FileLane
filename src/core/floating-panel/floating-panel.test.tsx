import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { FrontendKernel } from '../kernel';
import { FloatingPanel, panelStorageKey } from './index';
import { centeredPanel, fitPanel, gestureRect, type PanelRect, type ResizeDirection } from './geometry';

const key=(id:string)=>panelStorageKey(id);
const kernels:FrontendKernel[]=[];
const originalWidth=window.innerWidth,originalHeight=window.innerHeight;
const resizeWindow=(width:number,height:number)=>{
  Object.defineProperty(window,'innerWidth',{configurable:true,value:width});
  Object.defineProperty(window,'innerHeight',{configurable:true,value:height});
  fireEvent(window,new Event('resize'));
};
const newKernel=()=>{const k=new FrontendKernel();kernels.push(k);return k;};
const rect=(el:HTMLElement):PanelRect=>({
  x:parseFloat(el.style.left),y:parseFloat(el.style.top),
  width:parseFloat(el.style.width),height:parseFloat(el.style.height),
});
function pointer(target:Element | Node | Window | Document,type:string,x:number,y:number,id=1){
  const ev=new MouseEvent(type,{clientX:x,clientY:y,button:0,bubbles:true,cancelable:true});
  Object.defineProperty(ev,'pointerId',{value:id});
  fireEvent(target,ev);
}
const dragHeader=(el:HTMLElement,dx:number,dy:number,id=1)=>{
  const r=rect(el);
  const handle=el.querySelector<HTMLElement>('[data-floating-panel-drag]')!;
  pointer(handle,'pointerdown',r.x+30,r.y+10,id);
  pointer(window,'pointermove',r.x+30+dx,r.y+10+dy,id);
  pointer(window,'pointerup',r.x+30+dx,r.y+10+dy,id);
};
const panel=(id:string)=>document.querySelector<HTMLElement>('[data-floating-panel-id="'+id+'"]')!;
function host(k:FrontendKernel,id:string,mode:'native-modal'|'modeless'|'overlay'='modeless',scope:'window'|'parent'='window') {
  return <FloatingPanel ctx={k.ctx} panelId={id} ariaLabel={id} mode={mode} scope={scope}
    initialSize={{width:500,height:400}} minSize={{width:280,height:220}}
    header={<span>{id}</span>} onClose={()=>{}}>
    <span>{id} body</span>
  </FloatingPanel>;
}
beforeEach(()=>{
  resizeWindow(1100,800);
  for(const id of ['one','two','native','focus','cancel','tiny'])localStorage.removeItem(key(id));
});
afterEach(()=>{
  cleanup();
  for(const k of kernels.splice(0))void k.dispose();
  resizeWindow(originalWidth,originalHeight);
  for(const id of ['one','two','native','focus','cancel','tiny'])localStorage.removeItem(key(id));
});

describe('floating panel geometry',()=>{
  it('clamps any oversized or offscreen rect and is safe when the host is smaller than the configured minimum',()=>{
    const min={width:300,height:200};
    expect(fitPanel({x:-50,y:500,width:2000,height:900},{width:800,height:600},min))
      .toEqual({x:8,y:8,width:784,height:584});
    expect(centeredPanel({width:500,height:400},{width:160,height:100},min))
      .toEqual({x:8,y:8,width:144,height:84});
  });
  it('preserves the opposite edges for all eight resize directions and clamps to effective minimums',()=>{
    const start={x:200,y:160,width:500,height:400},bounds={width:1000,height:800},min={width:300,height:200};
    const expected:Record<ResizeDirection,PanelRect>={
      n:{x:200,y:180,width:500,height:380},ne:{x:200,y:180,width:530,height:380},
      e:{x:200,y:160,width:530,height:400},se:{x:200,y:160,width:530,height:420},
      s:{x:200,y:160,width:500,height:420},sw:{x:230,y:160,width:470,height:420},
      w:{x:230,y:160,width:470,height:400},nw:{x:230,y:180,width:470,height:380},
    };
    for(const direction of Object.keys(expected) as ResizeDirection[])
      expect(gestureRect(start,direction,30,20,bounds,min)).toEqual(expected[direction]);
    expect(gestureRect(start,'nw',900,900,bounds,min)).toEqual({x:400,y:360,width:300,height:200});
    expect(gestureRect(start,'move',5000,-300,bounds,min)).toEqual({x:492,y:8,width:500,height:400});
  });
});

describe('floating panel common shell',()=>{
  it('persists only completed gestures by stable ID, restores on reopen, and clamps temporarily without losing the larger geometry',()=>{
    const k=newKernel();const r=render(host(k,'one'));
    const el=panel('one'),before=rect(el);
    dragHeader(el,90,50);
    const moved=rect(el);
    expect(moved).toEqual({...before,x:before.x+90,y:before.y+50});
    const se=el.querySelector<HTMLElement>('[data-floating-panel-resize="se"]')!;
    pointer(se,'pointerdown',moved.x+moved.width-2,moved.y+moved.height-2);
    pointer(window,'pointermove',moved.x+moved.width+58,moved.y+moved.height+38);
    pointer(window,'pointerup',moved.x+moved.width+58,moved.y+moved.height+38);
    const saved=rect(el);
    expect(saved.width).toBe(moved.width+60);expect(saved.height).toBe(moved.height+40);
    expect(JSON.parse(localStorage.getItem(key('one'))!)).toEqual(saved);
    resizeWindow(300,220);
    expect(rect(el).width).toBeLessThanOrEqual(300);
    expect(rect(el).height).toBeLessThanOrEqual(220);
    expect(JSON.parse(localStorage.getItem(key('one'))!)).toEqual(saved);
    resizeWindow(1100,800);
    expect(rect(el)).toEqual(saved);
    r.unmount();
    render(host(newKernel(),'one'));
    expect(rect(panel('one'))).toEqual(saved);
  });
  it('Escape cancels a gesture without closing or writing; regular Escape closes and restores focus',()=>{
    const k=newKernel();
    function Wrapper(){
      const [open,setOpen]=useState(false);
      return <><button onClick={()=>setOpen(true)}>open</button>
        {open&&<FloatingPanel ctx={k.ctx} panelId="cancel" ariaLabel="cancel" mode="native-modal"
          initialSize={{width:500,height:400}} header={<input aria-label="search"/>} onClose={()=>setOpen(false)}>
          <input aria-label="body"/>
        </FloatingPanel>}
      </>;
    }
    render(<Wrapper/>);
    const trigger=screen.getByRole('button',{name:'open'});
    trigger.focus();fireEvent.click(trigger);
    const el=panel('cancel'),before=rect(el);
    const search=screen.getByLabelText('search');
    pointer(search,'pointerdown',before.x+100,before.y+20);
    pointer(window,'pointermove',before.x+150,before.y+60);
    pointer(window,'pointerup',before.x+150,before.y+60);
    expect(rect(el)).toEqual(before);
    const head=el.querySelector<HTMLElement>('[data-floating-panel-drag]')!;
    pointer(head,'pointerdown',before.x+12,before.y+12);
    pointer(window,'pointermove',before.x+80,before.y+75);
    expect(rect(el)).not.toEqual(before);
    fireEvent.keyDown(el,{key:'Escape'});
    expect(rect(el)).toEqual(before);expect(panel('cancel')).toBeTruthy();
    expect(localStorage.getItem(key('cancel'))).toBeNull();
    // WebView2 may dispatch native cancel after keydown, followed by a synthetic
    // backdrop click when the original mouse press is released outside the reset rect.
    fireEvent(el,new Event('cancel',{cancelable:true}));
    expect(panel('cancel')).toBeTruthy();
    pointer(window,'pointerup',before.x-20,before.y-20);
    fireEvent.click(el,{clientX:before.x-20,clientY:before.y-20,detail:1});
    expect(panel('cancel')).toBeTruthy();expect(rect(el)).toEqual(before);
    fireEvent.keyUp(el,{key:'Escape'});
    fireEvent.keyDown(el,{key:'Escape'});
    expect(panel('cancel')).toBeNull();expect(document.activeElement).toBe(trigger);
  });
  it('handles native cancel delivered before Escape keydown, then honors a separate backdrop click',()=>{
    const k=newKernel();
    function Wrapper(){
      const [open,setOpen]=useState(true);
      return open?<FloatingPanel ctx={k.ctx} panelId="cancel" ariaLabel="cancel" mode="native-modal"
        initialSize={{width:500,height:400}} header={<span>Title</span>} onClose={()=>setOpen(false)}>
        Body
      </FloatingPanel>:null;
    }
    render(<Wrapper/>);
    const el=panel('cancel'),before=rect(el);
    const head=el.querySelector<HTMLElement>('[data-floating-panel-drag]')!;
    pointer(head,'pointerdown',before.x+12,before.y+12);
    pointer(window,'pointermove',before.x+85,before.y+70);
    fireEvent(el,new Event('cancel',{cancelable:true}));
    fireEvent.keyDown(el,{key:'Escape'});
    expect(panel('cancel')).toBeTruthy();expect(rect(el)).toEqual(before);
    fireEvent.keyUp(el,{key:'Escape'});
    pointer(window,'pointerup',before.x-12,before.y-12);
    fireEvent.click(el,{clientX:before.x-12,clientY:before.y-12,detail:1});
    expect(panel('cancel')).toBeTruthy();expect(localStorage.getItem(key('cancel'))).toBeNull();
    // Next pointer press starts a new action: real outside click should still close.
    pointer(el,'pointerdown',before.x-12,before.y-12,2);
    pointer(window,'pointerup',before.x-12,before.y-12,2);
    fireEvent.click(el,{clientX:before.x-12,clientY:before.y-12,detail:1});
    expect(panel('cancel')).toBeNull();
  });
  it('keeps modeless panels independent and raises the interacted panel without losing content',()=>{
    const k=newKernel();
    render(<>{host(k,'one')}{host(k,'two')}</>);
    const a=panel('one'),b=panel('two');
    const twoBefore=rect(b);
    const layerOf=(el:HTMLElement)=>Number(el.parentElement!.style.zIndex);
    expect(layerOf(b)).toBeGreaterThan(layerOf(a));
    dragHeader(a,65,40);
    expect(layerOf(a)).toBeGreaterThan(layerOf(b));
    expect(rect(b)).toEqual(twoBefore);
    expect(screen.getByText('two body')).toBeTruthy();
    expect(localStorage.getItem(key('two'))).toBeNull();
  });
  it('supports optional collapse-to-header without losing preferred height',()=>{
    const k=newKernel();
    render(
      <FloatingPanel ctx={k.ctx} panelId="one" ariaLabel="one" mode="modeless" collapsible
        initialSize={{width:500,height:400}} minSize={{width:280,height:220}}
        header={<span>one</span>} onClose={()=>{}}>
        <span>collapsible body</span>
      </FloatingPanel>
    );
    const el=panel('one');
    expect(el.style.height).toBe('400px');
    expect(screen.getByText('collapsible body')).toBeTruthy();
    expect(el.querySelectorAll('[data-floating-panel-resize]').length).toBe(8);

    const toggle=el.querySelector<HTMLButtonElement>('[data-floating-panel-collapse]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(el.getAttribute('data-floating-panel-collapsed')).toBe('true');
    expect(el.style.height).toBe('auto');
    expect(screen.queryByText('collapsible body')).toBeNull();
    expect(el.querySelectorAll('[data-floating-panel-resize]').length).toBe(0);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(el.style.height).toBe('400px');
    expect(screen.getByText('collapsible body')).toBeTruthy();
    expect(el.querySelectorAll('[data-floating-panel-resize]').length).toBe(8);
  });
});
