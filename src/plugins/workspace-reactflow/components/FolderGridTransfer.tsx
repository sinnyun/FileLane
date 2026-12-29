import { CopyIcon, FolderInputIcon, XIcon } from '@shared/icons';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { GridTransferRequest } from './gridTransfer';
import './FolderGridInteraction.css';

export function FolderGridTransfer({request,finish}:{request:GridTransferRequest;finish:(op:'copy'|'move'|null)=>void}){
  const box=useRef<HTMLDivElement>(null),cancel=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const prior=document.activeElement;cancel.current?.focus();
    return()=>{if(prior instanceof HTMLElement&&prior.isConnected)prior.focus({preventScroll:true});};
  },[]);
  const key=(e:React.KeyboardEvent<HTMLDivElement>)=>{
    // Local modal focus trap and keyboard isolation; never register a competing global shortcut.
    e.stopPropagation();
    if(e.key==='Escape'){e.preventDefault();finish(null);}
    if(e.key==='Tab'){
      const list=Array.from(box.current?.querySelectorAll('button')??[]);
      if(list.length){e.preventDefault();list[(list.indexOf(document.activeElement as HTMLButtonElement)+(e.shiftKey?-1:1)+list.length)%list.length]?.focus();}
    }
  };
  return createPortal(<div className="fl-grid-transfer-scrim" onPointerDown={e=>{if(e.target===e.currentTarget)finish(null);}}>
    <div ref={box} onKeyDownCapture={key} role="dialog" aria-modal="true" aria-label="跨分区文件操作" className="fl-grid-transfer">
      <strong>将 {request.paths.length} 个文件传到此目录？</strong>
      <div title={request.targetDir}>{request.targetDir}</div>
      <p>复制保留原文件；移动会改变原文件所在位置。</p>
      <footer><button onClick={()=>finish('copy')}><CopyIcon size={13} aria-hidden="true" />复制到此处</button><button onClick={()=>finish('move')}><FolderInputIcon size={13} aria-hidden="true" />移动到此处</button>
      <button ref={cancel} onClick={()=>finish(null)}><XIcon size={13} aria-hidden="true" />取消</button></footer>
    </div></div>,document.body);
}

