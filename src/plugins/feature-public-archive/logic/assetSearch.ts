import type { AssetParsedFilter, AssetVaultQuery } from '@shared/protocol';

/** Similarity searches are mutually exclusive. Color uses the existing color filter. */
export function clearAssetSimilarity(query: AssetVaultQuery): AssetVaultQuery {
  return {
    ...query,
    similarToEntryId: null,
    similarMaxDistance: null,
    semanticSimilarToEntryId: null,
    imageSimilarToEntryId: null,
    styleSimilarToEntryId: null,
    similarityFacet: null,
    referenceImageBase64: null,
    colorHex: null,
    colorTolerance: null,
    sortBy: query.sortBy === 'color' ? 'updatedAt' : query.sortBy,
  };
}

export function prepareTextSearch(q: AssetVaultQuery): AssetVaultQuery {
  return { ...clearAssetSimilarity(q), colorHex: q.colorHex, colorTolerance: q.colorTolerance };
}

/** Remove only ranges reported by Rust for this exact request. Never parse the text again in UI. */
export function removeParsedFilter(text: string, filter: AssetParsedFilter): string {
  let result = text;
  let end = text.length;
  for (const [a, b] of [...filter.ranges].sort((x, y) => y[0] - x[0])) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a >= b || b > end) return text;
    result = result.slice(0, a) + ' ' + result.slice(b);
    end = a;
  }
  return result.trim().replace(/\s+/gu, ' ');
}

/** Clear refinements without unexpectedly leaving the current folder, library or trash. */
export function clearSearchRefinements(q: AssetVaultQuery): AssetVaultQuery {
  const {
    sourceId,
    folderId,
    smartFolderId,
    category,
    collection,
    includeSubfolders,
    unclassified,
    untagged,
    trashed,
    status,
    storageMode,
  } = q;
  return {
    sourceId,
    folderId,
    smartFolderId,
    category,
    collection,
    includeSubfolders,
    unclassified,
    untagged,
    trashed,
    status,
    storageMode,
  };
}

export const MAX_REFERENCE_BASE64 = 2 * 1024 * 1024;

function encodeImageSource(image: CanvasImageSource, width: number, height: number): string {
  if (width <= 0 || height <= 0) throw new Error('图片尺寸无效');
  const scale = Math.min(1, 768 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法处理参考图片');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const encoded = canvas.toDataURL('image/jpeg', 0.85);
  if (!encoded.startsWith('data:image/jpeg;base64,')) throw new Error('无法编码参考图片');
  const base64 = encoded.slice('data:image/jpeg;base64,'.length);
  if (base64.length > MAX_REFERENCE_BASE64) throw new Error('参考图片超过 2 MB 限制');
  return base64;
}

/** Decode and resize locally. The returned JPEG has no data URL prefix. */
export async function encodeReferenceImage(file: Blob): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  const image = await createImageBitmap(file);
  try {
    return encodeImageSource(image, image.width, image.height);
  } finally {
    image.close();
  }
}

/** Read a native drop through the app's local asset URL service. Never send the path to search. */
export async function encodeReferencePath(
  path: string,
  toAssetUrl: (path: string) => string,
): Promise<string> {
  if (
    !/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+|\/(?!\/))/i.test(path) ||
    !/\.(?:jpe?g|png|webp|bmp|gif|avif)$/i.test(path)
  ) {
    throw new Error('请选择本地图片文件');
  }
  const image = new Image();
  image.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('无法读取本地图片'));
    image.src = toAssetUrl(path);
  });
  return encodeImageSource(image, image.naturalWidth, image.naturalHeight);
}

/** Keep transient reference images out of persisted filters. */
export function persistentAssetFilter(filter: Record<string, unknown>): Record<string, unknown> {
  const { referenceImageBase64: _referenceImage, ...rest } = filter;
  return rest;
}
