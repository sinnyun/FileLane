import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { uiQuicklookPlugin } from '../index';
import { getFirstSelectedItem, isCanvasQuickLookTarget } from './hotkey';

function file(id: string, overrides: Partial<CanvasItem>={}): CanvasItem {
  return { id, kind:'file', title:'测试文件', sourcePath:'C:/synthetic/file.txt', archiveSource:null,
    mimeType:null, position:{x:0,y:0},size:{width:100,height:100},rotation:0,zIndex:0,
    parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{},...overrides };
}
function fixture(items:CanvasItem[], ids:string[]) {
  let dispose:()=>void=()=>{};
  const selection=new Set(ids);
  const invoke=vi.fn(async ()=>({sent:true}));
  const ctx={
    effect:(callback:()=>()=>void)=>{dispose=callback();},
    canvasState:{getState:()=>({selection,items:new Map(items.map(i=>[i.id,i]))})},
    bridge:{invoke},
    ui:{registerToolbarAction:()=>()=>{}, registerOmniModal:()=>()=>{},pushToast:vi.fn()},
    on:()=>()=>{},
  } as unknown as Context;
  uiQuicklookPlugin.apply(ctx);
  const outer=document.createElement('section');const canvas=document.createElement('div');canvas.className='fl-workspace-canvas-wrap';
  const node=document.createElement('div');node.tabIndex=0;canvas.append(node);outer.append(canvas);document.body.append(outer);
  return {ctx,selection,invoke,outer,canvas,node,cleanup:()=>{dispose();outer.remove();}};
}
function press(target: EventTarget, extra: KeyboardEventInit={}) {
  const event=new KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true,cancelable:true,...extra});
  target.dispatchEvent(event);return event;
}
let cleanup=()=>{};
afterEach(()=>{cleanup();cleanup=()=>{};});
describe('system QuickLook canvas shortcut',()=>{
  it('consumes visible standalone file Space before pan, one system request per press',()=>{
    const f=fixture([file('a')],['a']);cleanup=f.cleanup;
    const event=press(f.node);
    expect(event.defaultPrevented).toBe(true);
    expect(f.invoke).toHaveBeenCalledWith(IPC_COMMANDS.HOST_SYSTEM_QUICKLOOK,{path:'C:/synthetic/file.txt'});
    expect(press(f.node,{repeat:true}).defaultPrevented).toBe(true);
    expect(f.invoke).toHaveBeenCalledTimes(1);
  });
  it('preserves pan, text input, modifiers, local folder grid selection and hidden workspaces',()=>{
    const f=fixture([file('a'),file('b')],['a','b']);cleanup=f.cleanup;
    expect(press(f.node).defaultPrevented).toBe(false);
    f.selection.delete('b');
    expect(press(f.node,{ctrlKey:true}).defaultPrevented).toBe(false);
    const input=document.createElement('input');f.node.append(input);
    expect(press(input).defaultPrevented).toBe(false);
    const folder=document.createElement('div');folder.className='fl-rf-folder-content';f.node.append(folder);
    expect(isCanvasQuickLookTarget(folder)).toBe(false);
    expect(press(folder).defaultPrevented).toBe(false);
    f.outer.hidden=true;
    expect(press(document.body).defaultPrevented).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('ignores non-file nodes, virtual archive entries and missing source paths',()=>{
    const f=fixture([file('note',{kind:'note'}),file('virtual',{archiveSource:{archivePath:'C:/synthetic/archive.zip',entryPath:'test.jpg'} as CanvasItem['archiveSource']}),file('no',{sourcePath:null})],['note']);cleanup=f.cleanup;
    expect(getFirstSelectedItem(f.ctx)).toBeNull();expect(press(f.node).defaultPrevented).toBe(false);
    f.selection.clear();f.selection.add('virtual');expect(getFirstSelectedItem(f.ctx)).toBeNull();
    f.selection.clear();f.selection.add('no');expect(getFirstSelectedItem(f.ctx)).toBeNull();
    expect(f.invoke).not.toHaveBeenCalled();
  });
});
