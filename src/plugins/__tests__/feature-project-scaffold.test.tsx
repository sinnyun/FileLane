import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { PublicArchiveService } from '@shared/publicArchive';
import { featureProjectScaffoldPlugin } from '../feature-project-scaffold';
import { featurePublicArchivePlugin } from '../feature-public-archive';
import type { PublicArchiveEntry } from '@shared/domain';
import { ProjectScaffoldPanel } from '../feature-project-scaffold/components/ProjectScaffoldPanel';
import {
  applyGlobalValuesToRows,
  collectDynamicSlots,
  createEmptyScaffoldRow,
  parsePastedManifestRows,
} from '../feature-project-scaffold/logic/tableModel';

const kernels: FrontendKernel[] = [];

function createKernel() {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  return kernel;
}

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  vi.restoreAllMocks();
});

describe('feature-project-scaffold table model', () => {
  it('parses pasted manifest rows with dimensions and merges unique template slots', () => {
    const parsed = parsePastedManifestRows(
      '门头拱门\t3000x1200\t开幕仪式\n签到墙,4000×2400,欢迎光临',
      'tpl-1',
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.outputName).toBe('门头拱门');
    expect(parsed[0]?.widthMm).toBe(3000);
    expect(parsed[0]?.heightMm).toBe(1200);
    expect(parsed[1]?.widthMm).toBe(4000);
    expect(parsed[1]?.heightMm).toBe(2400);

    const templates = [
      {
        id: 'tpl-1',
        kind: 'template' as const,
        title: '通用展板',
        category: 'CDR 模板',
        tags: [],
        sourcePath: 'D:/Templates/board.cdr',
        templateSlots: [
          {
            key: '主标题',
            kind: 'text' as const,
            label: '主标题',
            pageIndex: 1,
            layerName: '@text:主标题',
            defaultValue: '',
          },
          {
            key: '客户Logo',
            kind: 'image' as const,
            label: '客户Logo',
            pageIndex: 1,
            layerName: '@image:客户Logo',
            defaultValue: '',
          },
          {
            key: '主标题',
            kind: 'text' as const,
            label: '主标题',
            pageIndex: 2,
            layerName: '@text:主标题',
            defaultValue: '',
          },
        ],
        createdAt: '2026-12-30',
        updatedAt: '2026-12-30',
      },
    ];
    const slots = collectDynamicSlots(parsed, templates);
    expect(slots).toHaveLength(2);

    const filled = applyGlobalValuesToRows([createEmptyScaffoldRow()], {
      客户Logo: 'D:/Assets/logo.png',
    });
    expect(filled[0]?.values['客户Logo']).toBe('D:/Assets/logo.png');
  });
});

