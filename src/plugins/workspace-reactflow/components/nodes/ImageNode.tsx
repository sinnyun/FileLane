import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { NodeResizer } from '@xyflow/react';
import ImageIcon from 'kubai-icons-react/line/icons/image';
import type { CanvasItem, LODLevel } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode } from './BaseCanvasNode';
import { computeAspectFitSize, isItemLocked } from './helpers';

const MIN_IMAGE_EDGE = 48;
const DEFAULT_MIN_IMAGE_SIZE = 64;
const RATIO_EPSILON = 0.02;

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

/**
 * Image media node extending BaseCanvasNode:
 * - Automatically fits the node box to the loaded thumbnail's natural aspect ratio
 * - Renders with `object-fit: contain` so images are never cropped or distorted
 * - Proportional-only resizing (`NodeResizer` with `keepAspectRatio`)
 * - Double-click opens Lightbox viewer
 */
export function ImageNode({ item, selected, lineageRole }: ImageNodeProps) {
  const actions = useWorkspaceActions();
  const fallbackThumbUrl = useSyncExternalStore(
    (listener) => (!item.displayUrl ? actions.subscribeLazyThumbs(listener) : () => {}),
    () => (!item.displayUrl ? actions.getLazyThumbUrl(item.id, item.sourcePath) : undefined),
    () => undefined,
  );
  const resolvedDisplayUrl = item.displayUrl || fallbackThumbUrl || null;
  const [naturalRatio, setNaturalRatio] = useState<number | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const fittedKeyRef = useRef<string>('');
  const sizeRef = useRef(item.size);
  useEffect(() => {
    sizeRef.current = item.size;
  }, [item.size]);

  const applyNaturalDimensions = useCallback(
    (nw: number, nh: number): void => {
      if (nw <= 0 || nh <= 0) {
        return;
      }
      const ratio = nw / nh;
      setNaturalRatio(ratio);

      const fitKey = `${item.id}:${nw}x${nh}`;
      if (fittedKeyRef.current === fitKey) {
        return;
      }
      fittedKeyRef.current = fitKey;

      const currentSize = sizeRef.current;
      const currentWidth = Math.max(1, currentSize.width);
      const currentHeight = Math.max(1, currentSize.height);
      const currentRatio = currentWidth / currentHeight;
      if (Math.abs(ratio - currentRatio) / ratio <= RATIO_EPSILON) {
        return;
      }

      const nextSize = computeAspectFitSize(currentSize, nw, nh);
      if (nextSize.width !== currentSize.width || nextSize.height !== currentSize.height) {
        actions.fitItemSize(item.id, nextSize);
      }
    },
    [actions, item.id],
  );

  // Handle already-cached images where `onLoad` may have fired before mount.
  useEffect(() => {
    const img = imgRef.current;
    if (resolvedDisplayUrl && img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      applyNaturalDimensions(img.naturalWidth, img.naturalHeight);
    }
  }, [applyNaturalDimensions, resolvedDisplayUrl]);

  const handleImageLoad = (event: SyntheticEvent<HTMLImageElement>): void => {
    const img = event.currentTarget;
    applyNaturalDimensions(img.naturalWidth, img.naturalHeight);
  };

  const minWidth =
    naturalRatio !== null
      ? naturalRatio >= 1
        ? Math.round(MIN_IMAGE_EDGE * naturalRatio)
        : MIN_IMAGE_EDGE
      : DEFAULT_MIN_IMAGE_SIZE;
  const minHeight =
    naturalRatio !== null
      ? naturalRatio < 1
        ? Math.round(MIN_IMAGE_EDGE / naturalRatio)
        : MIN_IMAGE_EDGE
      : DEFAULT_MIN_IMAGE_SIZE;

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
      resizer={
        <NodeResizer
          nodeId={item.id}
          isVisible={Boolean(selected) && !isItemLocked(item)}
          keepAspectRatio
          minWidth={minWidth}
          minHeight={minHeight}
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
    >
      <div
        className="fl-rf-image-body"
        onDoubleClick={(event) => {
          event.stopPropagation();
          actions.openLightbox(item);
        }}
      >
        <div className="fl-rf-image-frame">
          {resolvedDisplayUrl ? (
            <img
              ref={imgRef}
              className="fl-rf-image-thumb"
              src={resolvedDisplayUrl}
              alt={item.title}
              loading="lazy"
              draggable={false}
              onLoad={handleImageLoad}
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
