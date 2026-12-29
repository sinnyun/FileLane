import type {
  CanvasItem,
  CanvasItemKind,
  Point2D,
  PublicArchiveEntry,
  PublicArchiveKind,
  Size2D,
  Viewport,
} from '@shared/domain';

const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'svg',
  'ico',
  'avif',
  'tif',
  'tiff',
]);

export function extractFileExtension(filePath: string | null | undefined): string {
  if (!filePath) return '';
  const base = filePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function inferCanvasKindFromPublicArchive(
  entry: PublicArchiveEntry,
  resolvedPath: string | null,
): CanvasItemKind {
  if (entry.kind === 'palette' || !resolvedPath) {
    return 'note';
  }
  const ext = entry.fileMeta?.ext?.toLowerCase() || extractFileExtension(resolvedPath);
  if (IMAGE_EXTS.has(ext)) {
    return 'image';
  }
  return 'file';
}

export function findFreeCanvasPosition(
  viewport: Viewport,
  size: Size2D,
  existingItems: Iterable<Pick<CanvasItem, 'position' | 'size' | 'parentGroupId'>>,
): Point2D {
  const gap = 28;
  const occupied = Array.from(existingItems).filter(
    (b) =>
      !b.parentGroupId &&
      [b.position.x, b.position.y, b.size.width, b.size.height].every(Number.isFinite),
  );
  const bounds = viewport.bounds;
  const hasFiniteBounds =
    [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(Number.isFinite) &&
    bounds.maxX > bounds.minX &&
    bounds.maxY > bounds.minY;
  const center: Point2D = hasFiniteBounds
    ? {
        x: Math.round((bounds.minX + bounds.maxX - size.width) / 2),
        y: Math.round((bounds.minY + bounds.maxY - size.height) / 2),
      }
    : { x: 120, y: 100 };

  const overlaps = (p: Point2D) =>
    occupied.some(
      (box) =>
        p.x < box.position.x + box.size.width + gap &&
        p.x + size.width + gap > box.position.x &&
        p.y < box.position.y + box.size.height + gap &&
        p.y + size.height + gap > box.position.y,
    );

  if (!overlaps(center)) return center;

  const stepX = size.width + gap;
  const stepY = size.height + gap;
  for (let r = 1; r <= 4; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const candidate = { x: center.x + dx * stepX, y: center.y + dy * stepY };
        if (!overlaps(candidate)) return candidate;
      }
    }
  }
  const maxRight = occupied.reduce((acc, b) => Math.max(acc, b.position.x + b.size.width + gap), center.x);
  return { x: Math.ceil(maxRight), y: center.y };
}

export function buildCanvasItemFromPublicArchive(
  entry: PublicArchiveEntry,
  options: {
    targetPath: string | null;
    mode: 'reference' | 'copy';
    position: Point2D;
    zIndex: number;
  },
): CanvasItem {
  const sourcePath = options.targetPath ? options.targetPath.trim() : null;
  const kind = inferCanvasKindFromPublicArchive(entry, sourcePath);
  const size: Size2D = kind === 'note' ? { width: 260, height: 160 } : { width: 240, height: 200 };
  const ext = entry.fileMeta?.ext || extractFileExtension(sourcePath);

  return {
    id: `pub-ref-${crypto.randomUUID()}`,
    kind,
    title: entry.title,
    sourcePath,
    archiveSource: null,
    mimeType: kind === 'image' && ext ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : null,
    position: options.position,
    size,
    rotation: 0,
    zIndex: options.zIndex,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      manual: true,
      isRef: options.mode === 'reference',
      publicArchiveId: entry.id,
      publicArchiveKind: entry.kind,
      publicArchiveCategory: entry.category || null,
      publicArchiveTags: entry.tags.length > 0 ? entry.tags.join(',') : null,
      publicArchiveMode: options.mode,
      publicArchiveOrigin: entry.originProject ?? null,
      sourceExt: ext || null,
      templateSlotCount:
        entry.kind === 'template' ? (entry.templateSlots?.length ?? 0) : null,
      paletteColors:
        entry.paletteColors && entry.paletteColors.length > 0
          ? entry.paletteColors.join(',')
          : null,
      note: entry.note ?? null,
    },
  };
}

export function buildPublicArchiveDraftFromCanvasItem(
  item: CanvasItem,
  originProject: string | null,
  explicitKind?: PublicArchiveKind,
): Omit<PublicArchiveEntry, 'id' | 'createdAt' | 'updatedAt'> {
  const ext = extractFileExtension(item.sourcePath);
  const kind: PublicArchiveKind =
    explicitKind ?? (ext === 'cdr' ? 'template' : item.kind === 'note' ? 'palette' : 'asset');
  const rawTags =
    typeof item.metadata.publicArchiveTags === 'string'
      ? item.metadata.publicArchiveTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
  const rawColors =
    typeof item.metadata.paletteColors === 'string'
      ? item.metadata.paletteColors
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean)
      : undefined;
  const note =
    typeof item.metadata.note === 'string' && item.metadata.note.trim()
      ? item.metadata.note.trim()
      : undefined;

  return {
    kind,
    title: item.title || item.sourcePath || '未命名档案',
    category: kind === 'template' ? 'CDR 模板' : kind === 'palette' ? '配色方案' : '常用素材',
    tags: rawTags,
    sourcePath: item.sourcePath,
    note,
    fileMeta: ext ? { ext } : undefined,
    paletteColors: rawColors,
    originProject,
  };
}
