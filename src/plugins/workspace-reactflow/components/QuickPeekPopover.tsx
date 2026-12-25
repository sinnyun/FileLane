import { useCallback, useEffect, useState } from 'react';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem } from '@shared/domain';
import { getFormatBadge, parseVersionEntries } from './nodes/helpers';
import { NodeKindIcon } from './nodes/BaseCanvasNode';
import type { QuickPeekMode } from '../types/workspaceActions';

export interface QuickPeekPopoverProps {
  item: CanvasItem;
  mode: QuickPeekMode;
  anchorX: number;
  anchorY: number;
  childrenItems: CanvasItem[];
  onClose: () => void;
  onModeChange: (mode: QuickPeekMode) => void;
  onSelectVersion: (itemId: string, versionId: string) => void;
  onPinRef: (sourceFolderId: string, child: CanvasItem) => void;
  onOpenLightbox: (child: CanvasItem) => void;
}

const POPOVER_WIDTH = 310;
const POPOVER_HEIGHT = 360;

/**
 * Unified Lattice QuickPeekPopover:
 * - Switches between `folder` (速览) and `version` (版本封面) modes in a single component
 * - Clamps position inside the viewport
 * - `200ms cubic-bezier(0.2, 0, 0, 1)` entrance
 */
export function QuickPeekPopover({
  item,
  mode,
  anchorX,
  anchorY,
  childrenItems,
  onClose,
  onModeChange,
  onSelectVersion,
  onPinRef,
  onOpenLightbox,
}: QuickPeekPopoverProps) {
  const [closing, setClosing] = useState(false);

  const handleClose = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 140);
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleClose]);

  const left =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(anchorX, window.innerWidth - POPOVER_WIDTH - 12))
      : anchorX;
  const top =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(anchorY, window.innerHeight - POPOVER_HEIGHT - 12))
      : anchorY;

  const versions = parseVersionEntries(item);
  const activeVersionId =
    typeof item.metadata.activeVersionId === 'string'
      ? item.metadata.activeVersionId
      : versions[0]?.id;

  const imageChildren = childrenItems.filter((c) => c.kind === 'image');
  const otherChildren = childrenItems.filter((c) => c.kind !== 'image');

  return (
    <div
      className={closing ? 'fl-rf-quickpeek is-closing' : 'fl-rf-quickpeek'}
      style={{ left: `${left}px`, top: `${top}px`, width: `${POPOVER_WIDTH}px` }}
      role="dialog"
      aria-label="悬浮速览面板"
      data-testid="quick-peek-popover"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="fl-rf-quickpeek-header">
        <div className="fl-rf-quickpeek-title">
          {mode === 'folder' ? <FolderOpenIcon size={14} /> : <LayersIcon size={14} />}
          <span className="truncate">{item.title}</span>
        </div>
        <button
          type="button"
          className="fl-rf-icon-btn"
          aria-label="收起悬浮面板"
          onClick={handleClose}
        >
          <XIcon size={13} />
        </button>
      </div>

      <div className="fl-rf-quickpeek-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'folder'}
          className={mode === 'folder' ? 'fl-rf-qp-tab is-active' : 'fl-rf-qp-tab'}
          onClick={() => onModeChange('folder')}
        >
          文件夹
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'version'}
          className={mode === 'version' ? 'fl-rf-qp-tab is-active' : 'fl-rf-qp-tab'}
          onClick={() => onModeChange('version')}
        >
          版本封面
        </button>
      </div>

      {mode === 'folder' ? (
        <div className="fl-rf-quickpeek-body">
          {childrenItems.length === 0 ? (
            <div className="fl-rf-quickpeek-empty">当前项目暂无子文件</div>
          ) : (
            <>
              {imageChildren.length > 0 ? (
                <div className="fl-rf-quickpeek-img-grid">
                  {imageChildren.map((child) => (
                    <div
                      key={child.id}
                      className="fl-rf-quickpeek-img-card"
                      title={`${child.title}（点击放大，右键/按钮钉到画布）`}
                      onClick={() => onOpenLightbox(child)}
                    >
                      {child.displayUrl ? (
                        <img src={child.displayUrl} alt={child.title} draggable={false} />
                      ) : (
                        <div className="fl-rf-quickpeek-img-ph">
                          <NodeKindIcon kind={child.kind} size={18} />
                        </div>
                      )}
                      <button
                        type="button"
                        className="fl-rf-quickpeek-pin"
                        title="作为独立引用卡钉到画布（保留原文件）"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPinRef(item.id, child);
                        }}
                      >
                        +引用
                      </button>
                      <span className="fl-rf-quickpeek-img-name truncate">{child.title}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {otherChildren.length > 0 ? (
                <div className="fl-rf-quickpeek-list">
                  {otherChildren.map((child) => {
                    const badge = getFormatBadge(child);
                    return (
                      <div key={child.id} className="fl-rf-quickpeek-row">
                        <NodeKindIcon kind={child.kind} size={13} />
                        <span className="truncate flex-1">{child.title}</span>
                        {badge ? (
                          <span
                            className="fl-rf-folder-list-badge"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {badge.label}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="fl-rf-qp-row-btn"
                          title="创建独立引用卡到画布"
                          onClick={() => onPinRef(item.id, child)}
                        >
                          引用
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : (
        <div className="fl-rf-quickpeek-body">
          {versions.length === 0 ? (
            <div className="fl-rf-quickpeek-empty">该节点尚未记录多版本历史</div>
          ) : (
            <div className="fl-rf-version-list">
              {versions.map((ver) => {
                const active = ver.id === activeVersionId;
                return (
                  <button
                    key={ver.id}
                    type="button"
                    className={active ? 'fl-rf-version-row is-active' : 'fl-rf-version-row'}
                    onClick={() => onSelectVersion(item.id, ver.id)}
                  >
                    <span
                      className="fl-rf-version-swatch"
                      style={{ background: ver.color || '#004369' }}
                    />
                    <span className="fl-rf-version-info">
                      <span className="fl-rf-version-label">{ver.label}</span>
                      <span className="fl-rf-version-time">
                        {ver.timestamp}
                        {active ? ' · 当前封面' : ''}
                      </span>
                    </span>
                    <span className="fl-rf-version-ext">{ver.ext.toUpperCase()}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
