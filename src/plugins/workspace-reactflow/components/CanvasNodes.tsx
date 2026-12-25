import { memo, type MouseEvent } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { LODLevel } from '@shared/domain';
import type { CanvasFlowNode } from '../types';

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

function getKindLabel(kind: CanvasFlowNode['data']['item']['kind']): string {
  switch (kind) {
    case 'folder':
      return 'DIR';
    case 'archive':
      return 'ZIP';
    case 'group':
      return 'GRP';
    case 'note':
      return 'NOTE';
    case 'image':
      return 'IMG';
    case 'file':
      return 'FILE';
  }
}

export const CanvasItemNode = memo(function CanvasItemNode({
  data,
  selected,
}: NodeProps<CanvasFlowNode>) {
  const { item, onExpandArchive } = data;
  const archivePath = item.sourcePath ?? item.archiveSource?.archivePath ?? '';

  const handleExpandClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    if (archivePath) {
      onExpandArchive(item.id, archivePath);
    }
  };

  const classNames = [
    'fl-rf-node',
    `fl-rf-node--${item.kind}`,
    selected ? 'fl-rf-node--selected' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classNames} data-item-id={item.id} data-item-kind={item.kind}>
      <Handle className="fl-rf-handle" type="target" position={Position.Left} />

      {item.kind === 'image' ? (
        <div className="fl-rf-image-body">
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
                <span>IMG</span>
              </div>
            )}
            <span className={`fl-rf-lod-badge fl-rf-lod-badge--${item.loadedLod}`}>
              {formatLodBadge(item.loadedLod)}
            </span>
          </div>
          <div className="fl-rf-caption" title={item.title}>
            {item.title}
          </div>
        </div>
      ) : item.kind === 'archive' ? (
        <div className="fl-rf-card-body">
          <div className="fl-rf-card-header">
            <span className="fl-rf-kind-pill fl-rf-kind-pill--archive">
              {getKindLabel(item.kind)}
            </span>
            <span className="fl-rf-card-title" title={item.title}>
              {item.title}
            </span>
          </div>
          <button
            type="button"
            className="fl-rf-expand-btn"
            onClick={handleExpandClick}
            disabled={!archivePath}
          >
            Expand Archive
          </button>
        </div>
      ) : (
        <div className="fl-rf-card-body">
          <div className="fl-rf-card-header">
            <span className={`fl-rf-kind-pill fl-rf-kind-pill--${item.kind}`}>
              {getKindLabel(item.kind)}
            </span>
            <span className="fl-rf-card-title" title={item.title}>
              {item.title}
            </span>
          </div>
          {item.sourcePath ? (
            <div className="fl-rf-card-meta" title={item.sourcePath}>
              {item.sourcePath}
            </div>
          ) : null}
        </div>
      )}

      <Handle className="fl-rf-handle" type="source" position={Position.Right} />
    </div>
  );
});
