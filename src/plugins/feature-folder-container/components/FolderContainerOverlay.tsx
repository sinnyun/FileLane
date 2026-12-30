import { FolderIcon } from '@shared/icons';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { collapsedOverlayPosition } from '../logic/overlayPlacement';
import {
  getFolderContainerApi,
  getFolderContainerRevision,
  subscribeFolderContainer,
} from '../logic/service';

export interface FolderContainerOverlayProps {
  ctx: Context;
}

/**
 * Canvas overlay listing collapsed containers (with hidden counts) and
 * offering one-click expand. Hiding/proxying itself is done by the workspace
 * renderer reading the `folderContainer` service.
 */
export function FolderContainerOverlay({ ctx }: FolderContainerOverlayProps) {
  const revision = useSyncExternalStore(
    (onStoreChange) => subscribeFolderContainer(ctx, onStoreChange),
    () => getFolderContainerRevision(ctx),
    () => 0,
  );

  const selectedFolderId = useSyncExternalStore(
    cb=>ctx.canvasState.subscribe(cb),
    ()=>{
      const state=ctx.canvasState.getState();
      if(state.selection.size!==1)return null;
      const id=[...state.selection][0]!;
      return state.items.get(id)?.kind==='folder'?id:null;
    },
    ()=>null,
  );
  const panelRef=useRef<HTMLDivElement>(null);
  const api = getFolderContainerApi(ctx);
  const collapsed: Array<{ id: string; title: string; hiddenCount: number }> = [];
  if (api) {
    const items = ctx.canvasState.getState().items;
    for (const entry of api.getCollapsedInfo().values()) {
      const item = items.get(entry.id);
      if (item?.kind === 'folder') {
        continue;
      }
      collapsed.push({
        id: entry.id,
        title: item?.title ?? entry.id,
        hiddenCount: entry.hiddenCount,
      });
    }
  }

  // Screen overlays are outside XYFlow's renderer stacking context. Raising the
  // entire renderer would also cover other interactive overlays; move this one
  // card only when it intersects the selected folder's actual toolbar.
  useLayoutEffect(()=>{
    const panel=panelRef.current;
    const host=panel?.closest('.fl-workspace-host');
    const renderer=host?.querySelector<HTMLElement>('.react-flow__renderer');
    const layer=panel?.parentElement;
    if(!panel||!renderer||!layer||!selectedFolderId)return;
    let toolbar:HTMLElement|null=null;
    let frame=0;
    const update=()=>{
      const position=collapsedOverlayPosition(layer.getBoundingClientRect(),panel.getBoundingClientRect(),toolbar?.getBoundingClientRect()??null);
      panel.style.left=position.x===12?'':position.x+'px';
      panel.style.top=position.y===12?'':position.y+'px';
    };
    const schedule=()=>{
      if(frame)return;
      frame=requestAnimationFrame(()=>{frame=0;update();});
    };
    const toolbarChanges=new MutationObserver(schedule);
    const sizes=typeof ResizeObserver==='undefined'?null:new ResizeObserver(schedule);
    const findToolbar=()=>{
      const next=Array.from(renderer.querySelectorAll<HTMLElement>('.fl-rf-node-toolbar')).find(el=>el.dataset.id===selectedFolderId)??null;
      if(next===toolbar)return;
      toolbarChanges.disconnect();
      if(toolbar)sizes?.unobserve(toolbar);
      toolbar=next;
      if(toolbar){
        toolbarChanges.observe(toolbar,{attributes:true,attributeFilter:['style','class']});
        sizes?.observe(toolbar);
      }
      schedule();
    };
    const children=new MutationObserver(findToolbar);
    children.observe(renderer,{childList:true});
    sizes?.observe(layer);sizes?.observe(panel);
    findToolbar();update();
    return ()=>{
      children.disconnect();toolbarChanges.disconnect();sizes?.disconnect();
      if(frame)cancelAnimationFrame(frame);
      panel.style.left='';panel.style.top='';
    };
  },[selectedFolderId,collapsed.length]);

  if (collapsed.length === 0) {
    return null;
  }

  return (
    <div
      ref={panelRef}
      data-testid="folder-container-overlay"
      data-revision={revision}
      style={{width:'max-content',maxWidth:'calc(100% - 24px)',maxHeight:'calc(100% - 24px)',overflowY:'auto'}}
      className="pointer-events-auto absolute top-3 left-3 z-24 flex select-none flex-col gap-1.5 rounded-md border border-emerald-500/40 bg-card/95 px-2.5 py-2 font-mono text-[11px] text-foreground shadow-lg backdrop-blur-sm"
    >
      <span className="font-bold text-emerald-400">已折叠容器</span>
      {collapsed.map((entry) => (
        <button
          key={entry.id}
          type="button"
          title={`展开 ${entry.title}`}
          onClick={() => {
            getFolderContainerApi(ctx)?.setCollapsed(entry.id, false);
          }}
          className="flex cursor-pointer items-center justify-between gap-2.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-left text-[11px] text-foreground transition-colors hover:bg-emerald-500/20"
        >
          <span className="inline-flex items-center gap-1"><FolderIcon size={13} aria-hidden="true" />{entry.title}</span>
          <span className="text-emerald-400">已隐藏 {entry.hiddenCount} 项 · 展开</span>
        </button>
      ))}
    </div>
  );
}
