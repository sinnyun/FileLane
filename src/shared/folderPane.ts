import type { ReactNode } from 'react';
import type { CanvasItem, IndexedEntrySummary, Point2D, Size2D } from './domain';

export interface FolderPaneActions {
  resizeItem(id: string, position: Point2D, size: Size2D): void;
  updateItemMetadata(id: string, patch: CanvasItem['metadata']): void;
}

export interface FolderPaneProps {
  item: CanvasItem;
  documentEpoch?:number;
  allowBlankNodeDrag?:boolean;
  actions: FolderPaneActions;
  previews: readonly CanvasItem[];
  renderKindIcon: (kind: CanvasItem['kind'], size: number) => ReactNode;
  resolvePreview: (entry: IndexedEntrySummary) => CanvasItem | undefined;
  renderCollection: (
    items: readonly CanvasItem[],
    renderAction: (item: CanvasItem) => ReactNode,
    scroll?: { initialScrollTop:number; onScrollTopChange:(top:number)=>void },
  ) => ReactNode;
}

/** A pane may reserve files even when collapsed. No extension means no filtering. */
export interface FolderPane {
  open: boolean;
  hasImages: boolean;
  minWidth: number;
  minHeight?:number;
  placement?:'top'|'bottom';
  getPaneItems?: (previews:readonly CanvasItem[],resolve:(entry:IndexedEntrySummary)=>CanvasItem|undefined)=>readonly CanvasItem[];
  emptyMessage: string;
  filterMain: (items: CanvasItem[]) => CanvasItem[];
  render: (props: FolderPaneProps) => ReactNode;
}

export interface FolderPaneExtension {
  prepare: (metadata: CanvasItem['metadata']) => FolderPane;
  dropTarget: (
    source: HTMLElement, target: Element | null, folderId: string, child: CanvasItem,
  ) => { element: HTMLElement; allowed: boolean; hint: string; action?:'remove' } | null;
  drop: (folder: CanvasItem, child: CanvasItem, actions: FolderPaneActions, action?:'remove') => void;
}
