const AREA = '.fl-rf-folder-content,.fl-rf-folder-empty';
const FOLDER_CONTROLS = [
  '[data-grid-key]', '[data-wb-file-path]', '[data-wb-relation-port]',
  '.fl-rf-folder-tile', '.fl-rf-folder-list-row', '.fl-cover-face', '.fl-cover-tile', '.fl-cover-nav',
  '.react-flow__handle', '.react-flow__resize-control', '[data-wb-controls]',
  'button','input','select','textarea','a','[contenteditable="true"]','[role="button"]',
  '[role="separator"]','[role="slider"]','[draggable="true"]',
].join(',');
const INTERACTION = FOLDER_CONTROLS + ',.nodrag:not(.fl-rf-folder-content)';

export function folderFitTarget(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element) || target.closest(FOLDER_CONTROLS)) return;
  const node = target.closest<HTMLElement>('.fl-rf-node');
  if (!node?.matches('[data-item-kind="folder"],[data-item-kind="group"]')) return;
  return node.dataset.itemId;
}

type Point = { clientX: number; clientY: number };

function folderArea(root: HTMLElement, target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const area = target.closest<HTMLElement>(AREA);
  return area && root.contains(area) && area.closest('.fl-rf-folder-split') === root ? area : null;
}

function isScrollableOverflow(style: CSSStyleDeclaration, axis: 'x'|'y') {
  const overflow=(axis==='x'?style.overflowX:style.overflowY)||style.overflow;
  return /^(auto|scroll|overlay)$/.test(overflow);
}
const cssNumber=(value:string)=>Number.parseFloat(value)||0;

function scrollbarHit(el: HTMLElement, point: Point): boolean {
  const {clientWidth,clientHeight,scrollWidth,scrollHeight,offsetWidth,offsetHeight}=el;
  const vertical=scrollHeight>clientHeight+.5, horizontal=scrollWidth>clientWidth+.5;
  if ((!vertical&&!horizontal)||!offsetWidth||!offsetHeight||!clientWidth||!clientHeight) return false;
  const r=el.getBoundingClientRect();
  if(!r.width||!r.height)return false;
  // XYFlow scales the DOM in world space. Hit test the native gutter in its own CSS units.
  const x=(point.clientX-r.left)*offsetWidth/r.width;
  const y=(point.clientY-r.top)*offsetHeight/r.height;
  if(x<0||y<0||x>offsetWidth||y>offsetHeight)return false;
  const style=getComputedStyle(el);
  if(vertical&&isScrollableOverflow(style,'y')){
    const borderLeft=cssNumber(style.borderLeftWidth),borderRight=cssNumber(style.borderRightWidth);
    const leftTrack=el.clientLeft-borderLeft;
    const rightTrack=offsetWidth-el.clientLeft-clientWidth-borderRight;
    if(leftTrack>.5&&x>=borderLeft&&x<=el.clientLeft)return true;
    if(rightTrack>.5&&x>=el.clientLeft+clientWidth&&x<=offsetWidth-borderRight)return true;
    // Overlay scrollbars may report zero reserved gutter: protect their visible edge.
    if(leftTrack<=.5&&rightTrack<=.5){
      if(style.direction==='rtl'?x<=el.clientLeft+8:x>=el.clientLeft+clientWidth-8)return true;
    }
  }
  if(horizontal&&isScrollableOverflow(style,'x')){
    const bottomTrack=offsetHeight-el.clientTop-clientHeight-cssNumber(style.borderBottomWidth);
    if(y>=el.clientTop+clientHeight-(bottomTrack>.5?0:8))return true;
  }
  return false;
}

/** Real blank surface in this pane; never the title, another pane, a file, or scrollbar. */
export function isBlankFolderDragHit(root: HTMLElement, target: EventTarget|null, point: Point): boolean {
  const area=folderArea(root,target);
  if(!area||!(target instanceof Element))return false;
  const interaction=target.closest(INTERACTION);
  if(interaction&&area.contains(interaction))return false;
  for(let el:Element|null=target;el;el=el.parentElement){
    if(el instanceof HTMLElement&&scrollbarHit(el,point))return false;
    if(el===area)break;
  }
  return true;
}

/** Keep XYDrag in charge of ordinary moves; reject only native events which would
 * otherwise mistakenly start it after removing the blanket region-level nodrag. */
export function bindFolderBlankDragGuard(root: HTMLElement): () => void {
  const guard=(event:MouseEvent)=>{
    if(event.button!==0||!folderArea(root,event.target)||isBlankFolderDragHit(root,event.target,event))return;
    // File tiles and normal controls already own their own pointer events and nodrag.
    // An unmarked control or a native scrollbar must not reach XYFlow's D3 mousedown.
    if(event.target instanceof Element){
      const blocked=event.target.closest('.nodrag');
      if(blocked&&root.contains(blocked)&&!blocked.classList.contains('fl-rf-folder-content'))return;
    }
    event.stopPropagation();
  };
  const touch=(event:TouchEvent)=>{
    // Preserve touch scrolling in the content; title gestures retain their native behavior.
    if(folderArea(root,event.target)&&!(event.target instanceof Element&&event.target.closest(INTERACTION)))event.stopPropagation();
  };
  root.addEventListener('mousedown',guard,true);
  root.addEventListener('touchstart',touch,true);
  return()=>{root.removeEventListener('mousedown',guard,true);root.removeEventListener('touchstart',touch,true);};
}