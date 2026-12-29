import { cleanup, fireEvent, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { bindMarqueeSelection, marqueeScrollbarHit } from './marqueeSelection';

const disposers: (()=>void)[] = [];
afterEach(()=>{for(const dispose of disposers.splice(0))dispose();cleanup();document.body.replaceChildren();vi.useRealTimers();});
function geometry(el:HTMLElement, x:number,y:number,w:number,h:number, scale=1, scrollHeight=h){
  el.getBoundingClientRect=()=>new DOMRect(x,y,w*scale,h*scale);
  Object.defineProperties(el,{clientWidth:{configurable:true,value:w},clientHeight:{configurable:true,value:h},
    offsetWidth:{configurable:true,value:w},offsetHeight:{configurable:true,value:h},
    scrollWidth:{configurable:true,value:w},scrollHeight:{configurable:true,value:scrollHeight}});
}
function fixture(initial:string[]=[], scale=1){
  const viewport=document.createElement('div');viewport.tabIndex=-1;document.body.append(viewport);
  viewport.style.overflow='auto';geometry(viewport,100,100,200,140,scale);
  const items=(key:string,x:number,y:number)=>{
    const el=document.createElement('span');el.dataset.marqueeKey=key;viewport.append(el);
    el.getBoundingClientRect=()=>new DOMRect(100+(x-viewport.scrollLeft)*scale,100+(y-viewport.scrollTop)*scale,35*scale,35*scale);
    return el;
  };
  let selection=initial,scope='first';
  const calls=vi.fn((keys:string[],_el:HTMLElement,phase:string)=>{if(phase==='commit')selection=keys;});
  disposers.push(bindMarqueeSelection(viewport,{
    resolveViewport:e=>e.target===viewport?viewport:null,itemSelector:'[data-marquee-key]',itemKey:el=>el.dataset.marqueeKey,
    getSelection:()=>selection,onSelectionChange:calls,scope:()=>scope,
  }));
  const send=(type:'down'|'move'|'up',x:number,y:number,mods:PointerEventInit={})=>{
    const args={clientX:100+x*scale,clientY:100+y*scale,button:0,pointerId:1,pointerType:'mouse',...mods};
    if(type==='down')fireEvent.pointerDown(viewport,args);
    else if(type==='move')fireEvent.pointerMove(window,args);
    else fireEvent.pointerUp(window,args);
  };
  return {viewport,items,send,calls,selection:()=>selection,setScope:(value:string)=>scope=value};
}
it('selects intersected real item keys at canvas zoom and consumes drag-only clicks',()=>{
  const f=fixture(['previous'],0.5);f.items('a',20,20);f.items('b',80,70);f.items('outside',150,80);
  const click=vi.fn(),dbl=vi.fn();f.viewport.addEventListener('click',click);f.viewport.addEventListener('dblclick',dbl);
  f.send('down',5,5);f.send('move',7,7);expect(document.querySelector('[data-marquee-overlay]')).toBeNull();
  f.send('move',125,110);expect(document.querySelector('[data-marquee-overlay]')).toBeTruthy();
  f.send('up',125,110);
  expect(f.selection()).toEqual(['a','b']);
  expect(document.querySelector('[data-marquee-overlay]')).toBeNull();
  fireEvent.click(f.viewport);fireEvent.doubleClick(f.viewport);expect(click).not.toHaveBeenCalled();expect(dbl).not.toHaveBeenCalled();
  f.send('down',5,5);f.send('up',5,5);fireEvent.click(f.viewport);expect(click).toHaveBeenCalledOnce();
});
it('supports additive and toggle selection and Esc cancellation without touching the original selection',()=>{
  const f=fixture(['old','a']);f.items('a',20,20);f.items('b',80,70);
  f.send('down',5,5,{shiftKey:true});f.send('move',125,110);f.send('up',125,110);
  expect(f.selection()).toEqual(['old','a','b']);
  f.send('down',5,5,{ctrlKey:true});f.send('move',60,60);f.send('up',60,60);
  expect(f.selection()).toEqual(['old','b']);
  f.send('down',5,5);f.send('move',125,110);fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(f.calls.mock.lastCall?.[2]).toBe('cancel');expect(f.selection()).toEqual(['old','b']);
  expect(document.querySelector('[data-marquee-overlay]')).toBeNull();
  f.send('down',5,5);f.send('move',125,110);f.setScope('different');f.send('up',125,110);
  expect(f.calls.mock.lastCall?.[2]).toBe('cancel');expect(f.selection()).toEqual(['old','b']);
});
it('autoscrolls a virtual viewport and retains intersecting identities after their rows unmount',()=>{
  vi.useFakeTimers();
  const f=fixture();geometry(f.viewport,100,100,200,140,1,480);
  const a=f.items('a',25,25),b=f.items('b',25,100);
  f.send('down',5,5);f.send('move',100,139);
  const first=f.calls.mock.lastCall?.[0];expect(first).toEqual(['a','b']);
  act(()=>{vi.advanceTimersByTime(130);});
  expect(f.viewport.scrollTop).toBeGreaterThan(0);
  a.remove();b.remove();f.items('c',25,160);f.items('d',25,230);
  act(()=>{vi.advanceTimersByTime(160);});
  f.send('up',100,139);
  expect(f.selection()).toEqual(['a','b','c','d']);
  expect(document.querySelector('[data-marquee-overlay]')).toBeNull();
});
it('a native zoomed scrollbar is never a marquee starting surface',()=>{
  const f=fixture([],0.5);geometry(f.viewport,100,100,200,140,0.5,480);
  Object.defineProperty(f.viewport,'clientWidth',{configurable:true,value:188});
  expect(marqueeScrollbarHit(f.viewport,198,130)).toBe(true);
  f.send('down',198,60);f.send('move',40,110);f.send('up',40,110);
  expect(f.calls).not.toHaveBeenCalled();
});
