import { marqueeScrollbarHit } from '@shared/marqueeSelection';

const AREA = '.fl-rf-folder-content,.fl-rf-folder-empty';
const FOLDER_CONTROLS = [
  '[data-grid-key]', '[data-wb-file-path]', '[data-wb-relation-port]',
  '.fl-rf-folder-tile', '.fl-rf-folder-list-row', '.fl-cover-face', '.fl-cover-tile', '.fl-cover-nav',
  '.react-flow__handle', '.react-flow__resize-control', '[data-wb-controls]',
  'button','input','select','textarea','a','[contenteditable="true"]','[role="button"]',
  '[role="separator"]','[role="slider"]','[draggable="true"]',
].join(',');
const INTERACTION = FOLDER_CONTROLS + ',.nodrag:not(.fl-rf-folder-content,.fl-rf-folder-empty)';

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

/** Real blank surface in this pane; never the title, another pane, a file, or scrollbar. */
export function isBlankFolderDragHit(root: HTMLElement, target: EventTarget|null, point: Point): boolean {
  const area=folderArea(root,target);
  if(!area||!(target instanceof Element))return false;
  const interaction=target.closest(INTERACTION);
  if(interaction&&area.contains(interaction))return false;
  for(let el:Element|null=target;el;el=el.parentElement){
    if(el instanceof HTMLElement&&marqueeScrollbarHit(el,point.clientX,point.clientY))return false;
    if(el===area)break;
  }
  return true;
}

/** Select the real inner virtual viewport where present, not the enclosing folder
 * or a sibling focus/main region. Empty grids are still valid marquee origins. */
export function folderMarqueeViewport(root: HTMLElement, event: PointerEvent) {
  const area=folderArea(root,event.target);
  if(!area||!isBlankFolderDragHit(root,event.target,event)||!(event.target instanceof Element))return null;
  for(let el:Element|null=event.target;el&&el!==area;el=el.parentElement){
    if(el instanceof HTMLElement){
      const style=getComputedStyle(el);
      if(el.matches('.fl-rf-folder-grid--virtual,.fl-rf-folder-list--virtual,.fl-cover-grid') ||
        /^(auto|scroll|overlay)$/.test(style.overflowY||style.overflow) ||
        /^(auto|scroll|overlay)$/.test(style.overflowX||style.overflow))return el;
    }
  }
  return area;
}
