import { useState } from 'react';
import type { Context } from 'cordis';
import { formatFileSize } from '@core/file-browser';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import type { PublicArchiveEntry } from '@shared/domain';
import {
  Columns2Icon,
  RotateCcwIcon,
  StarIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@shared/icons';

export interface AssetCompareModalProps {
  ctx: Context;
  vaultId: string | null;
  entries: readonly PublicArchiveEntry[];
  isDesktop: boolean;
  onClose: () => void;
}

const RASTER = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif']);

export function AssetCompareModal({ ctx, vaultId, entries, isDesktop, onClose }: AssetCompareModalProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const [bg, setBg] = useState<'dark' | 'light' | 'checker'>('checker');

  const items = entries.slice(0, 4);

  return (
    <div
      className="fl-vault-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`对比查看 ${items.length} 项`}
      tabIndex={-1}
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="fl-vault-lightbox-panel" onClick={(e) => e.stopPropagation()}>
        <div className="fl-vault-lightbox-header">
          <strong>
            <Columns2Icon size={15} /> 多图对比（{items.length} 项）
          </strong>
          <div className="fl-vault-lightbox-actions">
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
              onClick={() => setBg((b) => (b === 'checker' ? 'dark' : b === 'dark' ? 'light' : 'checker'))}
            >
              背景：{bg === 'checker' ? '棋盘' : bg === 'dark' ? '深' : '浅'}
            </button>
            <button type="button" className="fl-bw-btn" aria-label="关闭对比" onClick={onClose}>
              <XIcon size={15} />
            </button>
          </div>
        </div>

        <div
          className={`fl-vault-compare-grid cols-${Math.min(2, items.length)} bg-${bg}`}
          onWheel={(e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            setZoom((z) => Math.max(0.25, Math.min(8, +(z * factor).toFixed(2))));
          }}
          onPointerDown={(e) => {
            setDragging({ sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y });
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            setPan({ x: dragging.ox + (e.clientX - dragging.sx), y: dragging.oy + (e.clientY - dragging.sy) });
          }}
          onPointerUp={() => setDragging(null)}
        >
          {items.map((entry) => {
            const ext = (entry.fileMeta?.ext ?? '').toLowerCase();
            const src =
              isDesktop &&
              entry.sourcePath &&
              (!entry.diskIdentity?.status || entry.diskIdentity.status === 'online') &&
              RASTER.has(ext)
                ? ctx.bridge.toAssetUrl(entry.sourcePath)
                : vaultId
                  ? buildAssetThumbUrl(vaultId, entry.id, 1024, entry.updatedAt)
                  : '';
            return (
              <div key={entry.id} className="fl-vault-compare-cell">
                <div className="fl-vault-compare-stage">
                  {src && (
                    <img
                      src={src}
                      alt={entry.title}
                      draggable={false}
                      style={{
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                      }}
                    />
                  )}
                </div>
                <div className="fl-vault-compare-meta">
                  <strong>{entry.title}</strong>
                  <span>
                    {entry.fileMeta?.widthPx && entry.fileMeta?.heightPx
                      ? `${entry.fileMeta.widthPx}×${entry.fileMeta.heightPx}`
                      : ext.toUpperCase()}
                    {' · '}
                    {formatFileSize(entry.fileMeta?.sizeBytes ?? 0)}
                    {entry.rating ? (
                      <>
                        {' · '}
                        <StarIcon size={10} /> {entry.rating}
                      </>
                    ) : null}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
