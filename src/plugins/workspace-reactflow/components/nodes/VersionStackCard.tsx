import type { MouseEvent } from 'react';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { parseVersionEntries, stopNodeEvent } from './helpers';

export interface VersionStackCardProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/**
 * Lattice VersionStackCard extending BaseCanvasNode:
 * - Three-layer vertical stacked deck (back/mid/front)
 * - Active version label + total version count pill
 * - Clicking the card or toolbar button opens the shared QuickPeekPopover in `version` mode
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

  const handleOpenPicker = (event: MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    actions.openQuickPeek({
      itemId: item.id,
      mode: 'version',
      anchorX: rect.right + 12,
      anchorY: rect.top,
    });
  };

  return (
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
          title="切换版本封面"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            stopNodeEvent(event);
            handleOpenPicker(event);
          }}
        >
          选封
        </button>
      }
    >
      <div className="fl-rf-vstack" onClick={handleOpenPicker}>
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
  );
}
