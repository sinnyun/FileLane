import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { FocusedFolderBrowser } from '@core/browser-workspace';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import type { FocusedFolderRequest } from '../logic/folderBrowserFocus';
import './FolderBrowserOverlay.css';

export function FolderBrowserOverlay({ctx,request,onClose}:{
  ctx:Context;request:FocusedFolderRequest;onClose:()=>void;
}) {
  const panel=useRef<HTMLElement>(null);
  const [path,setPath]=useState(request.path);
  useEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const stage=panel.current?.closest('.fl-rf-stage');
    panel.current?.focus({preventScroll:true});
    return()=>{
      if(previous?.isConnected&&previous!==document.body)previous.focus({preventScroll:true});
      else {
        const original=Array.from(stage?.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')??[])
          .find(node=>node.dataset.id===request.itemId);
        original?.focus({preventScroll:true});
      }
    };
  },[]);
  return <div data-testid="focused-folder-layer" className="fl-focused-folder-layer"
    onPointerDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
    onWheel={e=>e.stopPropagation()} onDragOver={e=>e.stopPropagation()} onDrop={e=>e.stopPropagation()}
    onClick={e=>e.stopPropagation()}
  >
    {/* Keep it in normal DOM stacking, so browser file menus, dialogs, and
        native/portal transfers retain the existing shared entry points. */}
    <section ref={panel} role="dialog" aria-label={'聚焦文件夹 '+request.name}
      tabIndex={-1} className="fl-focused-folder-panel" data-testid="focused-folder-overlay"
      data-folder-id={request.itemId} data-folder-path={path}
      onKeyDown={e=>{
        // Local file tools/search/rename/selection and marquee get first use
        // of their keys. A remaining Escape closes this overlay, never fits
        // the canvas or invokes a global canvas-node shortcut.
        if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();onClose();}
        if(e.key==='Tab'&&!e.defaultPrevented){
          const controls=Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])'
          )).filter(el=>el.getClientRects().length>0&&!el.closest('[inert],[hidden]')&&el.tabIndex>=0);
          const first=controls[0],last=controls.at(-1);
          if(e.shiftKey && (document.activeElement===first||document.activeElement===e.currentTarget) && last){
            e.preventDefault();last.focus({preventScroll:true});
          }else if(!e.shiftKey && document.activeElement===last && first){
            e.preventDefault();first.focus({preventScroll:true});
          }
        }
        e.stopPropagation();
      }}>
      <header className="fl-focused-folder-header">
        <div className="fl-focused-folder-title">
          <strong>聚焦文件夹</strong>
          <MiddleEllipsis text={request.name} className="fl-focused-folder-name"/>
        </div>
        <MiddleEllipsis text={path} title={path} className="fl-focused-folder-path"/>
        <button type="button" className="fl-btn fl-focused-folder-close" aria-label="关闭聚焦文件浏览器"
          title="关闭聚焦，返回画布（Esc）" onClick={onClose}>关闭 ×</button>
      </header>
      <div className="fl-focused-folder-content">
        <FocusedFolderBrowser ctx={ctx} initialPath={request.path} onPathChange={setPath}/>
      </div>
    </section>
  </div>;
}
