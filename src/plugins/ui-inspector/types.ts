import type { CanvasItem } from '@shared/domain';

export interface WorkspaceSummaryModel {
  mode: 'empty';
  workspaceName: string;
  rootPath: string | null;
  canvasItemCount: number;
  indexedTotalCount: number;
  isScanning: boolean;
}

export interface SingleItemInspectorModel {
  mode: 'single';
  item: CanvasItem;
  lodLabel: string;
  formattedSize: string | null;
}

export interface MultiItemInspectorModel {
  mode: 'multiple';
  count: number;
  selectedIds: string[];
}

export type InspectorViewModel =
  | WorkspaceSummaryModel
  | SingleItemInspectorModel
  | MultiItemInspectorModel;
