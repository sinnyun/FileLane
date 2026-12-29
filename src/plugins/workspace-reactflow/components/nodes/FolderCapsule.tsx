import { ChevronDownIcon, FolderIcon, FolderOpenIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { FolderBrowserToolbarAction } from './FolderBrowserToolbarAction';
import { memo, useSyncExternalStore } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { FolderReferenceMarker } from './FolderReferenceMarker';
import { folderReferenceMarker } from '../../logic/folderReferenceMarker';
import { isItemLocked } from './helpers';

export const FolderCapsule = memo(function FolderCapsule({
  item,
  selected,
  lineageRole,
}: {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}) {
  const actions = useWorkspaceActions();
  const view = useSyncExternalStore(actions.subscribeIntelligence,
    () => actions.getFolderIntelligenceView(item.sourcePath ?? null));
  const locked = isItemLocked(item);
  const referenceMarker=folderReferenceMarker(item,actions.getCanvasRootPath?.());
  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      className="fl-rf-folder-capsule"
      showFormatBadge={false}
      toolbarActions={
        <>
        <FolderBrowserToolbarAction item={item} selected={selected}/>
        <button
          type="button"
          className="fl-rf-toolbar-btn"
          disabled={locked}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            actions.toggleFolderCapsule(item.id);
          }}
        >
          <FolderOpenIcon size={11} aria-hidden="true" />展开文件夹
        </button>
        </>
      }
    >
      <div className="fl-rf-folder-capsule-content" data-folder-reference={referenceMarker??undefined} data-stage={view?.stage}
        data-linked={!!view?.lensMatchedRelPaths.size || undefined}
        title={item.sourcePath || item.title}>
        <FolderIcon size={16} />
        {view && (view.stage === 'production' || view.stage === 'order') && (
          <span className="fl-capsule-stage">{view.stageLabel}</span>
        )}
        <MiddleEllipsis className="fl-rf-folder-capsule-title" text={item.title}/>
        {referenceMarker?<FolderReferenceMarker kind={referenceMarker} path={item.sourcePath} compact/>:null}
        <button
          type="button"
          className="fl-rf-folder-capsule-expand nodrag nopan"
          title="展开文件夹内容"
          aria-label={`展开文件夹 ${item.title}`}
          disabled={locked}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            actions.toggleFolderCapsule(item.id);
          }}
        >
          <ChevronDownIcon size={14} />
        </button>
      </div>
    </BaseCanvasNode>
  );
});
