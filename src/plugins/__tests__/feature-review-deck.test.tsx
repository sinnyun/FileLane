import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import { featureReviewDeckPlugin } from '../feature-review-deck';
import { ReviewDeckPanel } from '../feature-review-deck/components/ReviewDeckPanel';
import {
  buildReviewSlotsFromPaths,
  reorderSlots,
  replaceSlotCover,
  switchSlotVersion,
} from '../feature-review-deck/logic/deckModel';

const kernels: FrontendKernel[] = [];

function createKernel() {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  return kernel;
}

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  vi.restoreAllMocks();
});

describe('feature-review-deck model', () => {
  it('groups versioned files, defaults to latest version, and supports cover replacement and reorder', () => {
    const slots = buildReviewSlotsFromPaths([
      'D:/P/03_导图/海报_v1.png',
      'D:/P/03_导图/海报_v2.png',
      'D:/P/03_导图/签到墙_v1.jpg',
    ]);
    expect(slots).toHaveLength(2);
    const poster = slots.find((s) => s.title === '海报')!;
    expect(poster.activePath).toBe('D:/P/03_导图/海报_v2.png');
    expect(poster.versions).toHaveLength(2);

    const switched = switchSlotVersion(slots, poster.id, 'D:/P/03_导图/海报_v1.png');
    expect(switched.find((s) => s.id === poster.id)?.activePath).toBe('D:/P/03_导图/海报_v1.png');

    const replaced = replaceSlotCover(switched, poster.id, 'D:/P/03_导图/海报_特供.png');
    expect(replaced.find((s) => s.id === poster.id)?.activePath).toBe('D:/P/03_导图/海报_特供.png');
    expect(replaced.find((s) => s.id === poster.id)?.versions).toHaveLength(3);

    const reordered = reorderSlots(replaced, 0, 1);
    expect(reordered[0]?.id).toBe(replaced[1]?.id);
  });
});

describe('feature-review-deck UI', () => {
  it('loads selected canvas items and exports A3 PDF via review:export-pdf', async () => {
    const kernel = createKernel();
    kernel.registerPlugin(featureReviewDeckPlugin);
    await kernel.enablePlugin(featureReviewDeckPlugin.manifest.id);

    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Demo',
      rootPath: 'D:/Projects/Demo',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1200,
        height: 800,
        bounds: { minX: 0, minY: 0, maxX: 1200, maxY: 800 },
      },
      items: [
        {
          id: 'i1',
          kind: 'image',
          title: '海报_v1.png',
          sourcePath: 'D:/Projects/Demo/03_导图/海报_v1.png',
          archiveSource: null,
          mimeType: 'image/png',
          position: { x: 0, y: 0 },
          size: { width: 100, height: 100 },
          rotation: 0,
          zIndex: 1,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {},
        },
        {
          id: 'i2',
          kind: 'image',
          title: '海报_v2.png',
          sourcePath: 'D:/Projects/Demo/03_导图/海报_v2.png',
          archiveSource: null,
          mimeType: 'image/png',
          position: { x: 120, y: 0 },
          size: { width: 100, height: 100 },
          rotation: 0,
          zIndex: 2,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {},
        },
      ],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });
    kernel.state.setSelection(['i1', 'i2'], false);

    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockResolvedValue({
      outputPath: 'D:/Projects/Demo/03_导图/方案审阅_v1.pdf',
      pageCount: 1,
      sizeBytes: 2 * 1024 * 1024,
      usedDpi: 200,
      usedQuality: 88,
      version: 1,
      warnings: ['跳过不存在的文件：missing.png','已采用可用最低输出大小，但仍超过目标 0.50 MiB'],
    });

    kernel.ctx.get('reviewDeck')!.openPanel();
    render(<ReviewDeckPanel ctx={kernel.ctx} />);

    fireEvent.click(screen.getByRole('button', { name: '从画布选中项加入' }));
    await waitFor(() => {
      expect(screen.getByText('海报')).toBeTruthy();
      expect(screen.getByText('共 2 版')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '一键合成 A3 PDF' }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_COMMANDS.REVIEW_EXPORT_PDF,
        expect.objectContaining({
          orientation: 'landscape',
          maxSizeMb: 19,
          autoVersion: true,
          pages: [{ path: 'D:/Projects/Demo/03_导图/海报_v2.png', title: '海报' }],
        }),
      );
      expect(screen.getByText(/已生成 v1/)).toBeTruthy();
      expect(screen.getByRole('list', { name: 'PDF 输出提醒' })).toBeTruthy();
      expect(screen.getByText(/跳过不存在的文件/)).toBeTruthy();
      expect(screen.getByText(/仍超过目标/)).toBeTruthy();
    });
  });
});
