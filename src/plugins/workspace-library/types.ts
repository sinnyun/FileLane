export interface Entry {
  relPath: string;
  size: number;
  mtimeMs: number;
  sha256?: string;
  blob?: File;
  offline?: boolean;
  thumbKey?: string;
  thumbSupported?: boolean;
  cachedThumb?: string;
}

export interface Layer {
  summary: string;
  projectType: string;
  tags: string[];
}

export interface Search {
  name: string;
  query: string;
  tag: string;
  category: string;
}

export interface Project extends Layer {
  conflicts?: string[];
  name: string;
  path: string;
  files: Entry[];
  cover: string;
  manualCover?: boolean;
  ai?: Layer;
  trace?: string;
  checked: string;
  scanned: number;
  archive?: string;
  archiveInfo?: ArchiveInfo;
  restored?: boolean;
  artifacts?: Entry[];
  delta?: Delta;
  originalCover?: string;
  coverFile?: string;
  fileTags: Record<string, string[]>;
  searches: Search[];
  hasFolioMeta?: boolean;
  folioMigrated?: boolean;
  catalogOutOfSync?: boolean;
  catalogIntegrity?: CatalogIntegrity;
  driftReason?: string;
  removedPaths?: string[];
  markedRemove?: string[];
}

export interface Library {
  path: string;
  name: string;
  projects: Project[];
  web?: boolean;
}

export interface CatalogIntegrity {
  status: 'incomplete';
  expectedFileCount: number | null;
  actualFileCount: number;
  expectedBytes: number | null;
  actualBytes: number;
  reason: string;
}

export interface ArchiveInfo {
  mode: string;
  archiveFileName: string;
  archiveBytes?: number;
  volumeCount?: number;
  versions?: number;
  sourceDisposal?: string;
  extractedFiles?: { relPath: string; fingerprint: string }[];
  archiveLayout?: string;
  verifiedAt?: number;
  chunkSizeGb?: number;
  compressionMethod?: string;
  volumesDigest?: string;
  protectedLock?: boolean;
  lockStatus?: ArchiveLockStatus;
}

export interface ArchiveLockStatus {
  supported: boolean;
  locked: boolean;
  lockedCount: number;
  totalCount: number;
  partial: boolean;
  unknown?: boolean;
  reason?: string | null;
}

export interface Delta {
  added: Entry[];
  modified: Entry[];
  clean: Entry[];
  removed?: Entry[];
  missing: boolean;
}

export interface StepProgress {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'done' | 'warning' | 'failed' | 'skipped';
  detail: string;
  percent?: number | null;
}

export interface WorkflowCounts {
  total: number;
  processed: number;
  protected: number;
  reclaimed: number;
  skipped: number;
  conflicts: number;
}

export interface WorkflowIssue {
  kind: 'conflict' | 'skipped' | 'protected' | 'locked' | 'error' | 'warning' | string;
  path: string;
  message: string;
}

export interface NextActionHint {
  message: string;
  action: string;
  label: string;
}

export interface WorkflowProgressSnapshot {
  taskId: string;
  workflow: string;
  title: string;
  projectName: string;
  projectPath: string;
  status: 'idle' | 'running' | 'succeeded' | 'warning' | 'failed' | 'cancelled' | string;
  message: string;
  currentStep: number;
  steps: StepProgress[];
  counts: WorkflowCounts;
  issues: WorkflowIssue[];
  nextAction?: NextActionHint | null;
  updatedAt: number;
}

export interface WorkflowTaskRecord extends WorkflowProgressSnapshot {
  startedAt: number;
  finishedAt?: number;
}

export interface PlanFileItem {
  relPath: string;
  size: number;
  mtimeMs: number;
  state: string;
  reason?: string;
  suspectedRenameTo?: string;
}

export interface ActiveMountInfo {
  path: string;
  drive?: string | null;
  allVersions: boolean;
  pid: number;
  startedAt: number;
}

export interface WorkflowPlan {
  action: string;
  active: boolean;
  archiveFileName: string;
  versions: number;
  mounted: boolean;
  mountInfo?: ActiveMountInfo | null;
  lockStatus?: ArchiveLockStatus | null;
  catalogOutOfSync: boolean;
  driftReason?: string | null;
  hasFolioMeta: boolean;
  folioMigrated: boolean;
  added: PlanFileItem[];
  modified: PlanFileItem[];
  synced: PlanFileItem[];
  vaultOnlyCount: number;
  removedCandidates: PlanFileItem[];
  caseCollisions: string[];
  deletable: PlanFileItem[];
  deletableBytes: number;
  protected: PlanFileItem[];
  protectedBytes: number;
}

interface Manifest extends Layer {
  conflicts?: string[];
  restoredArchive?: ArchiveInfo;
  annotations?: Partial<
    Pick<
      Project,
      'tags' | 'projectType' | 'summary' | 'cover' | 'manualCover' | 'fileTags' | 'ai' | 'searches'
    >
  >;
  aiLastTrace?: unknown;
  coverThumbFile?: string;
  coverRelPath?: string;
  layers?: { manual: Layer; ai?: Layer };
  archive?: ArchiveInfo;
  groups?: { files: Entry[] }[];
  hasFolioMeta?: boolean;
  folioMigrated?: boolean;
  catalogOutOfSync?: boolean;
  catalogIntegrity?: CatalogIntegrity;
  driftReason?: string;
  removedPaths?: string[];
}

export interface Scan {
  files: Entry[];
  meta?: Manifest;
}
