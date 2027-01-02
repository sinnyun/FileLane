export type LODLevel = 'lod0' | 'lod1' | 'lod2' | 'original';

export type CanvasItemKind = 'image' | 'file' | 'folder' | 'archive' | 'group' | 'note';

export interface ArchiveSourceRef {
  archivePath: string;
  entryPath: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Size2D {
  width: number;
  height: number;
}

export interface ViewportBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
  width: number;
  height: number;
  bounds: ViewportBounds;
}

export interface CanvasItem {
  id: string;
  kind: CanvasItemKind;
  title: string;
  sourcePath: string | null;
  archiveSource: ArchiveSourceRef | null;
  mimeType: string | null;
  position: Point2D;
  size: Size2D;
  rotation: number;
  zIndex: number;
  parentGroupId: string | null;
  displayUrl: string | null;
  loadedLod: LODLevel;
  metadata: Record<string, string | number | boolean | null>;
}

export type CanvasRelationKind = 'link' | 'reference' | 'contains' | 'derived';

export interface CanvasRelation {
  id: string;
  sourceId: string;
  targetId: string;
  kind: CanvasRelationKind;
  label: string | null;
  /** Optional source port id (field-level / labeled handle on the source card). */
  sourceHandle?: string | null;
  /** Optional target port id (field-level / labeled handle on the target card). */
  targetHandle?: string | null;
}

export interface ObjectGraph {
  identities?: Record<string,string>;
  missing?: string[];
  paths: Record<string, string>;
  links: { id?:string; from: string; to: string; type: string; source?:'manual'; label?:string|null }[];
}
export interface WorkspaceDocument {
  baseSavedAt?: string;
  objectGraph?: ObjectGraph;
  /** Versioned, namespaced extension state. Unknown keys must survive every save. */
  extensions?: Record<string, unknown>;
  version: number;
  name: string;
  rootPath: string | null;
  viewport: Viewport;
  items: CanvasItem[];
  relations: CanvasRelation[];
  savedAt: string;
  intelligence?: ProjectIntelligenceConfig;
}

export interface IndexedEntrySummary {
  id: string;
  name: string;
  path: string;
  kind: CanvasItemKind;
  size: number;
  mtimeMs: number;
  mimeType: string | null;
}

export type QuickAccessKind = 'desktop' | 'pictures' | 'downloads';

export interface QuickAccessEntry {
  id: QuickAccessKind;
  label: string;
  path: string;
}

export type DriveCategory = 'local' | 'network' | 'virtual';

export interface DriveEntry {
  name: string;
  path: string;
  label: string;
  kind?: DriveCategory;
  fs?: string | null;
  removable?: boolean;
}

export type FsChangeKind = 'created' | 'modified' | 'removed' | 'renamed';

export interface FsChangeEvent {
  kind: FsChangeKind;
  path: string;
  entry: IndexedEntrySummary | null;
}

export interface ThumbTaskDescriptor {
  id: string;
  sourcePath: string | null;
  archiveSource: ArchiveSourceRef | null;
  mtimeMs: number;
  targetLod: LODLevel;
}

export interface ThumbReadyItem {
  id: string;
  lodLevel: LODLevel;
  cachePath: string;
  assetUrl: string | null;
  /** Actual decoded source revision, independent of the display timestamp. */
  cacheVersion?: string;
  mtimeMs?: number;
}

export interface ArchiveEntry {
  entryPath: string;
  name: string;
  isDir: boolean;
  size: number;
  mimeType: string | null;
  isImage: boolean;
}

export interface PluginToggleState {
  enabled: boolean;
}

export interface PluginsConfigFile {
  version: number;
  frontend: Record<string, PluginToggleState>;
  backend: Record<string, PluginToggleState>;
}

export interface HostInfo {
  version: string;
  appName: string;
  platform: string;
  cacheDir: string;
  configDir: string;
  enabledBackendPlugins: string[];
  /** Absent on legacy hosts; never infer that a stopped plugin is not compiled. */
  registeredBackendPlugins?: string[];
}

// ── Project Intelligence (3+1 model: File / EvolutionEdge / Material / DeliveryRecord) ──

export type WorkStage =
  | 'reference'
  | 'client'
  | '3d'
  | 'render'
  | 'design'
  | 'proposal'
  | 'production'
  | 'order'
  | 'archive'
  | 'other';

export type FolderInferencePolicy = 'full' | 'passive' | 'ignore';