describe('feature-project-scaffold UI', () => {
  it('expands dynamic columns from a public archive CDR template and dispatches batch generation', async () => {
    const kernel = createKernel();
    const fakeArchive: PublicArchiveService = {
      getStore: () => ({ version: 1, entries: [], updatedAt: '' }),
      getLoadError: () => '',
      selectDirectory: async () => false,
      importFiles: async () => 0,
      updateSelection: async () => {},
      changeLabel: async () => {},
      getEntries: () => [],
      getTemplates: () => [
        {
          id: 'tpl-arch',
          kind: 'template',
          title: '门头母版',
          category: 'CDR 模板',
          tags: [],
          sourcePath: 'D:/Templates/arch.cdr',
          templateSlots: [
            {
              key: '主标题',
              kind: 'text',
              label: '主标题',
              pageIndex: 1,
              layerName: '@text:主标题',
              defaultValue: '默认标题',
            },
            {
              key: '客户Logo',
              kind: 'image',
              label: '客户Logo',
              pageIndex: 1,
              layerName: '@image:客户Logo',
              defaultValue: '',
            },
            {
              key: '主色调',
              kind: 'color',
              label: '主色调',
              pageIndex: 1,
              layerName: '@color:主色调',
              defaultValue: '#1d4ed8',
            },
            {
              key: '二维码',
              kind: 'toggle',
              label: '二维码',
              pageIndex: 1,
              layerName: '@toggle:二维码',
              defaultValue: 'true',
            },
          ],
          createdAt: '2026-12-30',
          updatedAt: '2026-12-30',
        },
      ],
      getAssets: () => [
        {
          id: 'asset-logo',
          kind: 'asset',
          title: '品牌 Logo',
          category: '常用素材',
          tags: [],
          sourcePath: 'D:/Assets/brand-logo.png',
          createdAt: '2026-12-30',
          updatedAt: '2026-12-30',
        },
      ],
      getPalettes: () => [],
      subscribe: () => () => {},
      reload: async () => [],
      upsertEntry: async () => {
        throw new Error('unused');
      },
      removeEntry: async () => {},
      scanTemplateSlots: async () => null,
      addFromCanvasItem: async () => {
        throw new Error('unused');
      },
      addToCurrentProject: async () => ({ ok: true, message: 'ok' }),
      isOpen: () => false,
      openPanel: () => {},
      closePanel: () => {},
      togglePanel: () => {},
      getActiveTab: () => 'all',
      setActiveTab: () => {},
    };

    kernel.ctx.set('publicArchive', fakeArchive);
    kernel.registerPlugin(featureProjectScaffoldPlugin);
    await kernel.enablePlugin(featureProjectScaffoldPlugin.manifest.id);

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
      items: [],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });

    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockResolvedValue({
      createdDirs: ['D:/Projects/Demo/01_资料'],
      results: [
        {
          rowId: 'r1',
          ok: true,
          outputPath: 'D:/Projects/Demo/02_平面设计文件/新物料.cdr',
          previewPath: null,
          error: null,
        },
      ],
      succeeded: 1,
      failed: 0,
    });

    kernel.ctx.get('projectScaffold')!.openPanel();
    render(<ProjectScaffoldPanel ctx={kernel.ctx} />);

    fireEvent.change(screen.getByLabelText('CDR 模板'), { target: { value: 'tpl-arch' } });

    await waitFor(() => {
      expect(screen.getByText('@text:主标题')).toBeTruthy();
      expect(screen.getByText('@image:客户Logo')).toBeTruthy();
      expect(screen.getByText('@color:主色调')).toBeTruthy();
      expect(screen.getByText('@toggle:二维码')).toBeTruthy();
    });

    const titleInputs = screen.getAllByLabelText('主标题');
    fireEvent.change(titleInputs[titleInputs.length - 1]!, { target: { value: '发布会主门头' } });

    fireEvent.click(screen.getByRole('button', { name: '一键批量生成' }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE,
        expect.objectContaining({
          projectRoot: 'D:/Projects/Demo',
          rows: expect.arrayContaining([
            expect.objectContaining({
              templatePath: 'D:/Templates/arch.cdr',
              values: expect.objectContaining({ 主标题: '发布会主门头' }),
            }),
          ]),
        }),
      );
    });
  });
});

it('excludes indexed empty folders from the real public archive material selector', async () => {
  const kernel = createKernel();
  const base = {
    createdAt: '2026-12-30',
    updatedAt: '2026-12-30',
    category: '',
    tags: [],
  };
  const entries: PublicArchiveEntry[] = [
    {
      ...base,
      id: 'tpl',
      kind: 'template',
      title: '母版',
      sourcePath: 'D:/Archive/files/template/母版.cdr',
      templateSlots: [
        {
          key: '图片',
          kind: 'image',
          label: '图片',
          pageIndex: 1,
          layerName: '@image:图片',
          defaultValue: '',
        },
      ],
    },
    {
      ...base,
      id: 'pic',
      kind: 'asset',
      title: '可用图片',
      sourcePath: 'D:/Archive/files/picture/图片.png',
    },
    {
      ...base,
      id: 'empty',
      kind: 'asset',
      title: '待收录的空目录',
      sourcePath: 'D:/Archive/files/hotel/酒店/空目录',
      collection: '酒店',
      collectionPath: '空目录',
      fileMeta: { ext: '', isDirectory: true },
    },
  ];
  kernel.bridge.setMockHandler('public-archive:load', () => ({
    filePath: 'D:/Archive/public-archive.json',
    store: { version: 2, storageDir: 'D:/Archive', entries, updatedAt: '2026-12-30' },
  }));
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service = kernel.ctx.publicArchive!;
  await service.reload();
  expect(service.getEntries().map((item) => item.id)).toContain('empty');
  expect(service.getAssets().map((item) => item.id)).toEqual(['pic']);

  kernel.registerPlugin(featureProjectScaffoldPlugin);
  await kernel.enablePlugin(featureProjectScaffoldPlugin.manifest.id);
  kernel.state.setWorkspaceMeta('Demo', 'D:/Projects/Demo');
  kernel.ctx.projectScaffold!.openPanel();
  render(<ProjectScaffoldPanel ctx={kernel.ctx} />);
  fireEvent.change(screen.getByLabelText('CDR 模板'), { target: { value: 'tpl' } });
  await waitFor(() =>
    expect(screen.getAllByRole('option', { name: '可用图片' }).length).toBeGreaterThan(0),
  );
  expect(screen.queryByRole('option', { name: '待收录的空目录' })).toBeNull();
});
