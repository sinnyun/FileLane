import type { CanvasItem, CanvasRelation, Point2D, Size2D } from '@shared/domain';

export type AutoLayoutAlgorithm =
  | 'layered'
  | 'tree'
  | 'force'
  | 'grid'
  | 'radial'
  | 'dagre'
  | 'elk'
  | 'd3-tree'
  | 'entitree';

export type AutoLayoutDirection = 'LR' | 'RL' | 'TB' | 'BT';

export interface AutoLayoutOptions {
  algorithm: AutoLayoutAlgorithm;
  direction?: AutoLayoutDirection;
  nodeGap?: number;
  rankGap?: number;
  columns?: number;
}

export interface AutoLayoutPatch {
  id: string;
  position?: Point2D;
  size?: Size2D;
}

export interface AutoLayoutResult {
  patches: Array<{ id: string } & Partial<CanvasItem>>;
  algorithm: AutoLayoutAlgorithm;
}

export interface AutoLayoutContextSnapshot {
  algorithm: AutoLayoutAlgorithm;
  direction: AutoLayoutDirection;
}

export type AutoLayoutNode = Pick<CanvasItem, 'id' | 'size'>;

export type AutoLayoutRel = Pick<CanvasRelation, 'sourceId' | 'targetId'>;

export interface LayoutInput {
  items: CanvasItem[];
  relations: CanvasRelation[];
}

/** Positions keyed by item id, always in absolute world coordinates (top-left). */
export type LayoutPositions = Map<string, Point2D>;

export interface AutoLayoutController {
  getAlgorithm: () => AutoLayoutAlgorithm;
  setAlgorithm: (algorithm: AutoLayoutAlgorithm) => void;
  getDirection: () => AutoLayoutDirection;
  setDirection: (direction: AutoLayoutDirection) => void;
  isRunning: () => boolean;
  runLayout: (ids?: string[]) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
}

export const AUTO_LAYOUT_ALGORITHMS: readonly AutoLayoutAlgorithm[] = [
  'layered',
  'tree',
  'force',
  'grid',
  'radial',
  'dagre',
  'elk',
  'd3-tree',
  'entitree',
];

export const AUTO_LAYOUT_DIRECTIONS: readonly AutoLayoutDirection[] = ['LR', 'TB', 'RL', 'BT'];

export const AUTO_LAYOUT_LABELS: Record<AutoLayoutAlgorithm, string> = {
  layered: '分层布局 (RealFlow)',
  tree: '整洁树 (RealFlow)',
  force: '力导向 (RealFlow)',
  grid: '网格布局 (RealFlow)',
  radial: '径向环状 (RealFlow)',
  dagre: 'Dagre 卡片',
  elk: 'ELK 嵌套容器',
  'd3-tree': '可变尺寸树 (d3)',
  entitree: '多父节点树',
};
