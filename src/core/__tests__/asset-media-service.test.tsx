import { describe, expect, it } from 'vitest';
import { AssetMediaService } from '../services/assetMedia.service';
import type { PublicArchiveEntry } from '@shared/domain';
import type { AssetLayoutItem } from '@shared/protocol';

const sampleEntry: PublicArchiveEntry = {
  id: 'e-1',
  kind: 'asset',
  title: 'demo.mp4',
  category: '',
  tags: [],
  sourcePath: 'D:/media/demo.mp4',
  fileMeta: { ext: 'mp4', thumbState: 'ready' },
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};

const sampleSummary: AssetLayoutItem = {
  id: 'e-1',
  aspectRatio: 16 / 9,
  thumbState: 'ready',
  isDir: false,
  ext: 'mp4',
  kind: 'asset',
  storageMode: 'indexed',
  status: 'online',
  rev: '1',
};

describe('AssetMediaService', () => {
  it('supports hot-plug viewer priority override and clean disposal', () => {
    const svc = new AssetMediaService();
    const disposeLow = svc.registerAssetViewer({
      id: 'low-viewer',
      priority: 10,
      slots: ['inspector', 'lightbox'],
      match: () => true,
      component: () => 'low',
    });
    expect(svc.resolveViewer('lightbox', sampleEntry)?.id).toBe('low-viewer');

    const disposeHigh = svc.registerAssetViewer({
      id: 'video-viewer',
      priority: 100,
      slots: ['lightbox'],
      match: (e) => e.fileMeta?.ext === 'mp4',
      component: () => 'video',
    });
    expect(svc.resolveViewer('lightbox', sampleEntry)?.id).toBe('video-viewer');
    expect(svc.resolveViewer('inspector', sampleEntry)?.id).toBe('low-viewer');

    disposeHigh();
    expect(svc.resolveViewer('lightbox', sampleEntry)?.id).toBe('low-viewer');
    disposeLow();
    expect(svc.resolveViewer('lightbox', sampleEntry)).toBeNull();
  });

  it('orders card overlays by priority and inspector sections by order', () => {
    const svc = new AssetMediaService();
    const d1 = svc.registerCardOverlay({
      id: 'ov-low',
      priority: 1,
      match: () => true,
      render: () => 'low',
    });
    const d2 = svc.registerCardOverlay({
      id: 'ov-high',
      priority: 50,
      match: (s) => s.ext === 'mp4',
      render: () => 'high',
    });
    expect(svc.getCardOverlays(sampleSummary).map((o) => o.id)).toEqual(['ov-high', 'ov-low']);

    const s1 = svc.registerInspectorSection({
      id: 'sec-2',
      order: 20,
      match: () => true,
      component: () => 'two',
    });
    const s2 = svc.registerInspectorSection({
      id: 'sec-1',
      order: 5,
      match: () => true,
      component: () => 'one',
    });
    expect(svc.getInspectorSections(sampleEntry).map((s) => s.id)).toEqual(['sec-1', 'sec-2']);

    d1();
    d2();
    s1();
    s2();
    expect(svc.getCardOverlays(sampleSummary)).toEqual([]);
    expect(svc.getInspectorSections(sampleEntry)).toEqual([]);
  });
});
