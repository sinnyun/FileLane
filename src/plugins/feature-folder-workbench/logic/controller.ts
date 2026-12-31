import type { Context } from 'cordis';
import type { CanvasItem, Point2D } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasCoordinates } from '@core/services/ui.service';
import {buildFolderColorMap,type WorkbenchFolderColor} from './folderColors';
import type { FolderWorkbenchDocument } from '../types';
import { registerDiskHistoryRebaser } from '@core/file-tools/sync';
import { rebaseWorkbenchHistory } from './sourcePathHistory';
import { folderPathKey } from './layoutModel';
import { clearWorkbench, expansionBlocker, overlapsWorkbench } from './expansionClearance';
import { resizeEdge, resizeProportional } from './proportionalResize';
import {
  createLayout, decodeLayout, layoutFrames, previewDrop, expandChild, removePane,
  resizeDivider, setPaneView,
  type WorkbenchLayout, type Rect, type DropTarget, type FolderPane,
} from './layout';

export const WORKBENCH_KEY = 'feature-folder-workbench';
const norm = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const isFolder = (item: CanvasItem) => item.kind === 'folder' && Boolean(item.sourcePath);
const sameRect = (a: CanvasItem, b: { x: number; y: number; width: number; height: number }) =>
  a.position.x === b.x && a.position.y === b.y && a.size.width === b.width && a.size.height === b.height;

function folderReference(path: string, title = leaf(path)): CanvasItem {
  return {
    id: 'wb-folder-' + crypto.randomUUID(), kind: 'folder', title, sourcePath: path, archiveSource: null,
    mimeType: null, position: { x: 0, y: 0 }, size: { width: 320, height: 210 }, rotation: 0,
    zIndex: 1, parentGroupId: null, displayUrl: null, loadedLod: 'lod0',
    metadata: { isRef: true, lazyDirectory: true, sizePolicy: 'manual' },
  };
}

export function workbenchDropTarget(layout: WorkbenchLayout, point: Point2D, parentId?: string | null): DropTarget | null {
  const { x, y } = point;
  if(!Number.isFinite(x)||!Number.isFinite(y))return null;
  if (x < -8 || y < -8 || x > layout.width + 60 || y > layout.height + 60) return null;
  if (!layout.root) return x <= layout.width && y <= layout.height ? { kind: 'empty' } : null;
  if (parentId) {
    for (const frame of layoutFrames(layout).panes) {
      const parent = frame.pane.id === parentId;
      if (!parent && frame.parentId !== parentId) continue;
      const r = parent ? frame.rect : frame.groupRect;
      if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
        return paneTarget(frame.pane.id, r, point);
    }
    return null;
  }
  if (x >= layout.width - 6 && y < layout.height + 12) return { kind: 'outer', side: 'right' };
  if (y >= layout.height - 6 && x < layout.width + 12) return { kind: 'outer', side: 'bottom' };
  const roots=layoutFrames(layout).panes.filter(f=>f.depth===0);
  let frame=roots.find(f=>x>=f.groupRect.x&&y>=f.groupRect.y&&
    x<=f.groupRect.x+f.groupRect.width&&y<=f.groupRect.y+f.groupRect.height);
  // A real gutter remains part of the workbench's drop region. Choose its
  // closest top-level group so a dragged folder can split an adjacent edge,
  // rather than becoming an unrelated free card inside the reserved rectangle.
  if(!frame&&x>=0&&y>=0&&x<=layout.width&&y<=layout.height){
    const distance=(r:typeof roots[number]['groupRect'])=>Math.hypot(
      Math.max(r.x-x,0,x-r.x-r.width),Math.max(r.y-y,0,y-r.y-r.height));
    let best=Infinity;
    for(const candidate of roots){
      const d=distance(candidate.groupRect);
      if(d<best){best=d;frame=candidate;}
    }
  }
  if (!frame) return null;
  return paneTarget(frame.pane.id, frame.groupRect, point);
}

