import { describe, expect, it } from 'vitest';
import { collapsedOverlayPosition } from '../feature-folder-container/logic/overlayPlacement';

const host={left:150,top:120,width:1000,height:600};
const card={width:240,height:120};
describe('collapsed container card position',()=>{
  it('preserves the original corner if no toolbar intersects it',()=>{
    expect(collapsedOverlayPosition(host,card,null)).toEqual({x:12,y:12});
    expect(collapsedOverlayPosition(host,card,{left:650,top:150,width:400,height:30})).toEqual({x:12,y:12});
  });
  it('moves only the card to the opposite side when a folder toolbar overlaps its default position',()=>{
    const toolbar={left:host.left+10,top:host.top+40,width:440,height:30};
    expect(collapsedOverlayPosition(host,card,toolbar)).toEqual({x:748,y:12});
    expect(collapsedOverlayPosition(host,card,null)).toEqual({x:12,y:12});
  });
  it('moves below a wide toolbar that spans both corners and stays inside the host',()=>{
    const toolbar={left:host.left,top:host.top+90,width:host.width,height:36};
    const p=collapsedOverlayPosition(host,card,toolbar);
    expect(p).toEqual({x:12,y:131});
    expect(p.y+card.height).toBeLessThanOrEqual(host.height-12);
  });
});
