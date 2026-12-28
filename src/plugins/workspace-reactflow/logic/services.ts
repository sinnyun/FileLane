import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, CanvasRelationKind, Point2D, Size2D } from '@shared/domain';

/**
 * Structural views of services published by sibling feature plugins. They are
 * read through `ctx.get(...)` so the workspace plugin never imports another
 * plugin's module (architecture guard) and keeps working when a plugin is
 * disabled.
 */

export interface CardPortLike {
  id: string;
  label: string;
  dataType: string;
  kind: 'source' | 'target';
}

export interface CardRowLike {
  id: string;
  label: string;
  value: string;
  ports: CardPortLike[];
}

export interface RelationCardModelLike {
  itemId: string;
  title: string;
  kindLabel: string;
  subtitle: string;
  rows: CardRowLike[];
  inputPorts: CardPortLike[];
  outputPorts: CardPortLike[];
  defaultTargetHandleId: string;
  defaultSourceHandleId: string;
}

export interface FileRelationCardServiceLike {
  getModel(itemId: string): RelationCardModelLike | null;
  getAllModels(): Map<string, RelationCardModelLike>;
  isSchemaMode(): boolean;
  setSchemaMode(enabled: boolean): void;
  subscribe(listener: () => void): () => void;
}

export interface ProxiedRelationLike {
  id: string;
  sourceId: string;
  targetId: string;
  kind: CanvasRelationKind;
  label: string | null;
  sourceProxied: boolean;
  targetProxied: boolean;
  original: CanvasRelation;
}

