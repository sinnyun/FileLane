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

export interface WorkspaceDocument {
  version: number;
  name: string;
  rootPath: string | null;
  viewport: Viewport;
  items: CanvasItem[];
  relations: CanvasRelation[];
  savedAt: string;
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

export interface DriveEntry {
  name: string;
  path: string;
  label: string;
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
}