export interface FolderRule {
  pattern: string;
  stage: WorkStage;
  inference: FolderInferencePolicy;
  collapseSequence?: boolean;
}

export type EvolutionKind = 'version' | 'derive' | 'split' | 'export';
export type EdgeConfidence = 'confirmed' | 'inferred' | 'candidate';

export interface EdgeOverride {
  sourceRelPath: string;
  targetRelPath: string;
  kind?: EvolutionKind;
}

export interface IntelligenceOverrides {
  confirmedEdges: EdgeOverride[];
  rejectedEdges: EdgeOverride[];
  materialAliases: Record<string, string>;
  fileMaterials: Record<string, string[]>;
  ignoredMaterials: string[];
  dismissedBranches: string[];
}

export type DeliveryKind = 'factory_order' | 'client_review' | 'client_confirm';

export interface DeliveryFileSnapshot {
  relPath: string;
  mtimeMs: number;
  size: number;
}

export interface DeliveryRecord {
  id: string;
  kind: DeliveryKind;
  sentAt: string;
  recipient: string;
  note?: string;
  files: DeliveryFileSnapshot[];
}

export type FoldCategory = 'version' | 'backup' | 'related' | 'atlas';

export interface ProjectIntelligenceConfig {
  version: number;
  enabled?: boolean;
  foldMode?: boolean;
  foldCategories?: FoldCategory[];
  expandedFoldKeys?: string[];
  separateMembers?: string[];
  folderRules: FolderRule[];
  overrides: IntelligenceOverrides;
  deliveries: DeliveryRecord[];
  plannedMaterials?: string[];
}

export function createEmptyIntelligenceConfig(): ProjectIntelligenceConfig {
  return {
    version: 1,
    folderRules: [],
    overrides: {
      confirmedEdges: [],
      rejectedEdges: [],
      materialAliases: {},
      fileMaterials: {},
      ignoredMaterials: [],
      dismissedBranches: [],
    },
    deliveries: [],
  };
}

export interface AnalyzedFile {
  id: string;
  relPath: string;
  folderRelPath: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
  firstSeenMs: number;
  stage: WorkStage;
  policy: FolderInferencePolicy;
  core: string;
  code: string | null;
  version: number;
  procs: string[];
  spec: string | null;
  isBackup: boolean;
  isNoise: boolean;
  isPackage: boolean;
  materials: string[];
  materialEvidence: string | null;
  delivered: boolean;
  needsReview: boolean;
}

export interface EvolutionEdge {
  sourceRelPath: string;
  targetRelPath: string;
  kind: EvolutionKind;
  confidence: EdgeConfidence;
  evidence: string;
}

export interface MaterialBranchSummary {
  name: string;
  fileRelPaths: string[];
  latestRelPath: string | null;
  highestStage: WorkStage;
  delivered: boolean;
  needsReview: boolean;
}

export interface MaterialSummary {
  name: string;
  code: string | null;
  isAuxiliary: boolean;
  subMaterials: string[];
  fileCount: number;
  hasDesign: boolean;
  hasProduction: boolean;
  hasOrder: boolean;
  delivered: boolean;
  needsReview: boolean;
  latestDesignRelPath: string | null;
  latestProductionRelPath: string | null;
  latestOrderRelPath: string | null;
  fileRelPaths: string[];
  branches: MaterialBranchSummary[];
}

export interface FoldedFileGroup {
  primaryRelPath: string;
  hiddenRelPaths: string[];
}

export interface SequenceAtlasGroup {
  folderRelPath: string;
  prefix: string;
  count: number;
  coverRelPath: string;
  memberRelPaths: string[];
}

export interface FolderFoldSummary {
  folderRelPath: string;
  stage: WorkStage;
  policy: FolderInferencePolicy;
  totalCount: number;
  visibleCount: number;
  foldedGroups: FoldedFileGroup[];
  atlasGroups: SequenceAtlasGroup[];
}

export interface DirectoryPairSummary {
  sourceFolder: string;
  targetFolder: string;
  count: number;
  pairs: EvolutionEdge[];
}

export type StaleAlertKind = 'upstream_updated' | 'modified_after_delivery';

export interface StaleAlert {
  kind: StaleAlertKind;
  fileRelPath: string;
  sourceRelPath: string;
  reason: string;
  sourceMtimeMs: number;
  targetMtimeMs: number;
}

export interface MaterialAliasSuggestion {
  sourceName: string;
  targetName: string;
  reason: string;
  score: number;
}

