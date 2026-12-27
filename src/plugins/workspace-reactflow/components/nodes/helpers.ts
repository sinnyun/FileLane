import type { MouseEvent } from 'react';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';

export function getNodeKindLabel(kind: CanvasItem['kind']): string {
  switch (kind) {
    case 'folder':
      return '文件夹';
    case 'archive':
      return '压缩包';
    case 'group':
      return '分组';
    case 'note':
      return '笔记';
    case 'image':
      return '图片';
    case 'file':
      return '文件';
  }
}

export const FILELANE_CHILD_DRAG_MIME = 'application/x-filelane-child';

/** Returns true when a canvas item is explicitly locked against drag, resize, edit, and delete. */
export function isItemLocked(item: Pick<CanvasItem, 'metadata'>): boolean {
  return item.metadata.locked === true;
}

/** Stops pointer/click bubbling so node toolbar buttons do not drag or reselect. */
export function stopNodeEvent(event: MouseEvent<HTMLButtonElement>): void {
  event.stopPropagation();
}

export interface FormatBadgeSpec {
  label: string;
  bg: string;
  fg: string;
}

const FORMAT_BADGE_MAP: Record<string, FormatBadgeSpec> = {
  psd: { label: 'PSD', bg: '#004369', fg: '#ffffff' },
  psb: { label: 'PSB', bg: '#004369', fg: '#ffffff' },
  png: { label: 'PNG', bg: '#1b6e4b', fg: '#ffffff' },
  jpg: { label: 'JPG', bg: '#8e4e0c', fg: '#ffffff' },
  jpeg: { label: 'JPG', bg: '#8e4e0c', fg: '#ffffff' },
  webp: { label: 'WEBP', bg: '#1b6e4b', fg: '#ffffff' },
  dwg: { label: 'DWG', bg: '#5d5b7d', fg: '#ffffff' },
  dxf: { label: 'DXF', bg: '#5d5b7d', fg: '#ffffff' },
  pdf: { label: 'PDF', bg: '#ba1a1a', fg: '#ffffff' },
  md: { label: 'MD', bg: '#2e3039', fg: '#eff0fc' },
  markdown: { label: 'MD', bg: '#2e3039', fg: '#eff0fc' },
  txt: { label: 'TXT', bg: '#2e3039', fg: '#eff0fc' },
  zip: { label: 'ZIP', bg: '#6b21a8', fg: '#ffffff' },
  rar: { label: 'RAR', bg: '#6b21a8', fg: '#ffffff' },
  '7z': { label: '7Z', bg: '#6b21a8', fg: '#ffffff' },
  xlsx: { label: 'XLSX', bg: '#1b6e4b', fg: '#ffffff' },
  csv: { label: 'CSV', bg: '#1b6e4b', fg: '#ffffff' },
  ai: { label: 'AI', bg: '#8e4e0c', fg: '#ffffff' },
  cdr: { label: 'CDR', bg: '#1b6e4b', fg: '#ffffff' },
  blend: { label: '3D', bg: '#ea580c', fg: '#ffffff' },
  ase: { label: 'ASE', bg: '#5d5b7d', fg: '#ffffff' },
  wav: { label: 'WAV', bg: '#0f766e', fg: '#ffffff' },
  mp3: { label: 'MP3', bg: '#0f766e', fg: '#ffffff' },
  ogg: { label: 'OGG', bg: '#0f766e', fg: '#ffffff' },
  flac: { label: 'FLAC', bg: '#0f766e', fg: '#ffffff' },
  m4a: { label: 'M4A', bg: '#0f766e', fg: '#ffffff' },
};

const AUDIO_EXTENSIONS = new Set(['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac']);
const SWATCH_EXTENSIONS = new Set(['ase', 'clr', 'palette', 'aco']);

export function getFileExtension(item: Pick<CanvasItem, 'title' | 'sourcePath'>): string {
  const candidate = item.title || item.sourcePath || '';
  const dot = candidate.lastIndexOf('.');
  if (dot > 0 && dot < candidate.length - 1) {
    return candidate.slice(dot + 1).toLowerCase();
  }
  return '';
}

export function isAudioItem(item: Pick<CanvasItem, 'title' | 'sourcePath' | 'mimeType' | 'metadata'>): boolean {
  if (item.metadata.cardType === 'audio') {
    return true;
  }
  if (item.mimeType?.startsWith('audio/')) {
    return true;
  }
  return AUDIO_EXTENSIONS.has(getFileExtension(item));
}

export function isColorSwatchItem(item: Pick<CanvasItem, 'title' | 'sourcePath' | 'metadata'>): boolean {
  if (item.metadata.cardType === 'swatch') {
    return true;
  }
  if (typeof item.metadata.swatches === 'string' && item.metadata.swatches.trim().length > 0) {
    return true;
  }
  return SWATCH_EXTENSIONS.has(getFileExtension(item));
}

export interface VersionEntry {
  sourcePath?: string;
  id: string;
  label: string;
  timestamp: string;
  ext: string;
  color: string;
  url?: string;
}

export function versionFile(stack: CanvasItem, version: VersionEntry): CanvasItem {
  const displayUrl = version.url ?? null;
  return {
    ...stack,
    id: stack.id + ':version:' + version.id,
    title: version.label,
    kind: displayUrl ? 'image' : 'file',
    sourcePath: version.sourcePath ?? stack.sourcePath,
    displayUrl,
    loadedLod: displayUrl ? 'lod1' : 'lod0',
    metadata: { versionId: version.id },
  };
}