export interface CollapsedInfoLike {
  id: string;
  hiddenCount: number;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface FolderContainerServiceLike {
  isCollapsed(itemId: string): boolean;
  getCollapsedIds(): string[];
  getHiddenIds(): Set<string>;
  getProxiedRelations(): ProxiedRelationLike[];
  getCollapsedInfo(): Map<string, CollapsedInfoLike>;
  toggle(itemId: string): boolean;
  setCollapsed(itemId: string, collapsed: boolean): boolean;
  findCollapsedAt(point: Point2D): string | null;
  getDirectorySizeForCount?(count: number): Size2D;
  clampDirectorySize?(size: Size2D): Size2D;
  readDirectorySizePolicy?(metadata: Record<string, unknown> | undefined): 'preserve' | 'auto' | 'manual';
  computeCollisionAvoidancePatches?(
    items: ReadonlyMap<string, CanvasItem>,
    resizedId: string,
    resizedPos: Point2D,
    resizedSize: Size2D,
    gap?: number,
  ): Array<{ id: string } & Partial<CanvasItem>>;
}

export type InteractionProfileIdLike = 'spatial' | 'mindmap' | 'workflow' | 'relation';

export interface InteractionProfileLike {
  readonly id: InteractionProfileIdLike;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly defaultRelationKind: CanvasRelationKind;
  readonly edgeRoutingOverride: 'smart' | 'smartStep' | 'smoothstep' | 'orthogonal' | null;
  readonly smartRoutingDefault: boolean;
  readonly showEdgesDefault: boolean;
  readonly wireDropMenuEnabled: boolean;
}

export interface PendingWireDropLike {
  sourceNodeId: string;
  sourceHandle: string | null;
  handleType: 'source' | 'target';
  screenPos: Point2D;
  flowPos: Point2D;
  stageRect?: { left: number; top: number; right: number; bottom: number } | null;
}

export interface CanvasProfileServiceLike {
  getProfileId(): InteractionProfileIdLike;
  getActiveProfile(): InteractionProfileLike;
  setProfileId(id: InteractionProfileIdLike): void;
  listProfiles(): readonly InteractionProfileLike[];
  openWireDrop(pending: PendingWireDropLike): void;
  closeWireDrop(): void;
  subscribe(listener: () => void): () => void;
}

export interface LineagePanelStateLike {
  open: boolean;
  height: number;
  pinnedCenterId: string | null;
  compareIds: string[];
}

export interface LineagePanelServiceLike {
  showPairs?(folder:string):void;
  getState(): LineagePanelStateLike;
  subscribe(listener: () => void): () => void;
  setOpen(open: boolean): void;
  toggle(): void;
  addCompare(id: string): void;
  removeCompare(id: string): void;
  pinCenter(id: string | null): void;
}

export interface SwimlaneColumnRectLike {
  stage: string;
  index: number;
  num: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  columns: 1 | 2;
  itemIds: string[];
}

export interface SwimlaneFrameLayoutLike {
  x: number;
  y: number;
  width: number;
  height: number;
  headerHeight: number;
  gap: number;
  lanes: SwimlaneColumnRectLike[];
}

export interface StageWorkflowServiceLike {
  readonly stages: readonly string[];
  getNextStage(current: string | undefined): string;
  computeSwimlaneFrame(
    items: ReadonlyMap<string, CanvasItem>,
    columnsByStage?: Readonly<Record<string, 1 | 2>>,
  ): SwimlaneFrameLayoutLike;
  computeNextLaneSlot(lane: SwimlaneColumnRectLike, items: ReadonlyMap<string, CanvasItem>): Point2D;
  computeSwimlaneArrangePatches(
    items: ReadonlyMap<string, CanvasItem>,
    frame: SwimlaneFrameLayoutLike,
  ): Array<{ id: string; position: Point2D }>;
  advanceItemStage(itemId: string): boolean;
  branchItem(itemId: string): boolean;
}

function asService<T>(value: unknown): T | undefined {
  return typeof value === 'object' && value !== null ? (value as T) : undefined;
}

export function getFolderContainerService(ctx: Context): FolderContainerServiceLike | undefined {
  try {
    return asService<FolderContainerServiceLike>(ctx.get('folderContainer'));
  } catch {
    return undefined;
  }
}

export function getFileRelationCardService(ctx: Context): FileRelationCardServiceLike | undefined {
  try {
    return asService<FileRelationCardServiceLike>(ctx.get('fileRelationCard'));
  } catch {
    return undefined;
  }
}

export function getCanvasProfileService(ctx: Context): CanvasProfileServiceLike | undefined {
  try {
    return asService<CanvasProfileServiceLike>(ctx.get('canvasProfile'));
  } catch {
    return undefined;
  }
}

export function getLineagePanelService(ctx: Context): LineagePanelServiceLike | undefined {
  try {
    return asService<LineagePanelServiceLike>(ctx.get('lineagePanel'));
  } catch {
    return undefined;
  }
}

export function getStageWorkflowService(ctx: Context): StageWorkflowServiceLike | undefined {
  try {
    return asService<StageWorkflowServiceLike>(ctx.get('stageWorkflow'));
  } catch {
    return undefined;
  }
}

export interface FileStatusLike {
  relPath: string;
  stage: string;
  delivered: boolean;
  needsReview: boolean;
  materials: string[];
}

export interface FolderFoldViewLike {
  folderRelPath: string;
  stage: string;
  policy: 'full' | 'passive' | 'ignore';
  stageLabel: string;
  policyLabel: string;
  totalCount: number;
  visibleCount: number;
  hiddenCount: number;
  hiddenRelPaths: Set<string>;
  groups?: Map<string,{members:string[]; label:string}>;
  foldHiddenByPrimary: Map<string, string[]>;
  atlasByCover: Map<string, { coverRelPath: string; count: number; prefix: string; memberRelPaths: string[] }>;
  activeMaterialLens: string | null;
  lensMatchedRelPaths: Set<string>;
  crossDirPairCount: number;
  inspectedRelPath: string | null;
  fileStatusByRelPath: Map<string, FileStatusLike>;
}

export interface ProjectIntelligenceServiceLike {
  getActiveMaterialLens?():string|null;
  setActiveMaterialLens?(name:string|null):void;
  getVersionPeekTarget?():unknown;
  appendMaterial?(path:string,name:string): Promise<void>;
  getSnapshot(): { rootPath: string } | null;
  getCanvasDisplayMode(): 'spatial' | 'tracks';
  toggleCanvasDisplayMode(): void;
  getRevision(): number;
  subscribe(listener: () => void): () => void;
  getFolderView(folderAbsPath: string | null): FolderFoldViewLike | null;
  getFileStatus(path: string): FileStatusLike | null;
  isFoldGroupExpanded(key: string): boolean;
  toggleFoldGroup(key: string): void;
  inspectFile(absOrRelPath: string | null): void;
  openRuleModal(folderAbsPath: string, title: string): void;
  openVersionPeek(target: {
    sourceId?: string;
    primaryRelPath: string;
    memberRelPaths: string[];
    title: string;
    anchorX: number;
    anchorY: number;
  }): void;
}

export function getProjectIntelligenceService(
  ctx: Context,
): ProjectIntelligenceServiceLike | undefined {
  try {
    return asService<ProjectIntelligenceServiceLike>(ctx.get('projectIntelligence'));
  } catch {
    return undefined;
  }
}

export type { CanvasItem };
