import type {
  DeliveryKind,
  DeliveryRecord,
  EvolutionKind,
  FolderInferencePolicy,
  FolderRule,
  IntelligenceSnapshot,
  ProjectIntelligenceConfig,
  SequenceAtlasGroup,
  WorkStage,
} from '@shared/domain';

export const WORK_STAGE_LABELS: Record<WorkStage, string> = {
  reference: '参考素材',
  client: '客户资料',
  '3d': '3D',
  render: '渲染图',
  design: '设计',
  proposal: '审阅导图',
  production: '制作',
  order: '下单',
  archive: '归档',
  other: '其他',
};

export const POLICY_LABELS: Record<FolderInferencePolicy, string> = {
  full: '完整推断',
  passive: '被动关联',
  ignore: '不推断',
};

export interface FileStatusInfo {
  relPath: string;
  stage: WorkStage;
  delivered: boolean;
  needsReview: boolean;
  materials: string[];
}

export interface FolderFoldView {
  folderRelPath: string;
  stage: WorkStage;
  policy: FolderInferencePolicy;
  stageLabel: string;
  policyLabel: string;
  totalCount: number;
  visibleCount: number;
  hiddenCount: number;
  /** Child relPaths hidden by folding (respects user-expanded keys). */
  hiddenRelPaths: Set<string>;
  /** Primary file relPath -> hidden member relPaths (always populated for `×N` badges). */
  groups?: Map<string,{members:string[]; label:string}>;
  foldHiddenByPrimary: Map<string, string[]>;
  /** Cover file relPath -> sequence atlas group (always populated for `图集 N张` badges). */
  atlasByCover: Map<string, SequenceAtlasGroup>;
  /** Per-file status lookup by relPath. */
  fileStatusByRelPath: Map<string, FileStatusInfo>;
  /** Active material lens name, or null when no lens filter is active. */
  activeMaterialLens: string | null;
  /** File relPaths inside this folder that belong to the active material lens (incl. sub-materials). */
  lensMatchedRelPaths: Set<string>;
  inspectedRelPath: string | null;
  /** Total cross-directory evolution edge count involving this folder. */
  crossDirPairCount: number;
}

export type CanvasDisplayMode = 'spatial' | 'tracks';

export interface TrackStageFile {
  id: string;
  relPath: string;
  folderRelPath: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
  stage: WorkStage;
  delivered: boolean;
  needsReview: boolean;
  isPackage: boolean;
  /** How many hidden files (backups/old versions/exports) are folded under this file. */
  groupLabel?: string;
  foldedCount: number;
  /** Relative paths of hidden files folded under this primary file. */
  foldedRelPaths: string[];
  /** Materials this file belongs to (for highlight filtering). */
  materials: string[];
}

export interface StageColumnData {
  stage: WorkStage;
  num: string;
  label: string;
  accent: string;
  files: TrackStageFile[];
}

export interface VersionPeekTarget {
  sourceId?: string;
  primaryRelPath: string;
  memberRelPaths: string[];
  title: string;
  anchorX: number;
  anchorY: number;
}

export interface MaterialTrackRowData {
  key: string;
  label: string;
  isBranch: boolean;
  filesByStage: Record<WorkStage, TrackStageFile[]>;
}

export interface RuleModalTarget {
  folderAbsPath: string;
  folderRelPath: string;
  title: string;
}

export interface DeliveryModalTarget {
  relPaths: string[];
  title: string;
}

export interface RecordDeliveryInput {
  kind: DeliveryKind;
  recipient: string;
  note?: string;
  relPaths: string[];
}

export interface ProjectIntelligenceApi {
  renderMaterialDetails?():import('react').ReactNode;
  getSnapshot(): IntelligenceSnapshot | null;
  isEnabled(): boolean;
  setEnabled(enabled: boolean): Promise<void>;
  toggleEnabled(): Promise<void>;
  isAnalyzing(): boolean;
  removeMaterialMembership(relPath:string,name:string):Promise<void>;
  appendMaterial(relPath:string,name:string):Promise<void>;
  getConfig(): ProjectIntelligenceConfig;
  getDefaultRules(): FolderRule[];
  getFoldMode(): boolean;
  setFoldMode(enabled: boolean): void;
  toggleFoldMode(): void;
  getCanvasDisplayMode(): CanvasDisplayMode;
  setCanvasDisplayMode(mode: CanvasDisplayMode): void;
  toggleCanvasDisplayMode(): void;
  getRevision(): number;
  subscribe(listener: () => void): () => void;
  getFolderView(folderAbsPath: string | null): FolderFoldView | null;
  getFileStatus(path: string): FileStatusInfo | null;
  isFoldGroupExpanded(key: string): boolean;
  getExpandedFoldKeys(): ReadonlySet<string>;
  getSeparateMembers(): ReadonlySet<string>;
  toggleSeparateMember(relPath: string): void;
  toggleFoldGroup(key: string): void;
  getActiveMaterialLens(): string | null;
  setActiveMaterialLens(name: string | null): void;
  toggleMaterialLens(name: string): void;
  openFileInSystemApp(relPath: string): Promise<void>;
  getInspectedFileRelPath(): string | null;
  inspectFile(absOrRelPath: string | null): void;
  confirmEdge(sourceRelPath: string, targetRelPath: string, kind?: EvolutionKind): Promise<void>;
  rejectEdge(sourceRelPath: string, targetRelPath: string, kind?: EvolutionKind): Promise<void>;
  mergeMaterialAlias(sourceName: string, targetName: string): Promise<void>;
  dismissMaterialAlias(sourceName: string): Promise<void>;
  getRuleModalTarget(): RuleModalTarget | null;
  openRuleModal(folderAbsPath: string, title: string): void;
  closeRuleModal(): void;
  getDeliveryModalTarget(): DeliveryModalTarget | null;
  openDeliveryModal(relPaths: string[], title: string): void;
  closeDeliveryModal(): void;
  getVersionPeekTarget(): VersionPeekTarget | null;
  openVersionPeek(target: VersionPeekTarget): void;
  closeVersionPeek(): void;
  getRecentRecipients(): string[];
  recordDelivery(input: RecordDeliveryInput): Promise<DeliveryRecord | null>;
  setSnapshot(snapshot: IntelligenceSnapshot | null): void;
  setDefaultRules(rules: FolderRule[]): void;
  analyzeNow(rootPath?: string): Promise<IntelligenceSnapshot | null>;
  applyFolderRuleForProject(rule: FolderRule): Promise<void>;
  applyFolderRuleAsGlobalDefault(rule: FolderRule): Promise<void>;
  clearFolderRuleOverride(pattern: string): Promise<void>;
}
