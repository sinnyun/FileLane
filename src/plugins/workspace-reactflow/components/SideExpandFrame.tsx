import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem } from '@shared/domain';
import { NodeKindIcon } from './nodes/BaseCanvasNode';
import { getFormatBadge } from './nodes/helpers';

export interface SideExpandFrameProps {
  folder: CanvasItem;
  childrenItems: CanvasItem[];
  onClose: () => void;
  onPinRef: (sourceFolderId: string, child: CanvasItem) => void;
  onOpenLightbox: (child: CanvasItem) => void;
}

/**
 * Lattice side-by-side expanded FolderBrowseFrame opened when clicking a
 * stacked folder card (`堆叠旁展`), reusing the same elevation tokens.
 */
export function SideExpandFrame({
  folder,
  childrenItems,
  onClose,
  onPinRef,
  onOpenLightbox,
}: SideExpandFrameProps) {
  return (
    <aside
      className="fl-rf-side-expand"
      data-testid="side-expand-frame"
      aria-label={`${folder.title} 旁展文件夹框`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="fl-rf-side-expand-header">
        <div className="fl-rf-side-expand-title">
          <FolderOpenIcon size={14} />
          <span className="truncate">{folder.title} · 旁展</span>
          <span className="fl-rf-folder-count">{childrenItems.length}</span>
        </div>
        <button type="button" className="fl-rf-btn-xs" onClick={onClose}>
          <XIcon size={12} />
          收起框
        </button>
      </div>

      <div className="fl-rf-side-expand-grid">
        {childrenItems.length === 0 ? (
          <div className="fl-rf-quickpeek-empty">该文件夹暂无子项</div>
        ) : (
          childrenItems.map((child) => {
            const badge = getFormatBadge(child);
            return (
              <div
                key={child.id}
                className="fl-rf-side-expand-card"
                onDoubleClick={() => onOpenLightbox(child)}
              >
                <div className="fl-rf-side-expand-thumb">
                  {child.kind === 'image' && child.displayUrl ? (
                    <img src={child.displayUrl} alt={child.title} draggable={false} />
                  ) : (
                    <NodeKindIcon kind={child.kind} size={18} />
                  )}
                  {badge ? (
                    <span
                      className="fl-rf-folder-tile-badge"
                      style={{ background: badge.bg, color: badge.fg }}
                    >
                      {badge.label}
                    </span>
                  ) : null}
                </div>
                <div className="fl-rf-side-expand-meta">
                  <span className="truncate">{child.title}</span>
                  <button
                    type="button"
                    className="fl-rf-qp-row-btn"
                    title="作为独立引用卡钉到画布"
                    onClick={() => onPinRef(folder.id, child)}
                  >
                    +引用
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
