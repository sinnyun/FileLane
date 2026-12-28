import { memo, type CSSProperties } from 'react';
import { ViewportPortal } from '@xyflow/react';
import type { SwimlaneColumnRect, SwimlaneFrameLayout } from '../logic/swimlanes';

const STAGE_ACCENTS: readonly string[] = [
  '#64748b',
  '#d05a00',
  '#db3158',
  '#7350dd',
  '#00847d',
  '#2672cd',
];

export interface CanvasSwimlaneLayerProps {
  frame: SwimlaneFrameLayout;
  focusedStage: string | null;
  hoveredStage: string | null;
  onAddToLane: (lane: SwimlaneColumnRect) => void;
  onToggleLaneColumns: (stage: string) => void;
  onToggleFocusLane: (lane: SwimlaneColumnRect) => void;
}

/**
 * Architectural swimlane framework layer rendered directly in the React Flow
 * canvas coordinate space via `<ViewportPortal>` (strictly behind nodes and
 * edges — never materialized as canvas nodes).
 */
export const CanvasSwimlaneLayer = memo(function CanvasSwimlaneLayer({
  frame,
  focusedStage,
  hoveredStage,
  onAddToLane,
  onToggleLaneColumns,
  onToggleFocusLane,
}: CanvasSwimlaneLayerProps) {
  return (
    <ViewportPortal>
      <div
        className="fl-rf-swimlane-frame"
        data-testid="canvas-swimlane-layer"
        style={{
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height,
        }}
      >
        {frame.lanes.map((lane) => {
          const isFocused = focusedStage === lane.stage;
          const isReceded = focusedStage !== null && !isFocused;
          const isHovered = hoveredStage === lane.stage;
          const isDouble = lane.columns === 2;
          const accent = STAGE_ACCENTS[lane.index % STAGE_ACCENTS.length]!;

          const colClassName = [
            'fl-rf-swimlane-col',
            isFocused ? 'is-focused' : '',
            isReceded ? 'is-receded' : '',
            isHovered ? 'is-drop-hover' : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <section
              key={lane.stage}
              className={colClassName}
              data-swimlane-stage={lane.stage}
              data-swimlane-columns={lane.columns}
              style={{
                '--lane-accent': accent,
                left: lane.x - frame.x,
                top: lane.y - frame.y,
                width: lane.width,
                height: lane.height,
              } as CSSProperties}
              aria-label={`泳道 ${lane.stage}`}
            >
              <header className="fl-rf-swimlane-header" style={{ height: frame.headerHeight }}>
                <div className="fl-rf-swimlane-title-group">
                  <span className="fl-rf-swimlane-num">{lane.num}</span>
                  <span className="fl-rf-swimlane-label" title={lane.stage}>{lane.label}</span>
                  <span
                    className="fl-rf-swimlane-count"
                    title={`${lane.itemIds.length} 个项目`}
                  >
                    {lane.itemIds.length}
                  </span>
                </div>
                <div className="fl-rf-swimlane-controls nodrag nopan">
                  <button
                    type="button"
                    className="fl-rf-swimlane-btn"
                    title={`新建文件到「${lane.label}」`}
                    aria-label={`新建文件到 ${lane.stage}`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddToLane(lane);
                    }}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className={isDouble ? 'fl-rf-swimlane-btn is-active' : 'fl-rf-swimlane-btn'}
                    title={isDouble ? '切换单列泳道' : '切换双列泳道'}
                    aria-label={`切换 ${lane.stage} 列数`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleLaneColumns(lane.stage);
                    }}
                  >
                    ⊞
                  </button>
                  <button
                    type="button"
                    className={isFocused ? 'fl-rf-swimlane-btn is-active' : 'fl-rf-swimlane-btn'}
                    title={isFocused ? '退出泳道聚焦' : '聚焦此泳道'}
                    aria-label={isFocused ? `退出聚焦 ${lane.stage}` : `聚焦 ${lane.stage}`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFocusLane(lane);
                    }}
                  >
                    ◎
                  </button>
                </div>
              </header>
              <div className="fl-rf-swimlane-body" aria-hidden="true" />
            </section>
          );
        })}
      </div>
    </ViewportPortal>
  );
});
