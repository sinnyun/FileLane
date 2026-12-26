import { memo } from 'react';
import { ViewportPortal } from '@xyflow/react';
import type { SwimlaneColumnRect, SwimlaneFrameLayout } from '../logic/swimlanes';

const STAGE_ACCENTS: readonly string[] = [
  'var(--muted-foreground, #8b95a5)',
  '#0284c7',
  '#4f46e5',
  '#0d9488',
  '#d97706',
  '#16a34a',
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
          gap: frame.gap,
        }}
      >
        {frame.lanes.map((lane) => {
          const isBlank = lane.index === 0;
          const isFocused = focusedStage === lane.stage;
          const isReceded = focusedStage !== null && !isFocused;
          const isHovered = hoveredStage === lane.stage;
          const isDouble = lane.columns === 2;
          const accent = STAGE_ACCENTS[lane.index % STAGE_ACCENTS.length]!;

          const colClassName = [
            'fl-rf-swimlane-col',
            lane.index % 2 === 1 ? 'is-alt' : '',
            isBlank ? 'is-blank' : '',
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
              style={{ width: lane.width, height: lane.height }}
              aria-label={`泳道 ${lane.stage}`}
            >
              <header
                className="fl-rf-swimlane-header"
                style={{
                  height: frame.headerHeight,
                  borderTopColor: accent,
                }}
              >
                <div className="fl-rf-swimlane-title-group">
                  <span
                    className={
                      isBlank
                        ? 'fl-rf-swimlane-num fl-rf-swimlane-num--blank'
                        : 'fl-rf-swimlane-num'
                    }
                    style={!isBlank ? { color: accent } : undefined}
                  >
                    {lane.num}
                  </span>
                  <span
                    className={
                      isBlank
                        ? 'fl-rf-swimlane-label fl-rf-swimlane-label--blank'
                        : 'fl-rf-swimlane-label'
                    }
                    title={lane.stage}
                  >
                    {lane.label}
                  </span>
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
