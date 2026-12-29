import {describe, expect, it} from 'vitest';
import { createLayout, decodeLayout, expandChild, insertPane, layoutFrames, removePane,
  resizeDivider, setPaneView, type FolderPane, type WorkbenchLayout } from './layout';
import {MAX_EXTENT} from './layoutModel';

const pane=(id:string,path:string):FolderPane=>({kind:'folder',id,path});
const a=pane('a','C:/A'), b=pane('b','C:/B'), c=pane('c','C:/C');
const one=pane('one','C:/A/1'), two=pane('two','C:/A/2'), deep=pane('deep','C:/A/1/sub');
function base(){
  const left=insertPane(createLayout(),a,{kind:'empty'});
  const right=insertPane(left,b,{kind:'pane',paneId:'a',side:'right'});
  return insertPane(right,c,{kind:'outer',side:'bottom'});
}
const frame=(l:WorkbenchLayout,id:string)=>layoutFrames(l).panes.find(f=>f.pane.id===id)!;
const rect=(l:WorkbenchLayout,id:string)=>frame(l,id).rect;
const persisted=(l:WorkbenchLayout)=>decodeLayout(JSON.parse(JSON.stringify(l)))!;
describe('adjacent folder expansion',()=>{
  it('preserves parent and every previous grid on multi-sibling and deep expansion; releases exact occupied space out of order',()=>{
    const start=base(), first=expandChild(start,'a',one);
    const second=expandChild(first,'a',two);
    const third=persisted(expandChild(second,'one',deep));
    for(const stage of [first,second,third]) {
      expect(rect(stage,'a')).toEqual(rect(start,'a'));
      expect(rect(stage,'c')).toEqual(rect(start,'c'));
      expect(rect(stage,'b')).toEqual({...rect(start,'b'),x:rect(start,'b').x+stage.width-start.width});
    }
    expect(third.width).toBe(start.width+960);
    expect(rect(third,'one')).toEqual(rect(first,'one'));
    expect(rect(third,'two')).toEqual({...rect(second,'two'),x:rect(second,'two').x+320});
    const closedParent=removePane(third,'one');
    expect(frame(closedParent,'deep')).toBeUndefined();
    expect(closedParent.width).toBe(start.width+320);
    expect(rect(closedParent,'two')).toEqual(rect(first,'one'));
    const closed=removePane(persisted(closedParent),'two');
    expect(closed.width).toBe(start.width);
    for(const id of ['a','b','c']) expect(rect(closed,id)).toEqual(rect(start,id));
  });
  it.each(['left','right','top','bottom'] as const)('extends toward %s and retains explicitly resized surviving grids on close',side=>{
    const start=base(), expanded=expandChild(start,'a',one,side);
    const bounds=rect(start,'a'), body=rect(expanded,'a'), child=rect(expanded,'one');
    expect([body.width,body.height]).toEqual([bounds.width,bounds.height]);
    if(side==='left') expect(child.x+child.width).toBe(body.x);
    if(side==='right') expect(body.x+body.width).toBe(child.x);
    if(side==='top') expect(child.y+child.height).toBe(body.y);
    if(side==='bottom') expect(body.y+body.height).toBe(child.y);
    const divider=layoutFrames(expanded).dividers.find(d=>!d.gap)!;
    const resized=resizeDivider(expanded,divider.id,divider.position+32,0);
    const closed=persisted(removePane(resized,'one'));
    const reopened=expandChild(closed,'a',one);
    for(const id of ['a','b','c','one'])expect(rect(reopened,id)).toEqual(rect(resized,id));
    expect(rect(closed,'a').width).toBe(rect(resized,'a').width);
    expect(rect(closed,'a').height).toBe(rect(resized,'a').height);
  });
  it('two orthogonal branches share slack instead of undoing a sibling expansion; retains view and exact root on close',()=>{
    const start=setPaneView(base(),'a',{scrollTop:81,thumbnailSize:92});
    const rootRight=expandChild(start,'a',one);
    const bottomRight=expandChild(rootRight,'c',pane('else','C:/C/other'));
    expect(bottomRight.width).toBe(rootRight.width);
    const closedTop=removePane(bottomRight,'one');
    expect(closedTop.width).toBe(bottomRight.width);
    expect(rect(closedTop,'b')).toEqual(rect(start,'b'));
    expect(rect(closedTop,'else')).toEqual(rect(bottomRight,'else'));
    const closed=removePane(closedTop,'else');
    for(const id of ['a','b','c'])expect(rect(closed,id)).toEqual(rect(start,id));
    expect(frame(closed,'a').pane.view).toEqual({scrollTop:81,thumbnailSize:92});
    expect(persisted(closed)).toEqual(closed);
  });
  it('reopens a middle sibling next to its remembered live anchor instead of reordering the strip',()=>{
    const more=pane('more','C:/A/3');
    const old=expandChild(expandChild(expandChild(base(),'a',one),'a',two),'a',more);
    const restored=expandChild(persisted(removePane(old,'two')),'a',two);
    for(const id of ['a','b','c','one','two','more'])expect(rect(restored,id)).toEqual(rect(old,id));
  });
  it('reads legacy no-offset panes unchanged and rejects oversize writes and invalid saved inset/size',()=>{
    const original=base(), old=persisted(original);
    expect(old).toEqual(original);
    const huge=insertPane(createLayout(MAX_EXTENT,640),a,{kind:'empty'});
    expect(expandChild(huge,'a',one,'right')).toBe(huge);
    expect(decodeLayout({...old,root:{...old.root,crossDifference:MAX_EXTENT}})).toBeNull();
    const bad=removePane(expandChild(huge,'a',one,'bottom'),'one');
    expect(decodeLayout({...bad,root:{...a,collapsed:[{path:one.path,side:'right',ratio:.5,size:{width:-1,height:500}}]}})).toBeNull();
  });
});
