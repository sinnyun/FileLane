import type { MouseEvent } from 'react';
import { NodeResizer } from '@xyflow/react';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { isItemLocked, parseVersionEntries, stopNodeEvent } from './helpers';

export interface VersionStackCardProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/**
 * Lattice VersionStackCard extending BaseCanvasNode:
 * - Three-layer vertical stacked deck (back/mid/front)
 * - Active version label + total version count pill
 * - Normal interactions match ImageNode (click selects/drags, double-click opens Lightbox, proportional resize)
 * - Only the selected toolbar `版本` button opens QuickPeekPopover in `version` mode
 */
export function VersionStackCard({ item, selected, lineageRole }: VersionStackCardProps) {
  const actions = useWorkspaceActions();
  const versions = parseVersionEntries(item);
  const activeVersionId =
    typeof item.metadata.activeVersionId === 'string'
      ? item.metadata.activeVersionId
      : versions[0]?.id;
  const activeVersion = versions.find((v) => v.id === activeVersionId) ?? versions[0];
  const coverUrl = activeVersion?.url ?? item.displayUrl;
  const coverColor = activeVersion?.color ?? '#004369';
  const versionLabel = activeVersion?.label ?? 'v1';
  const versionCount = versions.length || 1;

  const handleOpenPicker = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    const rect = event.currentTarget.getBoundingClientRect();
    actions.openQuickPeek({
      itemId: item.id,
      mode: 'version',
      anchorX: rect.right + 12,
      anchorY: rect.top,
    });
  };

  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    actions.openLightbox(coverUrl ? { ...item, displayUrl: coverUrl } : item);
  };

  return (
    <>
      <NodeResizer
        nodeId={item.id}
        isVisible={Boolean(selected) && !isItemLocked(item)}
        keepAspectRatio
        minWidth={64}
        minHeight={64}
        lineClassName="fl-rf-folder-resizer-line"
        handleClassName="fl-rf-folder-resizer-handle"
        onResizeEnd={(_event, params) => {
          actions.resizeItem(
            item.id,
            { x: params.x, y: params.y },
            { width: params.width, height: params.height },
          );
        }}
      />
      <BaseCanvasNode
        item={item}
        selected={selected}
        lineageRole={lineageRole}
        floatingLabel={item.title}
        className="fl-rf-node--version-stack"
        toolbarActions={
          <button
            type="button"
            className="fl-rf-toolbar-btn"
            title="选择版本（打开版本速览）"
            aria-label={`选择版本 ${item.title}`}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleOpenPicker}
          >
            版本
          </button>
        }
      >
        <div className="fl-rf-vstack" onDoubleClick={handleDoubleClick}>
          <div className="fl-rf-vstack-layer fl-rf-vstack-layer--back" aria-hidden="true" />
          <div className="fl-rf-vstack-layer fl-rf-vstack-layer--mid" aria-hidden="true" />
          <div className="fl-rf-vstack-front">
            {coverUrl ? (
              <img src={coverUrl} alt={item.title} className="fl-rf-vstack-img" draggable={false} />
            ) : (
              <div
                className="fl-rf-vstack-cover-placeholder"
                style={{
                  background: `linear-gradient(135deg, ${coverColor} 0%, color-mix(in srgb, ${coverColor} 55%, #191b23) 100%)`,
                }}
              >
                <span className="fl-rf-vstack-cover-ver">{versionLabel}</span>
              </div>
            )}
            <div className="fl-rf-vstack-footer">
              <span className="fl-rf-vstack-badge">
                <LayersIcon size={11} />
                {versionCount} 版本
              </span>
              <span className="fl-rf-vstack-active">{versionLabel}</span>
            </div>
          </div>
        </div>
      </BaseCanvasNode>
    </>
  );
}
