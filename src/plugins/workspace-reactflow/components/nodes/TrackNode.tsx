import type { MouseEvent } from 'react';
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
 * Rendered directly inside the React Flow canvas behind member cards:
 * - Translucent, low-saturation background lane sitting directly on the dot-grid canvas
 * - Minimal `TrackHeader`: stage number pill + title + node count + add + column toggle + focus button
 * - Track body does not intercept pointer events over cards or empty canvas space
 */
export function TrackNode({ item, selected = false, lineageRole, childCount = 0 }: TrackNodeProps) {
  const actions = useWorkspaceActions();
  const doubleCol = item.metadata.trackColumns === 2;
  const stageKey =
    typeof item.metadata.swimlaneKey === 'string' && item.metadata.swimlaneKey.trim().length > 0
      ? item.metadata.swimlaneKey.trim()
      : item.title;
  const { num, label } = parseTrackHeader(item.title, item.metadata.swimlaneOrder);
  const isBlankTrack = num === '00' || label === 'Unassigned' || label === '默认空白';
  const displayLabel = label === 'Unassigned' ? '默认空白' : label;
  const isFocused = actions.focusedContainerId === item.id;
  const isReceded =
    actions.focusedContainerId !== null &&
    actions.focusedContainerId !== item.id &&
    item.parentGroupId !== actions.focusedContainerId;

  const handleAddItem = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.addItemToTrack(item.id, stageKey);
  };

  const handleToggleLayout = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.toggleTrackColumns(item.id);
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
      data-track-stage={stageKey}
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
            className="fl-rf-track-node-btn"
            title={`新建文件到「${displayLabel}」`}
            aria-label={`新建文件到 ${item.title}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={handleAddItem}
          >
            +
          </button>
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
      <div className="fl-rf-track-node-body">
        {childCount === 0 ? (
          <button
            type="button"
            className="fl-rf-track-node-empty nodrag nopan"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={handleAddItem}
          >
            + 添加文件到此轨道
          </button>
        ) : null}
      </div>
    </div>
  );
}
