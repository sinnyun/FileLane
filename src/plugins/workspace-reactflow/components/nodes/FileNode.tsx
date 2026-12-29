import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { BaseCanvasNode, NodeKindIcon } from './BaseCanvasNode';
import { getNodeKindLabel } from './helpers';

export interface FileNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/** Generic file card extending BaseCanvasNode with an icon badge, kind label, and path subtitle. */
export function FileNode({ item, selected, lineageRole }: FileNodeProps) {
  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
    >
      <div className="fl-rf-card-body">
        <div className="fl-rf-card-header">
          <span className={`fl-rf-icon-badge fl-rf-icon-badge--${item.kind}`}>
            <NodeKindIcon kind={item.kind} size={15} />
          </span>
          <MiddleEllipsis className="fl-rf-card-title" text={item.title}/>
          <span className="fl-rf-kind-micro">{getNodeKindLabel(item.kind)}</span>
        </div>
        {item.sourcePath ? (
          <div className="fl-rf-card-meta" title={item.sourcePath}>
            {item.sourcePath}
          </div>
        ) : null}
      </div>
    </BaseCanvasNode>
  );
}
