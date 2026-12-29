import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { bindFolderWheel, folderWheelIntent } from '../workspace-reactflow/components/folderWheelRouting';
import { FileCoverFlow } from '@shared/FileCoverFlow';

afterEach(()=>{cleanup();document.body.replaceChildren();});
function geometry(element:HTMLElement, height=100, scrollHeight=100, top=0, width=100, scrollWidth=100){
  Object.defineProperties(element,{
    clientHeight:{configurable:true,value:height},scrollHeight:{configurable:true,value:scrollHeight},
    clientWidth:{configurable:true,value:width},scrollWidth:{configurable:true,value:scrollWidth},
    scrollTop:{configurable:true,writable:true,value:top},scrollLeft:{configurable:true,writable:true,value:0},
  });
  element.style.overflowY='auto';element.style.overflowX='auto';
  return element;
}
function branch(root:HTMLElement,extent:number,top=0){
  const region=geometry(document.createElement('div'));
  region.className='fl-rf-folder-content';
  const scroller=geometry(document.createElement('div'),100,extent,top);
  const target=document.createElement('span');scroller.append(target);region.append(scroller);root.append(region);
  return {region,scroller,target};
}
function event(target:Element, deltaY:number, init:WheelEventInit={},time?:number){
  const e=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY,...init});
  if(time!==undefined)Object.defineProperty(e,'timeStamp',{value:time});
  act(()=>target.dispatchEvent(e));return e;
}
function fixture(){
  const stage=document.createElement('div'),root=document.createElement('div');
  root.className='fl-rf-folder-split';stage.append(root);document.body.append(stage);
  const canvas=vi.fn();stage.addEventListener('wheel',canvas);
  const dispose=bindFolderWheel(root);
  return {stage,root,canvas,dispose};
}
it('routes by the actual hovered branch, never by the other pane or by the enclosing folder',()=>{
  const {root,canvas,stage,dispose}=fixture();
  const focus=branch(root,100), main=branch(root,400,100);
  const header=document.createElement('div');root.append(header);
  expect(event(focus.target,80).defaultPrevented).toBe(false);
  expect(event(focus.target,-80).defaultPrevented).toBe(false);
  expect(canvas).toHaveBeenCalledTimes(2);
  expect(main.scroller.scrollTop).toBe(100);

  expect(event(main.target,80).defaultPrevented).toBe(true);
  expect(main.scroller.scrollTop).toBe(180);expect(focus.scroller.scrollTop).toBe(0);
  expect(canvas).toHaveBeenCalledTimes(2);
  geometry(main.scroller,100,100);geometry(focus.scroller,100,400,90);
  expect(event(main.target,60).defaultPrevented).toBe(false);
  expect(focus.scroller.scrollTop).toBe(90);
  expect(event(focus.target,-60).defaultPrevented).toBe(true);
  expect(focus.scroller.scrollTop).toBe(30);expect(main.scroller.scrollTop).toBe(0);
  event(header,50);event(stage,50);
  expect(canvas).toHaveBeenCalledTimes(5);
  dispose();expect(event(focus.target,60).defaultPrevented).toBe(false);
  expect(canvas).toHaveBeenCalledTimes(6);
});
it('contains wheel in the closest actual scroll viewport even at both exhausted ends',()=>{
  const {root,canvas,dispose}=fixture();
  const {region,scroller,target}=branch(root,200,90);
  geometry(region,100,220,30);
  expect(event(target,35).defaultPrevented).toBe(true);expect(scroller.scrollTop).toBe(100);
  expect(region.scrollTop).toBe(30);expect(canvas).not.toHaveBeenCalled();
  expect(event(target,35).defaultPrevented).toBe(true);
  expect(event(target,80).defaultPrevented).toBe(true);
  expect(region.scrollTop).toBe(30);expect(scroller.scrollTop).toBe(100);
  expect(canvas).not.toHaveBeenCalled();
  expect(event(target,-120).defaultPrevented).toBe(true);expect(scroller.scrollTop).toBe(0);
  expect(event(target,-200).defaultPrevented).toBe(true);
  expect(event(target,-10).defaultPrevented).toBe(true);
  expect(scroller.scrollTop).toBe(0);expect(region.scrollTop).toBe(30);expect(canvas).not.toHaveBeenCalled();
  // Content changes can remove the inner overflow. Now the enclosing actual
  // scroll viewport (not a sibling) owns the wheel.
  geometry(scroller,100,100);
  expect(event(target,80).defaultPrevented).toBe(true);expect(region.scrollTop).toBe(110);
  expect(canvas).not.toHaveBeenCalled();
  dispose();
});
it('contains wheel on top and bottom of one overflowing branch without affecting its independent sibling',()=>{
  const {root,canvas,dispose}=fixture();
  const focus=branch(root,350,0),main=branch(root,420,320);
  expect(event(focus.target,-120).defaultPrevented).toBe(true);
  expect(event(main.target,120).defaultPrevented).toBe(true);
  expect(focus.scroller.scrollTop).toBe(0);expect(main.scroller.scrollTop).toBe(320);
  expect(canvas).not.toHaveBeenCalled();
  expect(event(main.target,-70).defaultPrevented).toBe(true);
  expect(main.scroller.scrollTop).toBe(250);expect(focus.scroller.scrollTop).toBe(0);
  expect(event(focus.target,70).defaultPrevented).toBe(true);
  expect(focus.scroller.scrollTop).toBe(70);expect(main.scroller.scrollTop).toBe(250);
  expect(canvas).not.toHaveBeenCalled();dispose();
});
it('preserves pinch modifiers and directional horizontal, line/page input',()=>{
  const {root,canvas,dispose}=fixture();
  const {scroller,target}=branch(root,800,80);
  geometry(scroller,100,800,80,100,500);
  scroller.style.lineHeight='18px';
  event(target,50,{ctrlKey:true});event(target,-50,{metaKey:true});
  expect(scroller.scrollTop).toBe(80);expect(canvas).toHaveBeenCalledTimes(2);
  event(target,2,{deltaMode:1});expect(scroller.scrollTop).toBe(116);
  event(target,1,{deltaMode:2});expect(scroller.scrollTop).toBe(216);
  event(target,30,{shiftKey:true});expect(scroller.scrollLeft).toBe(30);expect(scroller.scrollTop).toBe(216);
  event(target,1,{deltaX:40});expect(scroller.scrollLeft).toBe(70);
  event(target,0,{deltaX:600});expect(scroller.scrollLeft).toBe(400);
  expect(event(target,0,{deltaX:25}).defaultPrevented).toBe(true);
  expect(scroller.scrollLeft).toBe(400);expect(scroller.scrollTop).toBe(216);
  event(target,0,{deltaX:-500});expect(scroller.scrollLeft).toBe(0);
  expect(event(target,-25,{shiftKey:true}).defaultPrevented).toBe(true);
  expect(scroller.scrollLeft).toBe(0);
  // A vertical-only viewport contains Shift/trackpad input on the unavailable
  // axis rather than allowing a surprising canvas zoom.
  geometry(scroller,100,800,216);
  expect(event(target,0,{deltaX:30}).defaultPrevented).toBe(true);
  expect(scroller.scrollTop).toBe(216);expect(scroller.scrollLeft).toBe(0);
  expect(canvas).toHaveBeenCalledTimes(2);
  expect(folderWheelIntent({deltaX:0,deltaY:0,deltaMode:0,shiftKey:false,ctrlKey:false,metaKey:false})).toBeNull();
  dispose();
});
it('allows a compact cover to advance only while another cover exists, then yields to canvas',()=>{
  const choose=vi.fn();
  const cards=['a','b'];
  const view=render(<div className="fl-rf-folder-split"><div className="fl-rf-folder-content">
    <FileCoverFlow items={cards} cover={id=>({id,name:id})} variant="compact" canvasWheelBoundary onChoose={choose}/>
  </div></div>);
  const root=view.container.querySelector<HTMLElement>('.fl-rf-folder-split')!;
  const canvas=vi.fn();view.container.addEventListener('wheel',canvas);
  const dispose=bindFolderWheel(root);
  const scene=()=>view.container.querySelector<HTMLElement>('.fl-cover-scene')!;
  expect(scene().classList.contains('nowheel')).toBe(false);
  event(scene(),-30,{},1000);expect(canvas).toHaveBeenCalledTimes(1);expect(choose).not.toHaveBeenCalled();
  event(scene(),30,{},1300);expect(choose).toHaveBeenCalledWith('b',undefined);expect(canvas).toHaveBeenCalledTimes(1);
  event(scene(),30,{},1600);expect(canvas).toHaveBeenCalledTimes(2);
  event(scene(),-30,{},1900);expect(choose).toHaveBeenLastCalledWith('a',undefined);
  event(scene(),30,{ctrlKey:true},2200);expect(canvas).toHaveBeenCalledTimes(3);
  dispose();
});