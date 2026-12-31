import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { PublicArchiveEntry } from '@shared/domain';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import { fileExtensionOf } from '@core/services/assetMedia.service';
import { AssetThumbImage } from './AssetThumbImage';
import { formatFileSize } from '@core/file-browser';
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileIcon,
  XIcon,
} from '@shared/icons';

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
}

/**
 * Built-in fullscreen Lightbox viewer driven by `ctx.assetMedia.resolveViewer('lightbox', entry)`.
 * Handles Escape/Arrow keys locally on the focused modal container (zero global keydown listeners).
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
}: AssetLightboxProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const mediaVersion = useSyncExternalStore(
    ctx.assetMedia.subscribe,
    ctx.assetMedia.getVersion,
  );
  const pluginViewer =
    mediaVersion >= 0 ? ctx.assetMedia.resolveViewer('lightbox', entry) : null;

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  const thumbState = entry.fileMeta?.thumbState ?? 'none';
  const providerKey = (!entry.diskIdentity?.status || entry.diskIdentity.status === 'online' || thumbState === 'ready') && entry.sourcePath
    ? ctx.assetMedia.thumbnailProviderKey(entry.fileMeta?.ext || fileExtensionOf(entry.sourcePath)) : '';
  const nativeThumb = !entry.fileMeta?.thumbProviderVer?.startsWith('extension:') &&
    (thumbState === 'ready' || thumbState === 'pending');
  const showImage = Boolean(vaultId) && (nativeThumb || Boolean(providerKey));
  const iconFallback = (
    <div className="fl-vault-lightbox-fallback">
      <FileIcon size={56} />
      <span>{entry.fileMeta?.ext?.toUpperCase() || 'FILE'}</span>
      <p>暂无内置缩略图，可点击右上角用系统预览或默认程序打开。</p>
    </div>
  );
  const fallback = entry.paletteColors?.length ? (
    <div className="fl-vault-lightbox-palette">
      {entry.paletteColors.map((hex, i) => (
        <div key={i} className="fl-vault-lightbox-swatch" style={{ backgroundColor: hex }}><span>{hex}</span></div>
      ))}
    </div>
  ) : showImage ? (
    <AssetThumbImage src={buildAssetThumbUrl(vaultId!, entry.id, 1024, entry.updatedAt + (providerKey ? '|' + providerKey : ''))}
      alt={entry.title} fallback={iconFallback} />
  ) : iconFallback;

  return (
    <div
      ref={modalRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${entry.title}`}
      className="fl-vault-lightbox"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        } else if (e.key === 'ArrowLeft' && canPrev) {
          e.stopPropagation();
          onPrev();
        } else if (e.key === 'ArrowRight' && canNext) {
          e.stopPropagation();
          onNext();
        }
      }}
      onClick={onClose}
    >
      <div className="fl-vault-lightbox-panel" onClick={(e) => e.stopPropagation()}>
        <div className="fl-vault-lightbox-header">
          <strong>{entry.title}</strong>
          <div className="fl-vault-lightbox-actions">
            {entry.sourcePath && onQuickLook && (
              <button
                type="button"
                className="fl-bw-btn"
                onClick={() => onQuickLook(entry)}
              >
                <EyeIcon size={14} />
                系统预览
              </button>
            )}
            {entry.sourcePath && onOpenExternal && (
              <button
                type="button"
                className="fl-bw-btn"
                onClick={() => onOpenExternal(entry.sourcePath!)}
              >
                <ExternalLinkIcon size={14} />
                默认程序打开
              </button>
            )}
            <button
              type="button"
              className="fl-bw-btn"
              aria-label="关闭预览"
              onClick={onClose}
            >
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

          <div className="fl-vault-lightbox-stage">
            {pluginViewer ? pluginViewer.component({ entry, vaultId, slot: 'lightbox', onClose, fallback }) : fallback}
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

        <div className="fl-vault-lightbox-footer">
          <span>{entry.fileMeta?.ext?.toUpperCase() || '文件'}</span>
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