function paneTarget(paneId: string, r: Rect, {x,y}: Point2D): DropTarget {
  const nx = (x-r.x)/r.width;
  const ny = (y-r.y)/r.height;
  const edges = [{ value: nx, side: 'left' }, { value: 1-nx, side: 'right' },
    { value: ny, side: 'top' }, { value: 1-ny, side: 'bottom' }] as const;
  const best = [...edges].sort((a,b) => a.value-b.value)[0]!;
  return { kind: 'pane', paneId, side: best.value <= .26 ? best.side : 'center' };
}
type Preview = { layout: WorkbenchLayout; activeId?: string };
function validatedReturns(raw:unknown):NonNullable<FolderWorkbenchDocument['returns']> {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  const result:NonNullable<FolderWorkbenchDocument['returns']>={};
  for(const [id,value] of Object.entries(raw)){
    const v=value as Partial<CanvasItem>|undefined;
    const p=v?.position,s=v?.size;
    if(p&&s&&[p.x,p.y,s.width,s.height].every(Number.isFinite)&&s.width>0&&s.height>0)
      Object.defineProperty(result,id,{value:{position:{x:p.x,y:p.y},size:{width:s.width,height:s.height}},enumerable:true,writable:true,configurable:true});
  }
  return result;
}
function validatedClosed(raw:unknown):Record<string,string> {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  return Object.fromEntries(Object.entries(raw).filter(([,value])=>typeof value==='string'&&Boolean(value)));
}

