import { ArchiveIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import type { MouseEvent } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import type { ExpandArchiveHandler } from '../../types';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { stopNodeEvent } from './helpers';

export interface ArchiveNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
  onExpandArchive: ExpandArchiveHandler;
}

/** Archive container node extending BaseCanvasNode with one-click archive expansion. */
export function ArchiveNode({
  item,
  selected,
  lineageRole,
  onExpandArchive,
}: ArchiveNodeProps) {
  const actions = useWorkspaceActions();
  const archivePath = item.sourcePath ?? item.archiveSource?.archivePath ?? '';

  const handleCardExpand = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (archivePath) {
      onExpandArchive(item.id, archivePath);
    }
  };

  const handleToolbarExpand = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (archivePath) {
      actions.expandArchive(item.id, archivePath);
    }
  };

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
      toolbarActions={
        <button
          type="button"
          className="fl-rf-toolbar-btn fl-rf-toolbar-btn--expand"
          title="展开压缩包"
          disabled={!archivePath}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={handleToolbarExpand}
        >
          <ArchiveIcon size={13} aria-hidden="true" />展开
        </button>
      }
    >
      <div className="fl-rf-card-body">
        <div className="fl-rf-card-header">
          <span className="fl-rf-icon-badge fl-rf-icon-badge--archive">
            <ArchiveIcon size={15} />
          </span>
          <MiddleEllipsis className="fl-rf-card-title" text={item.title}/>
        </div>
        {item.sourcePath ? (
          <div className="fl-rf-card-meta" title={item.sourcePath}>
            {item.sourcePath}
          </div>
        ) : null}
        <button
          type="button"
          className="fl-rf-expand-btn"
          onClick={handleCardExpand}
          disabled={!archivePath}
        >
          <ArchiveIcon size={13} aria-hidden="true" />展开压缩包
        </button>
      </div>
    </BaseCanvasNode>
  );
}
