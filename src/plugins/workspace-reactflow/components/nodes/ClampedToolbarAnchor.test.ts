import { describe,expect,it } from 'vitest';
import { clampNodeToolbar } from './ClampedToolbarAnchor';
describe('selected node toolbar stays inside actual canvas',()=>{
  const canvas={left:360,top:130,width:800,height:650};
  it('preserves the unmodified screen anchor when already inside',()=>{
    expect(clampNodeToolbar({left:400,top:150,width:500,height:40},canvas)).toEqual({x:0,y:0});
  });
  it('clamps left and top rails without changing node/world positions',()=>{
    expect(clampNodeToolbar({left:240,top:90,width:650,height:40},canvas)).toEqual({x:128,y:48});
  });
  it('clamps right and bottom boundaries as the viewport changes',()=>{
    expect(clampNodeToolbar({left:960,top:760,width:300,height:50},canvas)).toEqual({x:-108,y:-38});
  });
  it('pins oversized measured toolbar to the usable edge (CSS wraps it)',()=>{
    expect(clampNodeToolbar({left:700,top:90,width:900,height:100},canvas)).toEqual({x:-332,y:48});
  });
});
