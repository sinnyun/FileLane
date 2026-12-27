import type { AnalyzedFile, CanvasItem } from './domain';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'tif', 'tiff', 'webp', 'bmp', 'gif']);

export function analyzedFileItem(file: AnalyzedFile, absPath: string): CanvasItem {
  return {
    id: `intel-file:${file.relPath}`,
    kind: IMAGE_EXTS.has(file.ext) ? 'image' : file.isPackage ? 'archive' : 'file',
    title: file.name,
    sourcePath: absPath,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 160, height: 100 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      virtualIntelNode: true,
      mtimeMs: file.mtimeMs,
      stage: file.stage,
      delivered: file.delivered,
      needsReview: file.needsReview,
    },
  };
}
