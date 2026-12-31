import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { AssetAnnotation, PublicArchiveEntry } from '@shared/domain';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import { fileExtensionOf } from '@core/services/assetMedia.service';
import { formatFileSize } from '@core/file-browser';
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  ScanSearchIcon,
  StarIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@shared/icons';
import { AssetThumbImage } from './AssetThumbImage';
import { AssetAnnotationOverlay } from './AssetAnnotationOverlay';

const RASTER_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif']);

export interface AssetLightboxProps {
  ctx: Context;
  vaultId: string | null;
  entry: PublicArchiveEntry;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onOpenExternal?: (path: string) => void;
  onQuickLook?: (entry: PublicArchiveEntry) => void;
  onMutate?: (patch: { rating?: number; addTags?: string[]; removeTags?: string[]; note?: string; annotations?: AssetAnnotation[] }) => Promise<void>;
  onFindSimilar?: (entry: PublicArchiveEntry) => void;
}

/**
 * Fullscreen Lightbox viewer with zoom/pan, background modes, inline curation,
 * visual annotations, and plugin viewer delegation.
 */
export function AssetLightbox({
  ctx,
  vaultId,
  entry,
  canPrev,
  canNext,
  onPrev,
  onNext,
  onClose,
  onOpenExternal,
  onQuickLook,
  onMutate,
  onFindSimilar,
}: AssetLightboxProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const mediaVersion = useSyncExternalStore(
    ctx.assetMedia.subscribe,
    ctx.assetMedia.getVersion,
  );
  const pluginViewer =
    mediaVersion >= 0 ? ctx.assetMedia.resolveViewer('lightbox', entry) : null;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [bg, setBg] = useState<'dark' | 'light' | 'checker'>('dark');
  const [annotating, setAnnotating] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [noteDraft, setNoteDraft] = useState(entry.note ?? '');
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNoteDraft(entry.note ?? '');
  }, [entry.id, entry.note]);

  const ext = (entry.fileMeta?.ext || fileExtensionOf(entry.sourcePath ?? '')).toLowerCase();
  const isOnline = !entry.diskIdentity?.status || entry.diskIdentity.status === 'online';
  const useOriginal =
    ctx.bridge.isTauri() && Boolean(entry.sourcePath) && isOnline && RASTER_EXTS.has(ext);
  const thumbState = entry.fileMeta?.thumbState ?? 'none';
  const providerKey =
    (isOnline || thumbState === 'ready') && entry.sourcePath
      ? ctx.assetMedia.thumbnailProviderKey(ext)
      : '';
  const nativeThumb =
    !entry.fileMeta?.thumbProviderVer?.startsWith('extension:') &&
    (thumbState === 'ready' || thumbState === 'pending');
  const showImage = useOriginal || (Boolean(vaultId) && (nativeThumb || Boolean(providerKey)));

  const iconFallback = (
    <div className="fl-vault-lightbox-fallback">
      <FileIcon size={56} />
      <span>{ext.toUpperCase() || 'FILE'}</span>
      <p>暂无内置缩略图，可点击右上角用系统预览或默认程序打开。</p>
    </div>
  );

  const imgSrc = useOriginal
    ? ctx.bridge.toAssetUrl(entry.sourcePath!)
    : vaultId
      ? buildAssetThumbUrl(vaultId, entry.id, 1024, entry.updatedAt + (providerKey ? '|' + providerKey : ''))
      : '';

  const fallback = entry.paletteColors?.length ? (
    <div className="fl-vault-lightbox-palette">
      {entry.paletteColors.map((hex, i) => (
        <div key={i} className="fl-vault-lightbox-swatch" style={{ backgroundColor: hex }}>
          <span>{hex}</span>
        </div>
      ))}
    </div>
  ) : showImage && imgSrc ? (
    <div
      className="fl-vault-lightbox-zoomable"
      style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
    >
      <AssetThumbImage src={imgSrc} alt={entry.title} fallback={iconFallback} />
      <AssetAnnotationOverlay
        entry={entry}
        editing={annotating}
        onSave={onMutate ? (annotations) => onMutate({ annotations }) : undefined}
      />
    </div>
  ) : (
    iconFallback
  );

  return (
    <div
      ref={modalRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${entry.title}`}
      className="fl-vault-lightbox"
      onKeyDown={(e) => {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        } else if (e.key === 'ArrowLeft' && canPrev) {
          e.stopPropagation();
          onPrev();
        } else if (e.key === 'ArrowRight' && canNext) {
          e.stopPropagation();
          onNext();
        } else if (e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (onMutate && /^[0-5]$/.test(e.key)) {
          e.stopPropagation();
          const val = Number(e.key);
          void onMutate({ rating: entry.rating === val ? 0 : val });
        }
      }}
      onClick={onClose}
    >
      <div className="fl-vault-lightbox-panel" onClick={(e) => e.stopPropagation()}>
        <div className="fl-vault-lightbox-header">
          <strong>{entry.title}</strong>
          <div className="fl-vault-lightbox-actions">
            {showImage && !pluginViewer && (
              <>
                <button
                  type="button"
                  className="fl-bw-btn"
                  aria-label="缩小"
                  onClick={() => setZoom((z) => Math.max(0.25, +(z / 1.25).toFixed(2)))}
                >
                  <ZoomOutIcon size={14} />
                </button>
                <span className="fl-vault-zoom-pct">{Math.round(zoom * 100)}%</span>
                <button
                  type="button"
                  className="fl-bw-btn"
                  aria-label="放大"
                  onClick={() => setZoom((z) => Math.min(8, +(z * 1.25).toFixed(2)))}
                >
                  <ZoomInIcon size={14} />
                </button>
                <button
                  type="button"
                  className="fl-bw-btn"
                  aria-label="重置视图"
                  title="适应窗口"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  <RotateCcwIcon size={14} />
                </button>
                <button
                  type="button"
                  className="fl-bw-btn"
                  onClick={() => setBg((b) => (b === 'dark' ? 'checker' : b === 'checker' ? 'light' : 'dark'))}
                >
                  {bg === 'dark' ? '深底' : bg === 'checker' ? '棋盘' : '浅底'}
                </button>
                {onMutate && (
                  <button
                    type="button"
                    className="fl-bw-btn"
                    aria-pressed={annotating}
                    onClick={() => setAnnotating((v) => !v)}
                  >
                    <MessageSquareIcon size={14} />
                    批注
                  </button>
                )}
              </>
            )}
            {onFindSimilar && (
              <button type="button" className="fl-bw-btn" onClick={() => onFindSimilar(entry)}>
                <ScanSearchIcon size={14} />
                相似图
              </button>
            )}
            {entry.sourcePath && onQuickLook && (
              <button type="button" className="fl-bw-btn" onClick={() => onQuickLook(entry)}>
                <EyeIcon size={14} />
                系统预览
              </button>
            )}
            {entry.sourcePath && onOpenExternal && (
              <button type="button" className="fl-bw-btn" onClick={() => onOpenExternal(entry.sourcePath!)}>
                <ExternalLinkIcon size={14} />
                打开
              </button>
            )}
            <button type="button" className="fl-bw-btn" aria-label="关闭预览" onClick={onClose}>
              <XIcon size={15} />
            </button>
          </div>
        </div>

        <div className="fl-vault-lightbox-body">
          <button
            type="button"
            className="fl-vault-lightbox-nav"
            aria-label="上一项"
            disabled={!canPrev}
            onClick={onPrev}
          >
            <ArrowLeftIcon size={20} />
          </button>

          <div
            className={`fl-vault-lightbox-stage bg-${bg}`}
            onWheel={(e) => {
              if (pluginViewer || !showImage) return;
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
              setZoom((z) => Math.max(0.25, Math.min(8, +(z * factor).toFixed(2))));
            }}
            onPointerDown={(e) => {
              if (annotating || pluginViewer || zoom <= 1) return;
              dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!dragRef.current) return;
              setPan({
                x: dragRef.current.ox + (e.clientX - dragRef.current.sx),
                y: dragRef.current.oy + (e.clientY - dragRef.current.sy),
              });
            }}
            onPointerUp={() => {
              dragRef.current = null;
            }}
          >
            {pluginViewer
              ? pluginViewer.component({ entry, vaultId, slot: 'lightbox', onClose, fallback })
              : fallback}
          </div>

          <button
            type="button"
            className="fl-vault-lightbox-nav"
            aria-label="下一项"
            disabled={!canNext}
            onClick={onNext}
          >
            <ChevronRightIcon size={20} />
          </button>
        </div>

        {onMutate && (
          <div className="fl-vault-lightbox-curate">
            <div className="fl-vault-rating-editor" role="group" aria-label="快捷评分">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`fl-vault-star-btn${(entry.rating ?? 0) >= n ? ' is-active' : ''}`}
                  aria-label={`评分 ${n} 星`}
                  onClick={() => void onMutate({ rating: entry.rating === n ? 0 : n })}
                >
                  <StarIcon size={13} />
                </button>
              ))}
            </div>
            <div className="fl-vault-lightbox-tags">
              {entry.tags.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="fl-bw-btn"
                  title="点击移除标签"
                  onClick={() => void onMutate({ removeTags: [t] })}
                >
                  {t} ×
                </button>
              ))}
              <input
                aria-label="添加标签"
                placeholder="+ 标签(回车)"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && tagInput.trim()) {
                    e.preventDefault();
                    void onMutate({ addTags: [tagInput.trim()] });
                    setTagInput('');
                  }
                }}
              />
            </div>
            <input
              aria-label="快捷备注"
              className="fl-vault-lightbox-note"
              placeholder="备注…"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={() => {
                if (noteDraft !== (entry.note ?? '')) void onMutate({ note: noteDraft });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
            />
          </div>
        )}

        <div className="fl-vault-lightbox-footer">
          <span>{ext.toUpperCase() || '文件'}</span>
          {entry.fileMeta?.widthPx && entry.fileMeta?.heightPx && (
            <span>
              {entry.fileMeta.widthPx} × {entry.fileMeta.heightPx} px
            </span>
          )}
          <span>{formatFileSize(entry.fileMeta?.sizeBytes ?? 0)}</span>
          {entry.sourcePath && <code title={entry.sourcePath}>{entry.sourcePath}</code>}
        </div>
      </div>
    </div>
  );
}
