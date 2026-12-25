import ImageIcon from 'kubai-icons-react/line/icons/image';
import type { CanvasItem, LODLevel } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';

function formatLodBadge(lod: LODLevel): string {
  switch (lod) {
    case 'lod0':
      return 'LOD0';
    case 'lod1':
      return 'LOD1';
    case 'lod2':
      return 'LOD2';
    case 'original':
      return 'ORG';
  }
}

export interface ImageNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/** Image media node extending BaseCanvasNode with a full-bleed rounded thumbnail, hover LOD pill, and double-click Lightbox. */
export function ImageNode({ item, selected, lineageRole }: ImageNodeProps) {
  const actions = useWorkspaceActions();
  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
    >
      <div
        className="fl-rf-image-body"
        onDoubleClick={(event) => {
          event.stopPropagation();
          actions.openLightbox(item);
        }}
      >
        <div className="fl-rf-image-frame">
          {item.displayUrl ? (
            <img
              className="fl-rf-image-thumb"
              src={item.displayUrl}
              alt={item.title}
              loading="lazy"
              draggable={false}
            />
          ) : (
            <div className="fl-rf-image-placeholder">
              <ImageIcon size={24} />
            </div>
          )}
          <span className={`fl-rf-lod-badge fl-rf-lod-badge--${item.loadedLod}`}>
            {formatLodBadge(item.loadedLod)}
          </span>
        </div>
      </div>
    </BaseCanvasNode>
  );
}
