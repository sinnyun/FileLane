import { useEffect, useRef } from 'react';
import {
  MIN_FOLDER_GRID_SIZE, MAX_FOLDER_GRID_SIZE, FOLDER_GRID_SIZE_STEP, normalizeFolderGridSize,
} from '../../logic/folderGridSize';
import './FolderGridSizeSlider.css';

interface Props {
  id: string;
  title: string;
  persisted: number;
  value: number;
  effective: number;
  disabled?: boolean;
  onPreview: (size: number | null) => void;
  onCommit: (size: number) => void;
}

/** Native range interaction. Pointer motion previews local presentation only. */
export function FolderGridSizeSlider({id,title,persisted,value,effective,disabled,onPreview,onCommit}: Props) {
  const activePointer=useRef<number | null>(null);
  const cancelled=useRef(false);
  const pending=useRef(value);
  const lastCommitted=useRef(persisted);
  useEffect(()=>{if(activePointer.current===null)lastCommitted.current=persisted;},[persisted]);

  const cancel=()=>{
    if(activePointer.current===null)return;
    activePointer.current=null;
    cancelled.current=true;
    pending.current=persisted;
    onPreview(null);
  };
  const save=(next:number)=>{
    if(lastCommitted.current!==next){
      lastCommitted.current=next;
      onCommit(next);
    }else onPreview(null);
  };
  const finish=(pointerId:number)=>{
    if(activePointer.current!==pointerId)return;
    activePointer.current=null;
    save(pending.current);
  };
  const hint=effective===value? `${value} px` : `设置 ${value} px · 当前可用宽度 ${effective} px`;

  return <label className="fl-folder-grid-size nodrag nopan" title={'此文件夹的网格缩略图大小：'+hint}
      onPointerDown={e=>e.stopPropagation()} onMouseDown={e=>e.stopPropagation()}
      onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
    <span className="fl-folder-grid-size-label">缩略图</span>
    <input type="range" data-folder-grid-size={id} aria-label={title+' 缩略图大小'}
      aria-valuetext={hint} min={MIN_FOLDER_GRID_SIZE} max={MAX_FOLDER_GRID_SIZE}
      step={FOLDER_GRID_SIZE_STEP} value={value} disabled={disabled}
      onPointerDown={e=>{
        e.stopPropagation();
        if(e.button!==0||disabled)return;
        cancelled.current=false;activePointer.current=e.pointerId;pending.current=value;
        // DOM-synthesized or already-retired pointers cannot own capture.
        if(e.nativeEvent.isTrusted){
          try{e.currentTarget.setPointerCapture?.(e.pointerId);}catch{/* Native range retains its own interaction. */}
        }
      }}
      onPointerUp={e=>{e.stopPropagation();finish(e.pointerId);}}
      onPointerCancel={e=>{e.stopPropagation();cancel();}}
      onLostPointerCapture={cancel}
      onBlur={cancel}
      onKeyDown={e=>{
        // Let the native range implement Arrow/Home/End while protecting canvas shortcuts.
        e.stopPropagation();
        if(e.key==='Escape'&&activePointer.current!==null){e.preventDefault();cancel();}
        else if(e.key!=='Escape'&&activePointer.current===null)cancelled.current=false;
      }}
      onKeyUp={e=>e.stopPropagation()}
      onChange={e=>{
        if(cancelled.current)return;
        const next=normalizeFolderGridSize(Number(e.target.value));
        pending.current=next;
        if(activePointer.current!==null)onPreview(next);
        else save(next);
      }}/>
    <span className="fl-folder-grid-size-value" aria-hidden="true">{value}</span>
  </label>;
}