import type { CanvasItem, Point2D } from '@shared/domain';
import type { SwimlaneColumnRect, SwimlaneFrameLayout } from './logic/swimlanes';

export interface StageWorkflowApi {
  readonly stages: readonly string[];
  getNextStage(current: string | undefined): string;
  computeSwimlaneFrame(
    items: ReadonlyMap<string, CanvasItem>,
    columnsByStage?: Readonly<Record<string, 1 | 2>>,
  ): SwimlaneFrameLayout;
  computeNextLaneSlot(lane: SwimlaneColumnRect, items: ReadonlyMap<string, CanvasItem>): Point2D;
  computeSwimlaneArrangePatches(
    items: ReadonlyMap<string, CanvasItem>,
    frame: SwimlaneFrameLayout,
  ): Array<{ id: string; position: Point2D }>;
  advanceItemStage(itemId: string): boolean;
  branchItem(itemId: string): boolean;
}

export type { SwimlaneColumnRect, SwimlaneFrameLayout };
