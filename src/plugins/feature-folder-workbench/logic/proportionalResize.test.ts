import { describe, expect, it } from 'vitest';
import { decodeLayout, layoutFrames, MIN_PANE_HEIGHT, MIN_PANE_WIDTH, TOP_LEVEL_GAP } from './layout';
import { BODY, MAX_EXTENT, type FolderPane, type WorkbenchLayout } from './layoutModel';
import { resizeEdge, resizeProportional } from './proportionalResize';

const pane=(id:string,path:string,nested?:FolderPane['nested']):FolderPane=>({kind:'folder',id,path,
  view:{thumbnailSize:92,scrollTop:33},...(nested?{nested}:{})});
/** Fixed root gutters, an irregular top/bottom row, nested split and child/subchild. */
function fixture(bottomWidth=500):WorkbenchLayout {
  const sub=pane('sub','C:/P/A/sub',{kind:'split',id:'grand',axis:'y',cut:200,first:BODY,
    second:pane('grandchild','C:/P/A/sub/grandchild')});
  const a=pane('A','C:/P/A',{kind:'split',id:'child',axis:'x',cut:400,crossDifference:100,first:BODY,second:sub});
  const layout:WorkbenchLayout={version:1,width:1036,height:816,root:{kind:'split',id:'rows',axis:'y',cut:500,
    crossDifference:1036-bottomWidth,gap:TOP_LEVEL_GAP,
    first:{kind:'split',id:'columns',axis:'x',cut:720,crossDifference:150,gap:TOP_LEVEL_GAP,
      first:a,second:pane('B','C:/P/B')},second:pane('C','D:/Elsewhere')}};
  expect(decodeLayout(layout)).not.toBeNull();
  return layout;
}
const frames=(layout:WorkbenchLayout)=>new Map(layoutFrames(layout).panes.map(f=>[f.pane.id,f]));
const rect=(layout:WorkbenchLayout,id:string)=>frames(layout).get(id)!.rect;
const sameFactors=(before:WorkbenchLayout,after:WorkbenchLayout,factor:number)=>{
  const next=frames(after);
  for(const old of layoutFrames(before).panes){
    const p=next.get(old.pane.id)!;
    expect(p.rect.width/old.rect.width).toBeCloseTo(factor,9);
    expect(p.rect.height/old.rect.height).toBeCloseTo(factor,9);
    expect(p.pane.view).toEqual(old.pane.view);
    expect(p.parentId).toBe(old.parentId);
    expect(p.pane.path).toBe(old.pane.path);
  }
};
describe('corner ratio and actual ragged edge geometry',()=>{
  it('scales each leaf and nested body with the same factor and retains every fixed gap',()=>{
    const before=fixture(),next=resizeProportional(before,1546,1216);
    sameFactors(before,next,1.5);
    expect(next.width).toBeCloseTo(1546,7);expect(next.height).toBeCloseTo(1216,7);
    expect(rect(next,'A').x).toBe(0);expect(rect(next,'A').y).toBe(0);
    expect(rect(next,'B').x-(rect(next,'sub').x+rect(next,'sub').width)).toBeCloseTo(16,7);
    expect(rect(next,'C').y-(rect(next,'A').y+rect(next,'A').height)).toBeCloseTo(16,7);
    expect(rect(next,'sub').x-(rect(next,'A').x+rect(next,'A').width)).toBeCloseTo(0,7);
    expect(layoutFrames(next).dividers.map(d=>d.gap)).toEqual([16,16,0,0]);
    expect(decodeLayout(JSON.parse(JSON.stringify(next)))).toEqual(next);
  });
  it('does not skew any grid when the pointer direction changes mid-gesture',()=>{
    const before=fixture();
    const w=before.width*.2,h=before.height*.2;
    const left=resizeProportional(before,before.width+w-.001,before.height+h);
    const right=resizeProportional(before,before.width+w+.001,before.height+h);
    expect(Math.abs(left.width-right.width)).toBeLessThan(.01);
    expect(Math.abs(left.height-right.height)).toBeLessThan(.01);
    // A one-axis keyboard/drag request still scales the other dimension.
    const after=resizeProportional(before,before.width+64,before.height);
    expect(after.width).toBeCloseTo(before.width+64,7);
    expect(after.height).toBeGreaterThan(before.height);
    const factor=rect(after,'A').width/rect(before,'A').width;
    sameFactors(before,after,factor);
    expect(resizeProportional(before,before.width,before.height)).toBe(before);
  });
  it('clamps once using the tightest visible grid rather than stretching one small pane',()=>{
    const before=fixture(),tiny=resizeProportional(before,0,0);
    sameFactors(before,tiny,.9);
    expect(rect(tiny,'sub').height).toBeCloseTo(MIN_PANE_HEIGHT,7);
    expect(rect(tiny,'grandchild').height).toBeCloseTo(MIN_PANE_HEIGHT,7);
    expect(decodeLayout(JSON.parse(JSON.stringify(tiny)))).not.toBeNull();
    const huge=resizeProportional(before,9e8,9e8);
    expect(huge.width).toBeLessThanOrEqual(MAX_EXTENT);
    expect(huge.height).toBeLessThanOrEqual(MAX_EXTENT);
    sameFactors(before,huge,rect(huge,'A').width/rect(before,'A').width);
    expect(decodeLayout(JSON.parse(JSON.stringify(huge)))).not.toBeNull();
  });
  it('right/bottom edges only touch their actual outside-most leaves',()=>{
    const before=fixture();
    const right=resizeEdge(before,'x',before.width+100);
    for(const id of ['A','sub','grandchild','C'])expect(rect(right,id)).toEqual(rect(before,id));
    expect(rect(right,'B')).toEqual({...rect(before,'B'),width:400});
    expect(right.width).toBe(before.width+100);expect(right.height).toBe(before.height);
    const bottom=resizeEdge(before,'y',before.height+80);
    for(const id of ['A','sub','grandchild','B'])expect(rect(bottom,id)).toEqual(rect(before,id));
    expect(rect(bottom,'C')).toEqual({...rect(before,'C'),height:380});
    expect(decodeLayout(JSON.parse(JSON.stringify(right)))).toEqual(right);
    expect(decodeLayout(JSON.parse(JSON.stringify(bottom)))).toEqual(bottom);
  });
  it('a shared edge changes every touching row and shrink cannot damage a shorter branch',()=>{
    const before=fixture(1036),right=resizeEdge(before,'x',1136);
    expect(rect(right,'B').width).toBe(400);
    expect(rect(right,'C').width).toBe(1136);
    expect(rect(right,'A')).toEqual(rect(before,'A'));
    const short=fixture(1000),limited=resizeEdge(short,'x',700);
    expect(limited.width).toBe(1000);
    expect(rect(limited,'C')).toEqual(rect(short,'C'));
    const more=resizeEdge(limited,'x',700);
    expect(rect(more,'B').width).toBe(MIN_PANE_WIDTH);
    expect(more.width).toBe(976);
    expect(rect(more,'C').width).toBe(976);
    expect(decodeLayout(more)).not.toBeNull();
  });
  it('works for an empty workbench, preserves visible historical settings, rejects non-finite targets',()=>{
    const empty={version:1 as const,width:960,height:640,root:null};
    const one=resizeProportional(empty,1440,960);
    expect(one).toEqual({...empty,width:1440,height:960});
    expect(resizeEdge(empty,'y',0)).toEqual({...empty,height:MIN_PANE_HEIGHT});
    expect(resizeProportional(empty,NaN,0)).toBe(empty);
    expect(resizeEdge(empty,'x',Infinity)).toBe(empty);
  });
});
