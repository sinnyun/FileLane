import { useEffect } from 'react';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem } from '@shared/domain';
import { getFormatBadge } from './nodes/helpers';
import { NodeKindIcon } from './nodes/BaseCanvasNode';

export interface LightboxModalProps {
  item: CanvasItem;
  onClose: () => void;
}

/** Frameless image/file Lightbox viewer opened by double-clicking images or clicking inside QuickPeek. */
export function LightboxModal({ item, onClose }: LightboxModalProps) {
  const badge = getFormatBadge(item);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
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
      onClick={onClose}
    >
      <div className="fl-rf-lightbox-inner" onClick={(e) => e.stopPropagation()}>
        <div className="fl-rf-lightbox-header">
          <div className="fl-rf-lightbox-title">
            <span className="truncate">{item.title}</span>
            {badge ? (
              <span
                className="fl-rf-folder-list-badge"
                style={{ background: badge.bg, color: badge.fg }}
              >
                {badge.label}
              </span>
            ) : null}
          </div>
          <button type="button" className="fl-rf-btn-xs" onClick={onClose}>
            <XIcon size={13} />
            Esc 关闭
          </button>
        </div>

        <div className="fl-rf-lightbox-stage">
          {item.displayUrl && item.kind === 'image' ? (
            <img src={item.displayUrl} alt={item.title} />
          ) : (
            <div className="fl-rf-lightbox-placeholder">
              <NodeKindIcon kind={item.kind} size={40} />
              <strong>{item.title}</strong>
              <span>{item.sourcePath ?? item.mimeType ?? item.kind}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