export function parseVersionEntries(item: CanvasItem): VersionEntry[] {
  const raw = item.metadata.versions;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (entry): entry is VersionEntry =>
            Boolean(entry) &&
            typeof entry === 'object' &&
            typeof (entry as VersionEntry).id === 'string' &&
            typeof (entry as VersionEntry).label === 'string',
        );
      }
    } catch {
      // fall through
    }
  }
  return [];
}

export function isVersionStackItem(item: CanvasItem): boolean {
  if (item.metadata.cardType === 'version-stack') {
    return true;
  }
  return parseVersionEntries(item).length >= 2;
}

export function parseSwatchColors(item: CanvasItem): Array<{ hex: string; name?: string }> {
  const raw = item.metadata.swatches;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed
            .map((entry) => {
              if (typeof entry === 'string') {
                return { hex: entry };
              }
              if (entry && typeof entry === 'object' && typeof (entry as { hex?: unknown }).hex === 'string') {
                const obj = entry as { hex: string; name?: string };
                return { hex: obj.hex, name: typeof obj.name === 'string' ? obj.name : undefined };
              }
              return null;
            })
            .filter((x): x is { hex: string; name?: string } => x !== null);
        }
      } catch {
        // fall through to comma-separated
      }
    }
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^#[0-9a-fA-F]{3,8}$/.test(s))
      .map((hex) => ({ hex }));
  }
  return [
    { hex: '#004369', name: '深海蓝' },
    { hex: '#005B8D', name: '海湾蓝' },
    { hex: '#95CCFF', name: '天青蓝' },
    { hex: '#F2F3FE', name: '云雾白' },
  ];
}

/**
 * Resolves the fixed Lattice format color badge for a canvas item from its
 * title/sourcePath extension (returns null when no known format applies).
 */
export function getFormatBadge(item: Pick<CanvasItem, 'title' | 'sourcePath' | 'kind'>): FormatBadgeSpec | null {
  if (item.kind === 'folder' || item.kind === 'group') {
    return null;
  }
  const candidate = item.title || item.sourcePath || '';
  const dot = candidate.lastIndexOf('.');
  if (dot > 0 && dot < candidate.length - 1) {
    const ext = candidate.slice(dot + 1).toLowerCase();
    const matched = FORMAT_BADGE_MAP[ext];
    if (matched) {
      return matched;
    }
  }
  if (item.kind === 'note') {
    return FORMAT_BADGE_MAP.md;
  }
  if (item.kind === 'archive') {
    return FORMAT_BADGE_MAP.zip;
  }
  return null;
}

/** Fixed canonical 6-stage Lattice workflow tracks. */
export const LATTICE_STAGE_TRACKS: readonly string[] = [
  '00 默认空白',
  '01 设计主题',
  '02 延展设计',
  '03 制作文件',
  '04 下单文件',
  '05 归档打包',
];

export function getNextLatticeStage(current: string | undefined): string {
  if (!current) {
    return LATTICE_STAGE_TRACKS[1]!;
  }
  const index = LATTICE_STAGE_TRACKS.indexOf(current);
  if (index >= 0 && index < LATTICE_STAGE_TRACKS.length - 1) {
    return LATTICE_STAGE_TRACKS[index + 1]!;
  }
  return LATTICE_STAGE_TRACKS[LATTICE_STAGE_TRACKS.length - 1]!;
}

/**
 * Computes a balanced bounding box matching a thumbnail's natural aspect ratio
 * without cropping or distorting the image.
 */
export function computeAspectFitSize(
  current: { width: number; height: number },
  naturalWidth: number,
  naturalHeight: number,
  minLongEdge = 64,
): { width: number; height: number } {
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return current;
  }
  const ratio = naturalWidth / naturalHeight;
  const maxEdge = Math.max(minLongEdge, current.width, current.height);
  if (ratio >= 1) {
    const width = Math.round(maxEdge);
    const height = Math.max(36, Math.round(width / ratio));
    return { width, height };
  }
  const height = Math.round(maxEdge);
  const width = Math.max(36, Math.round(height * ratio));
  return { width, height };
}

/**
 * Converts a lightweight indexed directory entry into an ephemeral CanvasItem
 * for folder card tiles, QuickPeek, SideExpand, Lightbox, and drag-out refs.
 */
export function indexedEntryToPreviewItem(
  entry: IndexedEntrySummary,
  parentGroupId: string | null,
  displayUrl: string | null = null,
): CanvasItem {
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.name,
    sourcePath: entry.path,
    archiveSource: null,
    mimeType: entry.mimeType,
    position: { x: 0, y: 0 },
    size: {
      width: entry.kind === 'folder' ? 360 : 180,
      height: entry.kind === 'folder' ? 280 : entry.kind === 'image' ? 124 : 84,
    },
    rotation: 0,
    zIndex: 1,
    parentGroupId,
    displayUrl,
    loadedLod: displayUrl ? 'lod1' : 'lod0',
    metadata: {
      size: entry.size,
      mtimeMs: entry.mtimeMs,
      ...(entry.kind === 'folder' ? { lazyDirectory: true, collapsed: true } : {}),
    },
  };
}
