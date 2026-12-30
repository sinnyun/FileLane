type Rect = { left: number; top: number; width: number; height: number };
type Point = { x: number; y: number };
const INSET = 12;
const CLEARANCE = 5;

/** Keep the collapsed-container card reachable without covering a selected node toolbar. */
export function collapsedOverlayPosition(host: Rect, card: Pick<Rect,'width'|'height'>, toolbar: Rect|null):Point {
  const origin={x:INSET,y:INSET};
  if(!toolbar||!host.width||!host.height||!card.width||!card.height)return origin;
  const maxX=Math.max(INSET,host.width-card.width-INSET), maxY=Math.max(INSET,host.height-card.height-INSET);
  const clamp=(value:number,max:number)=>Math.max(INSET,Math.min(max,value));
  const left=toolbar.left-host.left-CLEARANCE, top=toolbar.top-host.top-CLEARANCE;
  const right=left+toolbar.width+2*CLEARANCE, bottom=top+toolbar.height+2*CLEARANCE;
  const overlap=({x,y}:Point)=>Math.max(0,Math.min(x+card.width,right)-Math.max(x,left))*
    Math.max(0,Math.min(y+card.height,bottom)-Math.max(y,top));
  const below=clamp(bottom,maxY), above=clamp(top-card.height,maxY);
  const options=[origin,{x:maxX,y:INSET},{x:INSET,y:below},{x:maxX,y:below},
    {x:clamp(right,maxX),y:INSET},{x:clamp(left-card.width,maxX),y:INSET},
    {x:INSET,y:above},{x:maxX,y:above},{x:INSET,y:maxY},{x:maxX,y:maxY}];
  // Default left/top is preferred. Only if it actually collides do we relocate.
  return options.find(point=>overlap(point)===0)??options.reduce((best,point)=>overlap(point)<overlap(best)?point:best);
}
