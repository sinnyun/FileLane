import { describe, expect, it } from 'vitest';
import { createLayout, decodeLayout, expandChild, insertPane, layoutFrames, MIN_PANE_WIDTH, MIN_PANE_HEIGHT, movePane, resizeDivider, resizeOuter, TOP_LEVEL_GAP } from './layout';
import type { FolderPane, WorkbenchLayout } from './layout';
const a:FolderPane={kind:'folder',id:'A',path:'F:/p/A'};
const b:FolderPane={kind:'folder',id:'B',path:'F:/p/B'};
const c:FolderPane={kind:'folder',id:'C',path:'F:/p/C'};
const bounds=(layout:WorkbenchLayout,id:string)=>layoutFrames(layout).panes.find(f=>f.pane.id===id)!;
const make=(width=960,height=640)=>insertPane(insertPane(createLayout(width,height),a,{kind:'empty'}),b,{kind:'pane',paneId:a.id,side:'right'});
describe('top-level workbench spacing',()=>{
  it('reserves a real world-unit strip horizontally and vertically, with no outer margin',()=>{
    const horizontal=make();
    const left=bounds(horizontal,'A').rect,right=bounds(horizontal,'B').rect;
    expect(left.x).toBe(0);
    expect(right.x-left.x-left.width).toBe(TOP_LEVEL_GAP);
    expect(right.x+right.width).toBe(horizontal.width);
    const vertical=insertPane(horizontal,c,{kind:'pane',paneId:'A',side:'bottom'});
    const top=bounds(vertical,'A').rect,bottom=bounds(vertical,'C').rect;
    expect(bottom.y-top.y-top.height).toBe(TOP_LEVEL_GAP);
    expect(bounds(vertical,'B').rect).toEqual(right);
    const items=layoutFrames(vertical);
    const content=items.panes.reduce((sum,f)=>sum+f.rect.width*f.rect.height,0);
    const gaps=items.dividers.reduce((sum,d)=>sum+d.gap*(d.axis==='x'?d.rect.height:d.rect.width),0);
    expect(content+gaps).toBeCloseTo(vertical.width*vertical.height);
  });
  it('keeps parent and child grids touching while the whole parent group has its gap from another root',()=>{
    const prior=make();
    const withChild=expandChild(prior,'A',{kind:'folder',id:'H',path:a.path+'/history'},'bottom');
    const body=bounds(withChild,'A').rect,child=bounds(withChild,'H').rect;
    expect(child.y-body.y-body.height).toBe(0);
    expect(bounds(withChild,'B').rect).toEqual(bounds(prior,'B').rect);
    expect(bounds(withChild,'B').rect.x-bounds(withChild,'A').groupRect.width).toBe(TOP_LEVEL_GAP);
    const nestedDivider=layoutFrames(withChild).dividers.find(d=>d.axis==='y')!;
    expect(nestedDivider.gap).toBe(0);
  });
  it('drags the separator center in world units and clamps real content sizes',()=>{
    const prior=make();
    const divider=layoutFrames(prior).dividers[0]!;
    expect(divider.position).toBe(bounds(prior,'A').rect.width+TOP_LEVEL_GAP/2);
    const changed=resizeDivider(prior,divider.id,600,0);
    expect(bounds(changed,'A').rect.width).toBe(600-TOP_LEVEL_GAP/2);
    expect(bounds(changed,'B').rect.x).toBe(600+TOP_LEVEL_GAP/2);
    const shrunk=resizeOuter(changed,0,0);
    expect(shrunk.width).toBe(MIN_PANE_WIDTH*2+TOP_LEVEL_GAP);
    expect(shrunk.height).toBe(MIN_PANE_HEIGHT);
    expect(bounds(shrunk,'A').rect.width).toBe(MIN_PANE_WIDTH);
    expect(bounds(shrunk,'B').rect.width).toBe(MIN_PANE_WIDTH);
  });
  it('grows a new outer strip without changing existing pane rectangles',()=>{
    const before=make();
    const add=insertPane(before,c,{kind:'outer',side:'right'});
    expect(bounds(add,'C').rect.x-before.width).toBe(TOP_LEVEL_GAP);
    for(const id of ['A','B'])expect(bounds(add,id).rect).toEqual(bounds(before,id).rect);
    const swapped=movePane(add,'A',{kind:'pane',paneId:'B',side:'center'});
    expect(bounds(swapped,'A').rect).toEqual(bounds(add,'B').rect);
    expect(bounds(swapped,'B').rect).toEqual(bounds(add,'A').rect);
  });
  it('upgrades old zero-gap layouts proportionally exactly once, retaining the original outer rectangle',()=>{
    const old={version:1,width:960,height:640,root:{kind:'split',id:'legacy',axis:'x',cut:480,first:a,second:b}};
    const loaded=decodeLayout(old)!;
    expect(loaded.width).toBe(960);
    expect(bounds(loaded,'A').rect.width).toBe(472);
    expect(bounds(loaded,'B').rect.x).toBe(488);
    expect(decodeLayout(JSON.parse(JSON.stringify(loaded)))).toEqual(loaded);
    expect(old.root.cut).toBe(480);
  });
  it('extends an old tight layout only by the unavoidable gap while keeping usable sizes',()=>{
    const old={version:1,width:480,height:180,root:{kind:'split',id:'legacy',axis:'x',cut:240,first:a,second:b}};
    const loaded=decodeLayout(old)!;
    expect(loaded.width).toBe(480+TOP_LEVEL_GAP);
    expect(loaded.height).toBe(180);
    expect(bounds(loaded,'A').rect).toEqual({x:0,y:0,width:240,height:180});
    expect(bounds(loaded,'B').rect).toEqual({x:240+TOP_LEVEL_GAP,y:0,width:240,height:180});
    expect(decodeLayout(JSON.parse(JSON.stringify(loaded)))).toEqual(loaded);
  });
});