export function createWorkbenchController(ctx: Context) {
  let lastRaw: unknown;

  let doc: FolderWorkbenchDocument | null = null;
  let panes = new Map<string, ReturnType<typeof layoutFrames>['panes'][number]>();
  let ids: ReadonlySet<string> = new Set();
  let hidden: ReadonlySet<string> = new Set();
  let preview: Preview | null = null;
  let candidate: { source: CanvasItem; item: CanvasItem; persisted: boolean } | undefined;
  let releaseGesture: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const appearanceListeners=new Set<()=>void>();
  let colors:ReadonlyMap<string,WorkbenchFolderColor>=new Map();
  let appearanceRevision=0,publishedAppearance=0;
  let canvasCoordinates:CanvasCoordinates|undefined;
  const notify = () => {
    listeners.forEach(fn => fn());
    if(publishedAppearance!==appearanceRevision){
      publishedAppearance=appearanceRevision;
      appearanceListeners.forEach(fn=>fn());
    }
  };
  const getDocument = () => {
    const state=ctx.canvasState.getState();
    const raw = state.extensions?.[WORKBENCH_KEY];
    let indexesChanged=false;
    if (raw !== lastRaw) {
      lastRaw = raw;
      const parsed = decodeLayout(raw);
      const stored = raw as FolderWorkbenchDocument | undefined;
      doc = parsed && { ...parsed,
        returns: validatedReturns(stored?.returns), closed: validatedClosed(stored?.closed) };
      indexesChanged=true;
    }
    if(indexesChanged){
      panes = new Map(doc ? layoutFrames(doc).panes.map(frame => [frame.pane.id, frame]) : []);
      ids = new Set(panes.keys());
      const nextColors=buildFolderColorMap([...panes.values()]);
      if(nextColors.size!==colors.size||[...nextColors].some(([id,c])=>{
        const prev=colors.get(id);return !prev||prev.rootId!==c.rootId||prev.family!==c.family||prev.accent!==c.accent||prev.depth!==c.depth;
      }))appearanceRevision++;
      colors=nextColors;
      hidden = new Set(Object.keys(doc?.closed ?? {}).filter(id=>!ids.has(id)));
    }
    return doc;
  };
  const unregisterDiskRebase=registerDiskHistoryRebaser(ctx.canvasState,WORKBENCH_KEY,rebaseWorkbenchHistory);
  const unregisterConstraint=ctx.canvasState.registerGeometryConstraint(WORKBENCH_KEY,(id, proposed, items)=>{
    getDocument();
    const frame=panes.get(id);
    const current=ctx.canvasState.getState().items.get(id);
    if(frame)return {position:{x:frame.rect.x,y:frame.rect.y},size:{width:frame.rect.width,height:frame.rect.height},parentGroupId:current?.parentGroupId??null};
    if (doc && proposed && items && !hidden.has(id)) {
      const position = clearWorkbench(doc, proposed, items.values(), key => ids.has(key) || hidden.has(key));
      if (position) return {position, size:proposed.size, parentGroupId:proposed.parentGroupId};
    }
    const hiddenItem=hidden.has(id)?current:undefined;
    return hiddenItem?{position:hiddenItem.position,size:hiddenItem.size,parentGroupId:hiddenItem.parentGroupId}:undefined;
  });
  const unregisterExclusion=ctx.canvasState.registerLayoutExclusion(WORKBENCH_KEY,()=>{
    const layout=getDocument();
    return layout?{position:{x:0,y:0},size:{width:layout.width,height:layout.height}}:undefined;
  });
  const setPreview = (next: Preview | null) => { preview = next; notify(); };
  const cancel = () => { releaseGesture?.(); releaseGesture = undefined; candidate = undefined; if (preview) setPreview(null); };
  let disposed=false,repairQueued=false;
  let checkedEpoch=-1,externalCheckRunning=false;
  const checkedExternal=new Set<string>();
  const scheduleRepair=()=>{
    if(repairQueued||disposed)return;
    repairQueued=true;
    queueMicrotask(()=>{
      repairQueued=false;
      if(disposed)return;
      const current=getDocument();
      if(!current)return;
      const state=ctx.canvasState.getState();
      // Missing views are recreated as inert path references; an ID collision with a
      // non-folder never overwrites the unrelated node.
      let layout:WorkbenchLayout=current;
      let repair=false;
      for(const frame of layoutFrames(current).panes){
        const item=state.items.get(frame.pane.id);
        if(item&&item.kind!=='folder'){
          const next=removePane(layout,frame.pane.id);
          if(next!==layout){layout=next;repair=true;}
        }else if(!item||!sameRect(item,frame.rect))repair=true;
      }
      if (!repair && !Array.from(state.items.values()).some(item =>
        !ids.has(item.id) && !hidden.has(item.id) && overlapsWorkbench(layout,item))) return;
      const history=ctx.canvasState.temporal.getState(),tracking=history.isTracking;
      if(tracking)history.pause();
      try{commit(layout);}finally{if(tracking)history.resume();}
    });
  };
  const off = ctx.canvasState.subscribeNonViewport((next,prev) => {
    if (next.rootPath !== prev.rootPath || next.workspaceName !== prev.workspaceName ||
      next.extensions?.[WORKBENCH_KEY] !== prev.extensions?.[WORKBENCH_KEY]) {
      cancel();
      getDocument();
      notify();
      scheduleRepair();
      scheduleExternalChecks();
    }else if(next.items!==prev.items && [...ids].some(id=>!next.items.has(id)))scheduleRepair();
  });

  function commit(layout: WorkbenchLayout, added: CanvasItem[] = [], detached: string[] = [], closing:ReadonlySet<string> = new Set()) {
    const old = getDocument();
    const state = ctx.canvasState.getState();
    const returns = { ...old?.returns };
    const closed = { ...old?.closed };
    const patches: Array<{id: string} & Partial<CanvasItem>> = [];
    const upserts: CanvasItem[] = [];
    const frames = layoutFrames(layout).panes;
    for (const frame of frames) {
      const id = frame.pane.id;
      const item = state.items.get(id) ?? added.find(a => a.id === id) ?? (
        ()=>{const recovered=folderReference(frame.pane.path);return {...recovered,id,metadata:{...recovered.metadata,diskMissing:true}};}
      )();
      if(item.kind!=='folder')continue;
      delete closed[id];
      if (!returns[id]) returns[id] = {
        position: state.items.has(id) ? item.position : { x: layout.width + 70, y: 30 },
        size: item.size,
      };
      const rect = frame.rect;
      const geometry = { position: { x: rect.x, y: rect.y }, size: { width: rect.width, height: rect.height } };
      if (!state.items.has(id)) upserts.push({ ...item, ...geometry });
      else if (!ids.has(id)||!sameRect(item,rect)) patches.push({ id, ...geometry });
    }
    for (const id of detached) {
      if (closing.has(id)) { closed[id]=panes.get(id)?.parentId??id; }
      else delete closed[id];
      const item = state.items.get(id);
      const anchor = Object.hasOwn(returns,id)?returns[id]:undefined;
      if(item){
        const size=anchor?.size??{width:320,height:210};
        const p=anchor?.position;
        const overlaps=Boolean(p&&p.x<layout.width&&p.x+size.width>0&&p.y<layout.height&&p.y+size.height>0);
        patches.push({id,size,position:p&&!overlaps?p:{x:layout.width+70,y:p?.y??30}});
      }
      if(!closing.has(id)) delete returns[id];
    }
    const managed = new Set(frames.map(frame => frame.pane.id));
    const ignore = (id:string) => managed.has(id) || Object.hasOwn(closed,id);
    const free = new Map(state.items);
    for (const patch of patches) {
      const item = free.get(patch.id);
      if (item) free.set(item.id, {...item, ...patch});
    }
    for (const item of free.values()) {
      if (ignore(item.id)) continue;
      const position = clearWorkbench(layout,item,free.values(),ignore);
      if (!position) continue;
      free.set(item.id,{...item,position});
      const existing = detached.includes(item.id) && patches.find(p => p.id === item.id);
      if (existing) existing.position = position;
      else patches.push({id:item.id,position});
    }
    // One graph history operation. Geometry never generates file relations or filesystem moves.
    ctx.canvasState.commitGraph({
      layoutApplied: true, upserts, patches,
      extensions: { [WORKBENCH_KEY]: { ...layout, returns, closed } },
    });
    if(!old)ctx.ui.pushToast('主工作台已创建；如不在当前视野，请点击顶部「定位主工作台」','info',3200);
  }

  function resolve(item: CanvasItem, parentId?: string) {
    const state = ctx.canvasState.getState();
    const current = getDocument();
    if (!isFolder(item)) return undefined;
    const path = item.sourcePath!;
    const directly = state.items.get(item.id);
    let existing = parentId ? undefined : directly;
    if (!existing && !parentId) existing = Array.from(state.items.values()).find(i => i.kind === 'folder' &&
      i.sourcePath && norm(i.sourcePath) === norm(path) && !ids.has(i.id) && !hidden.has(i.id));
    if (parentId && current) {
      const frame = layoutFrames(current).panes.find(f => f.parentId === parentId && norm(f.pane.path) === norm(path));
      if (frame) existing = state.items.get(frame.pane.id);
      else existing = [...hidden].filter(id=>current.closed?.[id]===parentId).map(id => state.items.get(id)).find(i => i?.sourcePath && norm(i.sourcePath) === norm(path));
    }
    return existing && isFolder(existing) ? existing : folderReference(path, item.title);
  }
  function calc(item: CanvasItem, point?: Point2D) {
    getDocument();
    const layout = doc ?? createLayout();
    const target = point ? doc && workbenchDropTarget(doc, point, panes.get(item.id)?.parentId)
      : !layout.root ? {kind:'empty'} as const : {kind:'outer',side:'right'} as const;
    if (!target) return null;
    if (!candidate || candidate.source.id !== item.id || candidate.source.sourcePath !== item.sourcePath) {
      const real = resolve(item);
      if (!real) return null;
      candidate = { source: item, item: real, persisted: ctx.canvasState.getState().items.has(real.id) };
    }
    const real = candidate.item;
    const existing = ids.has(real.id);
    const pane: FolderPane = { kind:'folder', id:real.id, path:real.sourcePath! };
    const proposed = previewDrop(layout, existing ? real.id : pane, target);
    return proposed === layout ? null : { proposed, real, persisted: candidate.persisted };
  }
  const service: FolderWorkbenchService = {
    getPane(id) {
      getDocument();
      const frame=panes.get(id);
      if(!frame)return undefined;
      const item=ctx.canvasState.getState().items.get(id);
      const pathStatus=!item?'missing':
        item.kind!=='folder'||!item.sourcePath||folderPathKey(item.sourcePath)!==folderPathKey(frame.pane.path)?'unverified':
        item.metadata.diskMissing===true?'missing':undefined;
      return {
        path:frame.pane.path, parentId: frame.parentId,
        childKeys:[...panes.values()].filter(f=>f.parentId===id).flatMap(f=>[f.pane.id,f.pane.path]),
        scrollTop:frame.pane.view?.scrollTop, appearance:colors.get(id),pathStatus,
      };
    },
    subscribeAppearance(fn){appearanceListeners.add(fn);return()=>{appearanceListeners.delete(fn);};},
    getAppearanceRevision(){getDocument();return appearanceRevision;},
    managedIds() {getDocument(); return ids;},
    hiddenIds() {getDocument(); return hidden;},
    add(item) {
      if (service.getPane(item.id)) return false;
      const result=calc(item);
      if (!result) { cancel(); return false; }
      commit(result.proposed,result.persisted ? [] : [result.real]); cancel(); return true;
    },
    remove(id) {
      const current=getDocument();
      if (!current || !ids.has(id)) return;
      const next=removePane(current,id);
      if (next===current) return;
      const surviving=new Set(layoutFrames(next).panes.map(f=>f.pane.id));
      const detached=[...ids].filter(i=>!surviving.has(i));
      const closeSet=new Set(detached.filter(i=>i!==id||Boolean(panes.get(id)?.parentId)));
      commit(next, [], detached, closeSet);
    },
    openChild(parentId, child) {
      const current=getDocument();
      if (!current || !ids.has(parentId) || !isFolder(child)) return false;
      if(service.getPane(parentId)?.pathStatus)return true;
      const real=resolve(child,parentId);
      if (!real) return true;
      if (ids.has(real.id)) { ctx.canvasState.setSelection([real.id],false); return true; }
      let fallback: WorkbenchLayout | undefined;
      const state=ctx.canvasState.getState();
      const pane:FolderPane={kind:'folder',id:real.id,path:real.sourcePath!};
      // Prefer the saved slot, then try other sides rather than moving free cards.
      for (const side of [undefined,'bottom','right','left','top'] as const) {
        const next=expandChild(current,parentId,pane,side);
        if(next===current) continue;
        if(expansionBlocker(current,next,state.items.values(),id=>id===real.id||ids.has(id)||hidden.has(id))) {
          fallback ??= next; continue;
        }
        commit(next,state.items.has(real.id)?[]:[real]);
        ctx.canvasState.setSelection([real.id],false);
        return true;
      }
      if (fallback) {
        commit(fallback,state.items.has(real.id)?[]:[real]);
        ctx.canvasState.setSelection([real.id],false);
      }
      return true;
    },
    isDropRegion(point) {const layout=getDocument();return Boolean(layout&&workbenchDropTarget(layout,point));},
    previewDrag(item,point) {
      const result=calc(item,point);
      if (!result) { if (preview) setPreview(null); return false; }
      setPreview({layout:result.proposed,activeId:result.real.id});return true;
    },
    dropDrag(item,point) {
      const result=calc(item,point);
      if (!result) { cancel(); return false; }
      commit(result.proposed,result.persisted?[]:[result.real]);cancel();return true;
    },
    cancelDrag: cancel,
    startHeaderDrag(item,event,toWorld) {
      if (event.button!==0) return;
      cancel();
      event.stopPropagation();
      const element=event.currentTarget;
      element.focus({preventScroll:true});
      const pointer=event.pointerId,start={x:event.clientX,y:event.clientY};
      let moved=false;
      const point=(e:PointerEvent)=>toWorld({x:e.clientX,y:e.clientY});
      const move=(e:PointerEvent)=>{
        if(e.pointerId!==pointer)return;
        if(Math.hypot(e.clientX-start.x,e.clientY-start.y)>5)moved=true;
        if(moved){e.preventDefault();service.previewDrag(item,point(e));}
      };
      const up=(e:PointerEvent)=>{
        if(e.pointerId!==pointer)return;
        cleanup();releaseGesture=undefined;
        if(moved){
          // The layout gesture already owns this pointer, including its synthetic click.
          // Otherwise a drop onto empty space could clear file selection on release.
          const suppress=(clickEvent:MouseEvent)=>{clickEvent.preventDefault();clickEvent.stopImmediatePropagation();};
          window.addEventListener('click',suppress,{capture:true,once:true});
          setTimeout(()=>window.removeEventListener('click',suppress,true),0);
          service.dropDrag(item,point(e));
        }
        else if(!service.getPane(item.id))service.add(item);
        cancel();
      };
      const cleanup=()=>{
        window.removeEventListener('pointermove',move,true);
        window.removeEventListener('pointerup',up,true);
        window.removeEventListener('pointercancel',cancel,true);
        window.removeEventListener('blur',cancel);
      };
      releaseGesture=cleanup;
      window.addEventListener('pointermove',move,true);
      window.addEventListener('pointerup',up,true);
      window.addEventListener('pointercancel',cancel,true);
      window.addEventListener('blur',cancel);
    },
    retryPath(id){return verifyOriginalPath(id,true);},
    recordScroll(id,scrollTop) {
      const current=getDocument();
      if(!current||!Number.isFinite(scrollTop)||scrollTop<0) return;
      const before=panes.get(id)?.pane.view?.scrollTop??0;
      const rounded=Math.round(scrollTop);
      if(before===rounded||!ids.has(id))return;
      const next=setPaneView(current,id,{scrollTop:rounded});
      if(next===current)return;
      const history=ctx.canvasState.temporal.getState();
      const tracking=history.isTracking;
      if(tracking)history.pause();
      try {ctx.canvasState.commitGraph({extensions:{[WORKBENCH_KEY]:{...current,...next}}});}
      finally {if(tracking)history.resume();}
    },
  };
  async function verifyOriginalPath(id:string,manual:boolean):Promise<boolean>{
    const pane=service.getPane(id);
    const item=ctx.canvasState.getState().items.get(id);
    const epoch=ctx.canvasState.getDocumentEpoch();
    if(!pane||!item||item.kind!=='folder'||!item.sourcePath)return false;
    if(pane.pathStatus==='unverified'){
      if(manual)ctx.ui.pushToast('目录引用的路径尚未确认，已保留原路径；不会猜测新位置','warning');
      return false;
    }
    if(!ctx.bridge.isTauri()){
      if(manual)ctx.ui.pushToast('当前环境不能核实本地目录，已保留原始引用','warning');
      return false;
    }
    const path=pane.path;
    const stillCurrent=()=>!disposed&&ctx.canvasState.getDocumentEpoch()===epoch&&
      service.getPane(id)?.path===path&&folderPathKey(ctx.canvasState.getState().items.get(id)?.sourcePath??'')===folderPathKey(path);
    try{
      // includeHidden forces the existing native listing implementation to
      // read the directory from disk instead of returning an index cache.
      await ctx.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN,{parentPath:path,offset:0,limit:1,includeHidden:true});
      if(!stillCurrent())return false;
      const latest=ctx.canvasState.getState().items.get(id)!;
      if(manual||latest.metadata.diskMissing===true){
        ctx.canvasState.enqueueTransientPatches([{id,metadata:{...latest.metadata,diskMissing:false,scanRevision:Number(latest.metadata.scanRevision??0)+1}}]);
        ctx.canvasState.flush();
      }
      return true;
    }catch{
      if(stillCurrent()){
        const latest=ctx.canvasState.getState().items.get(id)!;
        if(latest.metadata.diskMissing!==true){
          ctx.canvasState.enqueueTransientPatches([{id,metadata:{...latest.metadata,diskMissing:true}}]);
          ctx.canvasState.flush();
        }
        if(manual)ctx.ui.pushToast('原目录仍不可用，引用与布局保持不变','warning');
      }
      return false;
    }
  }
  // External or cross-project folders may not be covered by the current root's
  // watcher and the index cache can outlive an external rename. Verify each such
  // reference once per loaded document/path, sequentially and read-only.
  function scheduleExternalChecks(){
    if(externalCheckRunning||disposed||!ctx.bridge.isTauri())return;
    externalCheckRunning=true;
    queueMicrotask(()=>{void (async()=>{
      try{
        for(;;){
          if(disposed)break;
          const epoch=ctx.canvasState.getDocumentEpoch();
          if(checkedEpoch!==epoch){checkedEpoch=epoch;checkedExternal.clear();}
          const current=getDocument(),root=ctx.canvasState.getState().rootPath;
          if(!current||!root)break;
          const rootKey=folderPathKey(root);
          const uncheckedPane=layoutFrames(current).panes.find(entry=>{
            const path=folderPathKey(entry.pane.path);
            return path!==rootKey&&!path.startsWith(rootKey+'/')&&
              !checkedExternal.has(JSON.stringify([entry.pane.id,path]));
          });
          if(!uncheckedPane)break;
          checkedExternal.add(JSON.stringify([uncheckedPane.pane.id,folderPathKey(uncheckedPane.pane.path)]));
          await verifyOriginalPath(uncheckedPane.pane.id,false);
        }
      }finally{externalCheckRunning=false;}
    })();});
  }
  scheduleRepair();
  scheduleExternalChecks();
  return {
    service, getDocument, getPreview:()=>preview, subscribe: (fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);}},
    create:()=>{if(!getDocument())commit(createLayout());},
    attachCanvas:(canvas:CanvasCoordinates|undefined)=>{
      canvasCoordinates=canvas;
      return()=>{if(canvasCoordinates===canvas)canvasCoordinates=undefined;};
    },
    locate:()=>{
      const layout=getDocument();
      if(!layout)return;
      if(canvasCoordinates?.fitRegion){canvasCoordinates.fitRegion({x:0,y:-40,width:layout.width,height:layout.height+40});}
      else if(ids.size)ctx.emit('intent:fit-view',{nodeIds:[...ids],padding:.18});
      else ctx.ui.pushToast('请切换到主画布后定位主工作台','info');
    },
    async pickFolder() {
      const owner=ctx.canvasState.getState().rootPath;
      const name=ctx.canvasState.getState().workspaceName;
      try {
        const result=await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY,{title:'添加文件夹到主容器'});
        if(result.path && ctx.canvasState.getState().rootPath===owner && ctx.canvasState.getState().workspaceName===name)
          service.add(folderReference(result.path));
      } catch(e) {ctx.ui.pushToast('无法选择文件夹：'+String(e),'error');}
    },
    beginResize: (cleanup:()=>void)=>{cancel();releaseGesture=cleanup;},
    previewResize(layout:WorkbenchLayout,kind:'right'|'bottom'|'corner',point:Point2D) {
      if(layout!==getDocument())return;
      setPreview({layout:kind==='corner' ? resizeProportional(layout,point.x,point.y) :
        resizeEdge(layout,kind==='right'?'x':'y',kind==='right'?point.x:point.y)});
    },
    previewDivider(layout:WorkbenchLayout,id:string,coordinate:number) {if(layout===getDocument())setPreview({layout:resizeDivider(layout,id,coordinate)});},
    finishResize() {if(preview && preview.layout!==getDocument())commit(preview.layout); cancel();},
    hasGesture:()=>Boolean(preview||releaseGesture),
    dispose(){disposed=true;unregisterDiskRebase();unregisterExclusion();unregisterConstraint();off(); cancel(); listeners.clear();appearanceListeners.clear();canvasCoordinates=undefined;},
  };
}

export type WorkbenchController=ReturnType<typeof createWorkbenchController>;
