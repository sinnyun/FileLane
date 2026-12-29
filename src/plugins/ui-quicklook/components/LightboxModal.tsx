import { ExternalLinkIcon, EyeIcon, XIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useEffect, useRef, useState } from 'react';
import type { CanvasItem } from '@shared/domain';

function getFormatBadge(item: CanvasItem): { label: string; bg: string; fg: string } | null {
  const path = item.sourcePath ?? item.title;
  const dot = path.lastIndexOf('.');
  let label: string | null = null;
  if (dot > 0 && dot < path.length - 1) {
    const ext = path.slice(dot + 1).toUpperCase();
    if (ext.length <= 6 && /^[A-Z0-9]+$/.test(ext)) {
      label = ext;
    }
  }
  if (!label) {
    label = item.kind === 'image' ? 'IMG' : item.kind === 'archive' ? 'ZIP' : null;
  }
  return label ? { label, bg: 'rgba(148, 163, 184, 0.2)', fg: '#e2e8f0' } : null;
}

function NodeKindIcon({ kind }: { kind: CanvasItem['kind']; size?: number }) {
  return (
    <span style={{ fontSize: 18, fontWeight: 700, opacity: 0.72 }} aria-hidden="true">
      {kind.toUpperCase()}
    </span>
  );
}

export interface LightboxTextPreview {status:'loading'|'ready'|'failed';value?:string;}

export interface LightboxModalProps {
  item: CanvasItem;
  onClose: () => void;
  imageUrl?:string|null;
  textPreview?:LightboxTextPreview;
  onOpenOriginal?:()=>void;
  onQuickLook?:()=>void;
}

/** Frameless image/file Lightbox viewer opened by double-clicking images or clicking inside QuickPeek. */
export function LightboxModal({ item, onClose, imageUrl, textPreview, onOpenOriginal, onQuickLook }: LightboxModalProps) {
  const badge = getFormatBadge(item);
  const [failedUrls,setFailedUrls]=useState<string[]>([]);
  const closeButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{const previous=document.activeElement as HTMLElement|null;closeButton.current?.focus({preventScroll:true});
    return()=>{if(previous?.isConnected)previous.focus({preventScroll:true});};},[]);
  const preferred=imageUrl??item.displayUrl;

  const canImage=item.kind==='image'||item.mimeType?.startsWith('image/')||Boolean(imageUrl&&(item.metadata.cardType==='version-stack'||typeof item.metadata.versions==='string'));
  const image=canImage?[preferred,item.displayUrl].find((url):url is string=>Boolean(url&&!failedUrls.includes(url))):undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fl-rf-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`大图预览：${item.title}`}
      data-testid="rf-lightbox"
      onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape'){e.preventDefault();onClose();}}}
      onClick={onClose}
    >
      <div className="fl-rf-lightbox-inner" onClick={(e) => e.stopPropagation()}>
        <div className="fl-rf-lightbox-header">
          <div className="fl-rf-lightbox-title">
            <EyeIcon size={15} aria-hidden="true" /><MiddleEllipsis className="truncate" text={item.title} style={{flex:"1 1 0"}}/>
            {badge ? (
              <span
                className="fl-rf-folder-list-badge"
                style={{ background: badge.bg, color: badge.fg }}
              >
                {badge.label}
              </span>
            ) : null}
          </div>
          <div style={{display:'flex',gap:8,flexShrink:0}}>
            {onOpenOriginal?<button type="button" className="fl-rf-btn-xs" onClick={onOpenOriginal}><ExternalLinkIcon size={14} aria-hidden="true" /> 打开原文件</button>:null}
            {onQuickLook?<button type="button" className="fl-rf-btn-xs" onClick={onQuickLook}><EyeIcon size={14} aria-hidden="true" /> 原生预览</button>:null}
            <button ref={closeButton} type="button" className="fl-rf-btn-xs" onClick={onClose}>
              <XIcon size={13} />
              Esc 关闭
            </button>
          </div>
        </div>

        <div className="fl-rf-lightbox-stage">
          {textPreview?.status==='ready'?(
            <pre aria-label="文本预览" style={{whiteSpace:'pre-wrap',margin:0,overflow:'auto',width:'100%',maxHeight:'64vh',userSelect:'text',alignSelf:'flex-start'}}>
              {textPreview.value||'文件为空或没有可显示的文本。'}
            </pre>
          ):textPreview?.status==='loading'?<span role="status">正在读取文本预览…</span>:
          image ? (
            <img src={image} alt={item.title} onError={()=>setFailedUrls(old=>old.includes(image)?old:[...old,image])} />
          ) : (
            <div className="fl-rf-lightbox-placeholder">
              <NodeKindIcon kind={item.kind} size={40} />
              <strong style={{minWidth:0,maxWidth:"100%"}}><MiddleEllipsis text={item.title}/></strong>
              <span>{textPreview?.status==='failed'?'无法读取文本预览':canImage?'无法读取图片预览':'此文件类型请使用原生预览或打开原文件'}</span>
            </div>
          )}
        </div>
        {item.sourcePath?<div className="truncate" title={item.sourcePath} style={{padding:'8px 14px',fontSize:11,color:'var(--muted-foreground)'}}>{item.sourcePath}</div>:null}
      </div>
    </div>
  );
}
