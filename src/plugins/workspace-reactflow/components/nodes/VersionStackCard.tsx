import { LayersIcon } from '@shared/icons';
import type { MouseEvent } from 'react';
import { NodeResizer } from '@xyflow/react';
import { FileCoverFlow } from '@shared/FileCoverFlow';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { isItemLocked, parseVersionEntries, stopNodeEvent, versionFile } from './helpers';

export interface VersionStackCardProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

export function VersionStackCard({ item, selected, lineageRole }: VersionStackCardProps) {
  const actions = useWorkspaceActions();
  const versions = parseVersionEntries(item);
  const activeVersionId =
    typeof item.metadata.activeVersionId === 'string'
      ? item.metadata.activeVersionId
      : versions[0]?.id;
  const activeVersion = versions.find((v) => v.id === activeVersionId) ?? versions[0];
  const coverUrl = activeVersion?.url ?? item.displayUrl;
  const covers = versions.length
    ? versions
    : [
        {
          id: item.id,
          label: item.title,
          ext: item.title.split('.').pop() ?? 'FILE',
          color: '#004369',
          timestamp: '',
          url: item.displayUrl ?? undefined,
        },
      ];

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
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
      className="fl-rf-node--version-stack"
      resizer={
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
      }
      toolbarActions={
        <button
          type="button"
          className="fl-rf-toolbar-btn"
          title="查看成员并选择封面"
          aria-label={`选择版本 ${item.title}`}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={handleOpenPicker}
        >
          <LayersIcon size={11} aria-hidden="true" />版本
        </button>
      }
    >
      <div className="fl-rf-vstack" onDoubleClick={handleDoubleClick}>
        {typeof item.metadata.activeVersionId==='string' && !versions.some(v=>v.id===activeVersionId) &&
          <span role="status" title={item.metadata.activeVersionId}>原封面缺失，请重新选择</span>}
        <FileCoverFlow
          variant="compact"
          items={covers}
          onDragFile={(version, event) =>
            actions.startChildDrag(item.id, versionFile(item, version), event)
          }
          selectedId={activeVersionId}
          cover={(version) => ({
            id: version.id,
            name: version.label,
            color: version.color,
            format: version.ext,
            url: version.url ?? (version.id === activeVersion?.id ? coverUrl : null),
          })}
          onChoose={(version) => {
            if (version.id !== activeVersionId && versions.length)
              actions.updateItemMetadata(item.id, { activeVersionId: version.id });
          }}
        />
      </div>
    </BaseCanvasNode>
  );
}
