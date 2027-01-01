import { clearSearchRefinements, removeParsedFilter } from './assetSearch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearAssetSimilarity,
  encodeReferenceImage,
  encodeReferencePath,
  MAX_REFERENCE_BASE64,
  persistentAssetFilter,
} from './assetSearch';

describe('asset search', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('clears all similarity modes and preserves unrelated filters', () => {
    const result = clearAssetSimilarity({
      query: 'chair',
      tags: ['wood'],
      similarToEntryId: 'a',
      similarMaxDistance: 10,
      semanticSimilarToEntryId: 'b',
      imageSimilarToEntryId: 'c',
      styleSimilarToEntryId: 'd',
      referenceImageBase64: 'abc',
      colorHex: '#123456',
      colorTolerance: 0.2,
      sortBy: 'color',
    });
    expect(result).toMatchObject({
      query: 'chair',
      tags: ['wood'],
      similarToEntryId: null,
      similarMaxDistance: null,
      semanticSimilarToEntryId: null,
      imageSimilarToEntryId: null,
      styleSimilarToEntryId: null,
      referenceImageBase64: null,
      colorHex: null,
      sortBy: 'updatedAt',
    });
  });

  it('never saves reference image data in smart folders', () => {
    expect(persistentAssetFilter({ query: 'chair', referenceImageBase64: 'secret' })).toEqual({
      query: 'chair',
    });
  });

  it('resizes locally and returns raw JPEG base64', async () => {
    const close = vi.fn();
    const drawImage = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ width: 1600, height: 800, close }),
    );
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ fillRect: vi.fn(), drawImage }),
      toDataURL: () => 'data:image/jpeg;base64,abc',
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    expect(await encodeReferenceImage(new Blob(['x'], { type: 'image/png' }))).toBe('abc');
    expect([canvas.width, canvas.height]).toEqual([768, 384]);
    expect(drawImage).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('rejects oversized encoded images and closes the bitmap', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1, height: 1, close }));
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
        toDataURL: () => 'data:image/jpeg;base64,' + 'a'.repeat(MAX_REFERENCE_BASE64 + 1),
      }),
    });
    await expect(encodeReferenceImage(new Blob(['x'], { type: 'image/png' }))).rejects.toThrow(
      '2 MB',
    );
    expect(close).toHaveBeenCalled();
  });

  it('rejects non-images before decoding', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    await expect(encodeReferenceImage(new Blob(['x'], { type: 'text/plain' }))).rejects.toThrow(
      '图片',
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it('rejects remote URLs and non-image paths before using the local asset service', async () => {
    const toAssetUrl = vi.fn();
    for (const path of ['https://example.com/a.png', 'C:/work/a.txt', 'relative.png']) {
      await expect(encodeReferencePath(path, toAssetUrl)).rejects.toThrow('本地图片');
    }
    expect(toAssetUrl).not.toHaveBeenCalled();
  });

  it('encodes a native image through the local asset service', async () => {
    class LocalImage {
      naturalWidth = 400;
      naturalHeight = 200;
      crossOrigin = '';
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', LocalImage);
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
        toDataURL: () => 'data:image/jpeg;base64,abc',
      }),
    });
    const toAssetUrl = vi.fn().mockReturnValue('asset://localhost/image');
    expect(await encodeReferencePath('C:/pictures/a.png', toAssetUrl)).toBe('abc');
    expect(toAssetUrl).toHaveBeenCalledWith('C:/pictures/a.png');
  });
});

describe('removable search refinements', () => {
  it('uses server UTF-16 ranges, retaining repeated literal text and non-BMP characters', () => {
    const query = '📁PSD攻略 .PSD psd 蓝色横版';
    expect(
      removeParsedFilter(query, {
        kind: 'format',
        label: 'psd',
        ranges: [
          [8, 12],
          [13, 16],
        ],
      }),
    ).toBe('📁PSD攻略 蓝色横版');
    expect(removeParsedFilter(query, { kind: 'format', label: 'psd', ranges: [[8, 22]] })).toBe(
      query,
    );
  });
  it('keeps the current folder, discards AI search and transient reference image', () => {
    const next = clearSearchRefinements({
      sourceId: 'source',
      folderId: 'folder',
      aiStatus: 'failed',
      imageSimilarToEntryId: 'e',
      query: 'blue',
      referenceImageBase64: 'temp',
      mediaCategory: 'image',
    });
    expect(next.folderId).toBe('folder');
    expect(next.sourceId).toBe('source');
    expect(next.query).toBeUndefined();
    expect(next.aiStatus).toBeUndefined();
    expect(next.referenceImageBase64).toBeUndefined();
    expect(next.mediaCategory).toBeUndefined();
  });
});
