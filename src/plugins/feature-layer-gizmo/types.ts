import type { Point2D, Size2D } from '@shared/domain';

export interface SelectionBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GizmoHandle = 'nw' | 'ne' | 'sw' | 'se';

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

export interface ItemResizeUpdate {
  id: string;
  size: Size2D;
  position?: Point2D;
}

export interface ItemMoveUpdate {
  id: string;
  position: Point2D;
}
