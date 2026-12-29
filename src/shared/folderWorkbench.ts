import type { PointerEvent as ReactPointerEvent } from 'react';
import type { CanvasItem, Point2D } from './domain';

/** Narrow optional workspace contract. The layout implementation remains in its plugin. */
export interface FolderWorkbenchAppearance {
  readonly rootId:string;
  readonly family:string;
  readonly depth:number;
  readonly depthLabel:string;
  readonly accent:string;
  readonly header:string;
  readonly border:string;
}

export interface FolderWorkbenchPane {
  path: string;
  parentId: string | null;
  childKeys: readonly string[];
  scrollTop?: number;
  appearance?:FolderWorkbenchAppearance;
  /** Missing/unverified references retain their last confirmed layout path. */
  pathStatus?: 'missing' | 'unverified';
}

export interface FolderWorkbenchService {
  getPane(id: string): FolderWorkbenchPane | undefined;
  subscribeAppearance(listener:()=>void):()=>void;
  getAppearanceRevision():number;
  managedIds(): ReadonlySet<string>;
  hiddenIds(): ReadonlySet<string>;
  add(item: CanvasItem): boolean;
  remove(id: string): void;
  openChild(parentId: string, child: CanvasItem): boolean;
  isDropRegion(point:Point2D):boolean;
  previewDrag(item: CanvasItem, point: Point2D): boolean;
  dropDrag(item: CanvasItem, point: Point2D): boolean;
  cancelDrag(): void;
  startHeaderDrag(item: CanvasItem, event: ReactPointerEvent<HTMLElement>, toWorld: (point: Point2D) => Point2D): void;
  recordScroll(id: string, scrollTop: number): void;
  /** Read-only check of the original path; never guesses a new directory. */
  retryPath(id:string):Promise<boolean>;
}
