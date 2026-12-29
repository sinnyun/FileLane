import { XIcon } from '@shared/icons';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { FocusedFolderBrowser } from '@core/browser-workspace';
import { FloatingPanel } from '@core/floating-panel';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import type { FocusedFolderRequest } from '../logic/folderBrowserFocus';
import './FolderBrowserOverlay.css';

export function FolderBrowserOverlay({ctx,request,onClose}:{
  ctx:Context;request:FocusedFolderRequest;onClose:()=>void;
}) {
  const content=useRef<HTMLDivElement>(null);
  const stage=useRef<Element|null>(null);
  const [path,setPath]=useState(request.path);
  useLayoutEffect(()=>{stage.current=content.current?.closest('.fl-rf-stage')??null;},[]);
  const restoreFocus=()=>{
    // The shared panel restores the previous active control first. If the
    // original menu already unmounted, focus the source canvas node instead.
    return Array.from(stage.current?.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')??[])
      .find(node=>node.dataset.id===request.itemId);
  };
  return <FloatingPanel ctx={ctx} panelId="focused-folder-browser" mode="overlay" scope="parent"
    ariaLabel={'聚焦文件夹 '+request.name}
    initialSize={{width:1180,height:800}} minSize={{width:420,height:300}}
    onClose={onClose} restoreFocus={restoreFocus}
    className="fl-focused-folder-panel" headerClassName="fl-focused-folder-header"
    layerClassName="fl-focused-folder-layer"
    closeLabel={<>关闭 <XIcon size={14} /></>} closeAriaLabel="关闭聚焦文件浏览器" closeTitle="关闭聚焦，返回画布（Esc）"
    panelData={{'data-testid':'focused-folder-overlay','data-folder-id':request.itemId,'data-folder-path':path}}
    layerData={{'data-testid':'focused-folder-layer'}}
    header={<>
      <div className="fl-focused-folder-title">
        <strong>聚焦文件夹</strong>
        <MiddleEllipsis text={request.name} className="fl-focused-folder-name"/>
      </div>
      <MiddleEllipsis text={path} title={path} className="fl-focused-folder-path"/>
    </>}
  >
    <div ref={content} className="fl-focused-folder-content">
      <FocusedFolderBrowser ctx={ctx} initialPath={request.path} onPathChange={setPath}/>
    </div>
  </FloatingPanel>;
}