export interface IntelligenceSnapshot {
  rootPath: string;
  analyzedAtMs: number;
  totalFiles: number;
  visibleFilesAfterFold: number;
  files: AnalyzedFile[];
  edges: EvolutionEdge[];
  materials: MaterialSummary[];
  folderFolds: FolderFoldSummary[];
  directoryPairs: DirectoryPairSummary[];
  staleAlerts: StaleAlert[];
  aliasSuggestions?: MaterialAliasSuggestion[];
}

// ── Cross-project Public Archive (assets / scripted CDR templates / palettes) ──

export type PublicArchiveKind = 'asset' | 'template' | 'palette';

export type TemplateSlotKind =
  | 'text'
  | 'image'
  | 'color'
  | 'stroke'
  | 'toggle'
  | 'size'
  | 'frame';

export interface TemplateSlotDescriptor {
  key: string;
  kind: TemplateSlotKind;
  label: string;
  pageIndex: number;
  layerName: string;
  defaultValue: string;
}

// ── Unified Asset Library (indexed + managed copy, backward-compatible with Public Archive v1/v2) ──

export type AssetStorageMode = 'managed' | 'indexed';
export type AssetSourceKind = 'managed' | 'watch_folder' | 'pinned' | 'eagle_library';
export type AssetOnlineStatus = 'online' | 'offline' | 'missing';
export type AssetThumbState = 'none' | 'pending' | 'ready' | 'failed';

export interface AssetDiskIdentity {
  volumeSerial?: string;
  fileId?: string;
  fastHash?: string;
  status?: AssetOnlineStatus;
}

export interface AssetDominantColor {
  hex: string;
  lab: [number, number, number];
  bucket: number;
  weight: number;
}

export interface AssetSourceRoot {
  id: string;
  mode: AssetStorageMode;
  kind: AssetSourceKind;
  name: string;
  rootPath: string | null;
  volumeSerial?: string;
  watchEnabled?: boolean;
}

export interface VirtualFolder {
  id: string;
  parentId: string | null;
  name: string;
  order: number;
  color?: string | null;
  icon?: string | null;
  autoTags?: string[];
}

export interface TagGroup {
  id: string;
  name: string;
  color?: string | null;
  order: number;
  tags: string[];
}

export interface AssetAnnotation {
  id: string;
  text: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  timeMs?: number;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssetUsageProject {
  name: string;
  rootPath: string;
  usedAt: string;
}

export interface SmartFolder {
  id: string;
  name: string;
  filter: Record<string, unknown>;
  count?: number;
}

export interface PublicArchiveFileMeta {
  ext: string;
  /** An indexed empty directory, not a material file. Absent on legacy files. */
  isDirectory?: boolean;
  sizeBytes?: number;
  mtimeMs?: number;
  widthMm?: number;
  heightMm?: number;
  pageCount?: number;
  widthPx?: number;
  heightPx?: number;
  aspectRatio?: number;
  durationMs?: number;
  thumbState?: AssetThumbState;
  thumbKey?: string;
  thumbProviderVer?: string;
}

export interface PublicArchiveEntry {
  id: string;
  collection?: string;
  collectionPath?: string;
  kind: PublicArchiveKind;
  title: string;
  category: string;
  tags: string[];
  sourcePath: string | null;
  note?: string;
  fileMeta?: PublicArchiveFileMeta;
  templateSlots?: TemplateSlotDescriptor[];
  templateScannedAt?: string;
  paletteColors?: string[];
  originProject?: string | null;
  storageMode?: AssetStorageMode;
  sourceId?: string;
  folderIds?: string[];
  rating?: number;
  sourceUrl?: string;
  dominantColors?: AssetDominantColor[];
  diskIdentity?: AssetDiskIdentity;
  trashedAt?: string | null;
  phash?: string | null;
  annotations?: AssetAnnotation[];
  usageProjects?: AssetUsageProject[];
  extensions?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface PublicArchiveStoreFile {
  version: number;
  storageDir?: string | null;
  vaultId?: string;
  vaultName?: string;
  groups?: string[];
  tags?: string[];
  sources?: AssetSourceRoot[];
  virtualFolders?: VirtualFolder[];
  smartFolders?: SmartFolder[];
  extensions?: Record<string, unknown>;
  entries: PublicArchiveEntry[];
  updatedAt: string;
}

export type AssetEntry = PublicArchiveEntry;
export type AssetVaultStore = PublicArchiveStoreFile;
