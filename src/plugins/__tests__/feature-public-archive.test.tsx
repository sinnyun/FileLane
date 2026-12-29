import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { featurePublicArchivePlugin } from '../feature-public-archive';
import { PublicArchivePanel } from '../feature-public-archive/components/PublicArchivePanel';

const kernels: FrontendKernel[] = [];

function createKernel(isTauri = false) {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(isTauri);
  return kernel;
}

beforeEach(() => {
  localStorage.removeItem('filelane.publicArchive.v1');
});

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  localStorage.removeItem('filelane.publicArchive.v1');
  vi.restoreAllMocks();
});

describe('feature-public-archive plugin', () => {
  it('registers workspace contributions and cleans up when disabled', async () => {
    const kernel = createKernel(false);
    kernel.registerPlugin(featurePublicArchivePlugin);
    await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);

    expect(kernel.ctx.get('publicArchive')).toBeTruthy();
    const contribIds = kernel.ui.getSnapshot().workspaceContributions.map((c) => c.id);
    expect(contribIds).toContain('public-archive.toolbar');
    expect(contribIds).toContain('public-archive.panel');

    await kernel.disablePlugin(featurePublicArchivePlugin.manifest.id);
    expect(kernel.ctx.get('publicArchive')).toBeUndefined();
    const afterIds = kernel.ui.getSnapshot().workspaceContributions.map((c) => c.id);
    expect(afterIds).not.toContain('public-archive.toolbar');
    expect(afterIds).not.toContain('public-archive.panel');
  });

  it('adds a canvas item into the public archive and references it into another project with enriched metadata', async () => {
    const kernel = createKernel(false);
    kernel.registerPlugin(featurePublicArchivePlugin);
    await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);

    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Project A',
      rootPath: 'D:/Projects/A',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1200,
        height: 800,
        bounds: { minX: 0, minY: 0, maxX: 1200, maxY: 800 },
      },
      items: [],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });

    const sourceItem: CanvasItem = {
      id: 'logo-1',
      kind: 'image',
      title: '品牌 Logo',
      sourcePath: 'D:/Assets/brand-logo.png',
      archiveSource: null,
      mimeType: 'image/png',
      position: { x: 100, y: 100 },
      size: { width: 200, height: 120 },
      rotation: 0,
      zIndex: 1,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: {},
    };

    const service = kernel.ctx.get('publicArchive')!;
    const entry = await service.addFromCanvasItem(sourceItem, 'asset');
    expect(entry.title).toBe('品牌 Logo');
    expect(entry.originProject).toBe('A');
    expect(entry.fileMeta?.ext).toBe('png');

    // Switch to Project B and reference the archived logo.
    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Project B',
      rootPath: 'D:/Projects/B',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1200,
        height: 800,
        bounds: { minX: 0, minY: 0, maxX: 1200, maxY: 800 },
      },
      items: [],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });

    const res = await service.addToCurrentProject(entry, 'reference');
    expect(res.ok).toBe(true);
    const added = kernel.state.getState().items.get(res.itemId!);
    expect(added).toBeTruthy();
    expect(added?.sourcePath).toBe('D:/Assets/brand-logo.png');
    expect(added?.metadata.isRef).toBe(true);
    expect(added?.metadata.publicArchiveId).toBe(entry.id);
    expect(added?.metadata.publicArchiveMode).toBe('reference');
    expect(added?.metadata.publicArchiveOrigin).toBe('A');
  });

  it('supports palette creation, search filtering, and CDR template slot scanning', async () => {
    const kernel = createKernel(true);
    vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd) => {
      if (cmd === IPC_COMMANDS.PUBLIC_ARCHIVE_LOAD) {
        return {
          filePath: 'C:/cfg/public-archive.json',
          store: {
            version: 1,
            storageDir: null,
            updatedAt: '2026-12-30T00:00:00.000Z',
            entries: [
              {
                id: 'tpl-1',
                kind: 'template',
                title: '展板母版',
                category: 'CDR 模板',
                tags: ['模板'],
                sourcePath: 'D:/Templates/board.cdr',
                fileMeta: { ext: 'cdr' },
                templateSlots: [],
                createdAt: '2026-12-30T00:00:00.000Z',
                updatedAt: '2026-12-30T00:00:00.000Z',
              },
            ],
          },
        };
      }
      if (cmd === IPC_COMMANDS.PUBLIC_ARCHIVE_SAVE) {
        return { saved: true, filePath: 'C:/cfg/public-archive.json' };
      }
      if (cmd === IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE) {
        return {
          path: 'D:/Templates/board.cdr',
          exists: true,
          fileMeta: { ext: 'cdr', sizeBytes: 1024 },
          templateSlots: [
            {
              key: '主标题',
              kind: 'text',
              label: '主标题',
              pageIndex: 1,
              layerName: '@text:主标题',
              defaultValue: '标题',
            },
          ],
        };
      }
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    kernel.registerPlugin(featurePublicArchivePlugin);
    await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);

    const service = kernel.ctx.get('publicArchive')!;
    await service.reload();
    service.openPanel('all');

    render(<PublicArchivePanel ctx={kernel.ctx} />);
    for (const label of ['全部', '素材 Logo', 'CDR 模板', '配色方案']) {
      expect(screen.getByRole('tab', {name: label}).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }

    expect(await screen.findByText('展板母版')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '扫描槽位' }));

    await waitFor(() => {
      expect(screen.getByText('@text:主标题')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '新建配色方案' }));
    fireEvent.change(screen.getByLabelText('配色方案名称'), { target: { value: '主视觉蓝橙' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(screen.getByText('主视觉蓝橙')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('搜索公共档案'), { target: { value: '蓝橙' } });
    expect(screen.getByText('主视觉蓝橙')).toBeTruthy();
    expect(screen.queryByText('展板母版')).toBeNull();
  });
});
