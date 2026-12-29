import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { IndexedEntrySummary } from '@shared/domain';
import type { WorkingPaneProps } from '../types';
import { DEFAULT_FOCUS_HEIGHT, MIN_FOCUS_HEIGHT, effectiveFocusHeight, getWorkingToggleSize, preferredFocusHeight,
  resolveWorkingFiles } from '../logic/workingFiles';
import './WorkingFiles.css';

export function WorkingPane(props:WorkingPaneProps) {
  return <ScopedWorkingPane key={JSON.stringify([props.documentEpoch,props.item.id,props.item.sourcePath])} {...props}/>;
}
function ScopedWorkingPane({
  item, actions, workingOpen, workingFiles, previews, resolvePreview, renderKindIcon, renderCollection,
}: WorkingPaneProps) {
  const workingResolved=useMemo(()=>workingOpen
    ?resolveWorkingFiles(workingFiles,previews,resolvePreview)
    :{items:[],missingEntries:[],entryByItemId:new Map<string,IndexedEntrySummary>()},
    [workingOpen,workingFiles,previews,resolvePreview]);
  const splitterCleanup=useRef<(()=>void)|null>(null);
  const [scrollTop,setScrollTop]=useState(0);
  const compact = workingFiles.length === 0 &&
    item.metadata.workingHeight == null && item.metadata.workingWidth == null;
  const preferred = compact ? MIN_FOCUS_HEIGHT : preferredFocusHeight(item.metadata);
  const savedHeight=effectiveFocusHeight(preferred,item.size.height);
  const [liveHeight,setLiveHeight]=useState<number|null>(null);
  const [splitting,setSplitting]=useState(false);
  const actualHeight=effectiveFocusHeight(liveHeight??preferred,item.size.height);
  useEffect(()=>{if(workingOpen)return ()=>{splitterCleanup.current?.();};},[workingOpen]);

  const handleToggleWorking=useCallback((open:boolean)=>{
    if(open===workingOpen)return;
    const size=getWorkingToggleSize(item.size,open);
    // A tiny ordinary card can be enlarged explicitly on open. Managed
    // workbench geometry rejects this resize and shares its existing height.
    if(size.height!==item.size.height)actions.resizeItem(item.id,item.position,size);
    actions.updateItemMetadata(item.id,{workingOpen:open});
  },[actions,item.id,item.position,item.size,workingOpen]);

  const removeWorkingEntry=useCallback((entryId:string)=>{
    actions.updateItemMetadata(item.id,{workingFiles:JSON.stringify(workingFiles.filter(e=>e.id!==entryId))});
  },[actions,item.id,workingFiles]);

  const saveHeight=(height:number)=>{
    const next=effectiveFocusHeight(height,item.size.height);
    if(next!==savedHeight)actions.updateItemMetadata(item.id,{workingHeight:next});
  };
  const handleSplitterPointerDown=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(event.button!==0)return;
    event.stopPropagation();event.preventDefault();splitterCleanup.current?.();
    event.currentTarget.focus({preventScroll:true});
    const pointer=event.pointerId,start=event.clientY,total=item.size.height;
    const screenHeight=event.currentTarget.parentElement?.getBoundingClientRect().height;
    const scale=screenHeight&&total>0?screenHeight/total:1;let last=actualHeight;
    setSplitting(true);
    const move=(e:PointerEvent)=>{if(e.pointerId!==pointer)return;
      e.preventDefault();last=effectiveFocusHeight(actualHeight+(e.clientY-start)/scale,total);setLiveHeight(last);};
    const clean=()=>{
      window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',up,true);
      window.removeEventListener('pointercancel',cancelPointer,true);window.removeEventListener('blur',cancel);
      splitterCleanup.current=null;setSplitting(false);setLiveHeight(null);
    };
    const cancel=()=>clean();
    const cancelPointer=(e:PointerEvent)=>{if(e.pointerId===pointer)cancel();};
    const up=(e:PointerEvent)=>{if(e.pointerId!==pointer)return;clean();saveHeight(last);};
    splitterCleanup.current=cancel;
    window.addEventListener('pointermove',move,true);window.addEventListener('pointerup',up,true);
    window.addEventListener('pointercancel',cancelPointer,true);window.addEventListener('blur',cancel);
  };
  const renderWorkingRemoveButton=(entry:IndexedEntrySummary,label:string)=>
    <button type="button" className="fl-working-remove-btn nodrag nopan"
      title="移出焦点区，返回文件列表" aria-label={`移出焦点区 ${label}`}
      onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();removeWorkingEntry(entry.id);}}
      onDoubleClick={e=>e.stopPropagation()}><CheckIcon size={14} /></button>;

  return workingOpen ? <>
    <aside className="fl-working" data-working-folder={item.id} data-open="true"
      data-empty={workingFiles.length === 0 ? 'true' : undefined}
      aria-label="焦点区" style={{'--fl-working-pane-height':`${actualHeight}px`} as CSSProperties}>
      <div className="fl-working-header">
        <span className="fl-working-dot" aria-hidden="true"/>
        <span className="fl-rf-folder-title">焦点区</span>
        {workingFiles.length>0?<span className="fl-rf-folder-count" title={`共 ${workingFiles.length} 个焦点文件`}>{workingFiles.length}</span>:null}
        <div className="fl-rf-folder-header-actions nodrag nopan">
          <button type="button" className="fl-rf-folder-mode-btn" aria-expanded="true"
            title="收起焦点区" aria-label="收起焦点区" onMouseDown={e=>e.stopPropagation()}
            onClick={e=>{e.stopPropagation();handleToggleWorking(false);}}>收起 <ChevronUpIcon size={14} /></button>
        </div>
      </div>
      {workingFiles.length===0?<div className="fl-rf-folder-empty nodrag nopan" tabIndex={-1}><span>将下方文件拖到这里</span></div>:
        <div className="fl-rf-folder-content nodrag nopan" role="listbox" aria-label="焦点区文件" aria-multiselectable tabIndex={-1}>
          {renderCollection(workingResolved.items,child=>{
            const entry=workingResolved.entryByItemId.get(child.id);return entry?renderWorkingRemoveButton(entry,child.title):null;
          },{initialScrollTop:scrollTop,onScrollTopChange:setScrollTop})}
          {workingResolved.missingEntries.length>0?<div className="fl-rf-folder-list fl-working-missing-list">
            {workingResolved.missingEntries.map(entry=>
              <div key={`working-missing-${entry.id}`} className="fl-rf-folder-list-row fl-working-missing-item nodrag nopan" title="文件已不在此文件夹">
                <span className="fl-rf-folder-list-thumb"><span className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${entry.kind}`}>{renderKindIcon(entry.kind,12)}</span></span>
                <MiddleEllipsis className="fl-rf-folder-list-name" text={entry.name}/>{renderWorkingRemoveButton(entry,entry.name)}
              </div>)}
          </div>:null}
        </div>}
    </aside>
    <div className={'fl-working-splitter nodrag nopan'+(splitting?' is-dragging':'')}
      role="separator" aria-orientation="horizontal" aria-label="调整焦点区高度" tabIndex={0}
      aria-valuenow={actualHeight} aria-valuemin={Math.min(80,actualHeight)} aria-valuemax={Math.max(20,Math.floor(item.size.height*.56))}
      title="向下拖动增高焦点区 · 向上缩短 · 方向键 · 双击恢复"
      onPointerDown={handleSplitterPointerDown} onDoubleClick={e=>{e.stopPropagation();actions.updateItemMetadata(item.id,{workingHeight:DEFAULT_FOCUS_HEIGHT});}}
      onKeyDown={e=>{
        if(e.key==='Escape'&&splitterCleanup.current){e.stopPropagation();splitterCleanup.current();return;}
        if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
        e.preventDefault();e.stopPropagation();saveHeight(actualHeight+(e.key==='ArrowDown'?1:-1)*(e.shiftKey?32:10));
      }}/>
  </>:
    <button type="button" className="fl-working-rail nodrag nopan" data-working-folder={item.id} data-open="false"
      aria-expanded="false" aria-label="展开焦点区" title="展开焦点区，也可直接拖入本文件夹文件"
      onMouseDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();handleToggleWorking(true);}}>
      <span className="fl-working-dot" aria-hidden="true"/><span className="fl-working-rail-label">焦点区</span>
      {workingFiles.length>0?<span className="fl-working-rail-count">{workingFiles.length}</span>:null}<span className="fl-working-rail-expand" aria-hidden="true"><ChevronDownIcon size={14} /></span>
    </button>;
}

