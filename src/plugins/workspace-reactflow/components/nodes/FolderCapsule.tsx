import { memo, useSyncExternalStore } from 'react';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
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
  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      className="fl-rf-folder-capsule"
      showFormatBadge={false}
      toolbarActions={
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
          展开文件夹
        </button>
      }
    >
      <div className="fl-rf-folder-capsule-content" data-stage={view?.stage}
        data-linked={!!view?.lensMatchedRelPaths.size || undefined}
        title={item.sourcePath || item.title}>
        <FolderIcon size={16} />
        {view && (view.stage === 'production' || view.stage === 'order') && (
          <span className="fl-capsule-stage">{view.stageLabel}</span>
        )}
        <span className="fl-rf-folder-capsule-title">{item.title}</span>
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
          ⌄
        </button>
      </div>
    </BaseCanvasNode>
  );
});
