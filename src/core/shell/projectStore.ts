import type { CanvasItem, Viewport, WorkspaceDocument } from '@shared/domain';

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  workspaceFilePath: string;
  createdAt: string;
  lastOpenedAt: string;
  pinned?: boolean;
}

export interface BreadcrumbSegment {
  label: string;
  path: string;
}

export const PROJECTS_STORAGE_KEY = 'filelane:projects:v1';
export const PROJECT_DOC_STORAGE_PREFIX = 'filelane:project-doc:v1:';
export const PROJECT_META_DIR = '.filelane';
export const PROJECT_FILE_NAME = 'project.json';

export function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function getPathBaseName(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '');
  if (!cleaned) {
    return rawPath;
  }
  const idx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
  if (idx < 0) {
    return cleaned;
  }
  const name = cleaned.slice(idx + 1);
  return name || cleaned;
}

export function detectSeparator(rawPath: string): '\\' | '/' {
  return rawPath.includes('\\') && !rawPath.startsWith('/') ? '\\' : '/';
}

/**
 * Compute `<rootPath>/.filelane/project.json` preserving platform separator.
 */
export function joinProjectWorkspaceFile(rootPath: string): string {
  const sep = detectSeparator(rootPath);
  const trimmed = rootPath.replace(/[\\/]+$/, '');
  if (!trimmed) {
    return `${sep}${PROJECT_META_DIR}${sep}${PROJECT_FILE_NAME}`;
  }
  return `${trimmed}${sep}${PROJECT_META_DIR}${sep}${PROJECT_FILE_NAME}`;
}

/**
 * Return parent directory path, or `null` when already at a filesystem/drive root.
 */
export function getParentPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return null;
  }
  // Windows drive root: C:\ or C:
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) {
    return null;
  }
  // Network (including verbatim UNC) share/server roots are not parent directories.
  const slashPath=trimmed.replace(/\\/g,'/').replace(/\/+$/,'');
  if(/^\/\/(?:\?\/UNC\/)?[^/]+(?:\/[^/]+)?$/i.test(slashPath)) return null;
  // POSIX root: /
  if (trimmed === '/') {
    return null;
  }
  const sep = detectSeparator(trimmed);
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '');
  const idx = Math.max(withoutTrailing.lastIndexOf('\\'), withoutTrailing.lastIndexOf('/'));
  if (idx < 0) {
    return null;
  }
  if (idx === 0) {
    return '/';
  }
  const parent = withoutTrailing.slice(0, idx);
  if (/^[a-zA-Z]:$/.test(parent) || /^\/\/\?\/[a-zA-Z]:$/.test(parent.replace(/\\/g,'/'))) {
    return `${parent}${sep}`;
  }
  return parent;
}

/**
 * Split a filesystem path into clickable breadcrumb segments.
 */
export function splitPathBreadcrumbs(rawPath: string): BreadcrumbSegment[] {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return [];
  }
  const segments: BreadcrumbSegment[] = [];
  const winDriveMatch = /^([a-zA-Z]:)(?:[\\/](.*))?$/.exec(trimmed);
  if (winDriveMatch) {
    const drive = winDriveMatch[1]!;
    const rest = (winDriveMatch[2] ?? '').replace(/[\\/]+$/, '');
    segments.push({ label: drive, path: `${drive}\\` });
    if (rest) {
      let acc = drive;
      for (const part of rest.split(/[\\/]+/).filter(Boolean)) {
        acc = `${acc}\\${part}`;
        segments.push({ label: part, path: acc });
      }
    }
    return segments;
  }

  if (trimmed.startsWith('/')) {
    segments.push({ label: '/', path: '/' });
    const parts = trimmed.slice(1).split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = `${acc}/${part}`;
      segments.push({ label: part, path: acc });
    }
    return segments;
  }

  let acc = '';
  for (const part of trimmed.split(/[\\/]+/).filter(Boolean)) {
    acc = acc ? `${acc}/${part}` : part;
    segments.push({ label: part, path: acc });
  }
  return segments;
}

/**
 * Build an initial WorkspaceDocument when promoting a folder to a full Project.
 */
