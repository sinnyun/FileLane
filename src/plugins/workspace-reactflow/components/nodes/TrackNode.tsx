import { useState, type MouseEvent } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { stopNodeEvent } from './helpers';

export interface TrackNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
  childCount?: number;
}

function parseTrackHeader(title: string, order: unknown): { num: string; label: string } {
  const match = title.match(/^(\d{2})\s+(.+)$/);
  if (match) {
    return { num: match[1]!, label: match[2]! };
  }
  const idx = typeof order === 'number' && Number.isFinite(order) ? Math.max(0, Math.floor(order)) : 0;
  return {
    num: String(idx).padStart(2, '0'),
    label: title || '默认空白',
  };
}

/**
 * Dedicated Lattice `TrackContainer` node (NOT a FolderNode!).
 *
 * Visually matches `lattice_2/code.html` & `lattice_9/code.html`:
 * - Translucent, low-saturation background lane sitting behind member cards
 * - Minimal `TrackHeader`: stage number pill + title + node count + column toggle + focus button
 * - Zero folder icons, zero folder view mode bars, zero quick-peek/side-expand folder controls
 */
export function TrackNode({ item, selected = false, lineageRole, childCount = 0 }: TrackNodeProps) {
  const actions = useWorkspaceActions();
  const [doubleCol, setDoubleCol] = useState(item.metadata.trackColumns === 2);
  const { num, label } = parseTrackHeader(item.title, item.metadata.swimlaneOrder);
  const isBlankTrack = num === '00' || label === 'Unassigned' || label === '默认空白';
  const displayLabel = label === 'Unassigned' ? '默认空白' : label;
  const isFocused = actions.focusedContainerId === item.id;
  const isReceded =
    actions.focusedContainerId !== null &&
    actions.focusedContainerId !== item.id &&
    item.parentGroupId !== actions.focusedContainerId;

  const handleToggleLayout = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    const next = !doubleCol;
    setDoubleCol(next);
    actions.updateItemMetadata(item.id, { trackColumns: next ? 2 : 1 });
  };

  const handleToggleFocus = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (isFocused) {
      actions.exitFocus();
    } else {
      actions.focusContainer(item.id);
    }
  };

  const rootClassName = [
    'fl-rf-track-node',
    selected ? 'is-selected' : '',
    isFocused ? 'is-focused' : '',
    isReceded ? 'is-receded' : '',
    lineageRole ? `fl-rf-node--lineage-${lineageRole}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rootClassName}
      data-item-id={item.id}
      data-item-kind="track"
      data-track-columns={doubleCol ? '2' : '1'}
    >
      <header className="fl-rf-track-node-header">
        <div className="fl-rf-track-node-title-group">
          <span
            className={
              isBlankTrack
                ? 'fl-rf-track-node-num fl-rf-track-node-num--blank'
                : 'fl-rf-track-node-num'
            }
          >
            {num}
          </span>
          <span
            className={
              isBlankTrack
                ? 'fl-rf-track-node-label fl-rf-track-node-label--blank'
                : 'fl-rf-track-node-label'
            }
            title={item.title}
          >
            {displayLabel}
          </span>
        </div>
        <div className="fl-rf-track-node-controls nodrag nopan">
          <span className="fl-rf-track-node-count" title={`${childCount} 个项目`}>
            {childCount}
          </span>
          <button
            type="button"
            className={doubleCol ? 'fl-rf-track-node-btn is-active' : 'fl-rf-track-node-btn'}
            title={doubleCol ? '切换单列轨道' : '切换双列轨道'}
            aria-label="切换轨道布局"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={handleToggleLayout}
          >
            ⊞
          </button>
          <button
            type="button"
            className={
              isFocused
                ? 'fl-rf-track-node-btn fl-rf-track-node-btn--focus is-active'
                : 'fl-rf-track-node-btn fl-rf-track-node-btn--focus'
            }
            title={isFocused ? '退出轨道聚焦' : '聚焦此轨道'}
            aria-label={isFocused ? `退出聚焦 ${item.title}` : `聚焦 ${item.title}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={handleToggleFocus}
          >
            ◎
          </button>
        </div>
      </header>
      <div className="fl-rf-track-node-body" aria-hidden="true" />
    </div>
  );
}