export function createProjectRootDocument(
  project: ProjectRecord,
  viewport: Viewport,
): WorkspaceDocument {
  const rootItem: CanvasItem = {
    id: `proj-root-${project.id}`,
    kind: 'folder',
    title: project.name,
    sourcePath: project.rootPath,
    archiveSource: null,
    mimeType: null,
    position: { x: 100, y: 80 },
    size: { width: 520, height: 380 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      manual: true,
      lazyDirectory: true,
      isProjectRoot: true,
      sizePolicy: 'auto',
      collapsed: false,
    },
  };
  return {
    version: 1,
    name: project.name,
    rootPath: project.rootPath,
    viewport,
    items: [rootItem],
    relations: [],
    savedAt: new Date().toISOString(),
  };
}

export function sortProjects(projects: readonly ProjectRecord[]): ProjectRecord[] {
  return [...projects].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) {
      return pinDiff;
    }
    return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
  });
}

function hashPathKey(normalizedKey: string): string {
  // Deterministic 64-bit hex digest (dual 32-bit FNV/mix) so Unicode/CJK paths
  // on the same drive never collide on project IDs.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalizedKey.length; i += 1) {
    const ch = normalizedKey.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildProjectId(rootPath: string): string {
  const normalized = normalizePathKey(rootPath);
  const asciiSlug = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  const hash = hashPathKey(normalized);
  return asciiSlug ? `proj-${asciiSlug}-${hash}` : `proj-${hash}`;
}

export function loadProjects(): ProjectRecord[] {
  if (typeof localStorage === 'undefined') {
    return [];
  }
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seenPaths = new Set<string>();
    const seenIds = new Set<string>();
    const normalized: ProjectRecord[] = [];
    for (const entry of parsed) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof (entry as ProjectRecord).id !== 'string' ||
        typeof (entry as ProjectRecord).rootPath !== 'string' ||
        typeof (entry as ProjectRecord).name !== 'string'
      ) {
        continue;
      }
      const rec = entry as ProjectRecord;
      const pathKey = normalizePathKey(rec.rootPath);
      if (seenPaths.has(pathKey)) {
        continue;
      }
      seenPaths.add(pathKey);
      const id = seenIds.has(rec.id) ? buildProjectId(rec.rootPath) : rec.id;
      seenIds.add(id);
      normalized.push(id === rec.id ? rec : { ...rec, id });
    }
    return sortProjects(normalized);
  } catch {
    return [];
  }
}

export function saveProjects(projects: readonly ProjectRecord[]): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(sortProjects(projects)));
  } catch {
    // ignore quota errors
  }
}

export function saveWebProjectDoc(projectId: string, doc: WorkspaceDocument, required = false): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    const key = `${PROJECT_DOC_STORAGE_PREFIX}${projectId}`;
    const serialized=JSON.stringify(doc);
    localStorage.setItem(key,serialized);
    if(required && localStorage.getItem(key)!==serialized) throw new Error('校验失败');
  } catch {
    if (required) throw new Error("网页缓存写入失败");
  }
}

export function loadWebProjectDoc(projectId: string): WorkspaceDocument | null {
  if (typeof localStorage === 'undefined') {
    return null;
  }
  try {
    const raw = localStorage.getItem(`${PROJECT_DOC_STORAGE_PREFIX}${projectId}`);
    if (!raw) {
      return null;
    }
    const doc = JSON.parse(raw) as WorkspaceDocument;
    if (doc && Array.isArray(doc.items) && Array.isArray(doc.relations)) {
      return doc;
    }
    throw new Error("工作区格式无效");
  } catch {
    throw new Error("工作区缓存读取失败");
  }
}

export function removeWebProjectDoc(projectId: string): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.removeItem(`${PROJECT_DOC_STORAGE_PREFIX}${projectId}`);
    localStorage.removeItem(`${PROJECT_DOC_STORAGE_PREFIX}${projectId}:v2`);
  } catch {
    // ignore
  }
}

export function makeProjectRecord(rootPath: string, name?: string): ProjectRecord {
  const now = new Date().toISOString();
  const id = buildProjectId(rootPath);
  return {
    id,
    name: name?.trim() || getPathBaseName(rootPath),
    rootPath,
    workspaceFilePath: joinProjectWorkspaceFile(rootPath),
    createdAt: now,
    lastOpenedAt: now,
    pinned: false,
  };
}
