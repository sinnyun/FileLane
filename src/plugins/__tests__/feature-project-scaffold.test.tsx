import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS, type TraceDrawBatchGenerateRequest } from '@shared/protocol';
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
  it('shows only the selected CDR template’s inspector fields and dispatches batch generation', async () => {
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
      const inspector = within(screen.getByRole('region',{name:'当前物料设置'}));
      expect(inspector.getByLabelText('主标题')).toBeVisible();
      expect(inspector.getByLabelText('客户Logo 素材选择')).toBeVisible();
      expect(inspector.getByLabelText('主色调 色值')).toBeVisible();
      expect(inspector.getByLabelText('二维码')).toBeVisible();
      expect(screen.queryByRole('table')).toBeNull();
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

it.each([false, true])('creates window drafts and respects project switches (%s)', async (switchProject) => {
  const kernel = createKernel();
  kernel.registerPlugin(featureProjectScaffoldPlugin);
  await kernel.enablePlugin(featureProjectScaffoldPlugin.manifest.id);
  kernel.state.setWorkspaceMeta('Demo', 'D:/Demo');
  kernel.ctx.projectScaffold!.openPanel();
  render(<ProjectScaffoldPanel ctx={kernel.ctx} />);
  fireEvent.click(screen.getByText('新增 TraceDraw 草稿'));
  fireEvent.click(screen.getByText('输出设置'));
  expect(screen.getByLabelText('后台保存到项目（.tdraw）')).toBeChecked();
  fireEvent.click(screen.getByLabelText('后台保存到项目（.tdraw）'));
  expect(screen.getByLabelText('目标目录')).toBeDisabled();
  expect(screen.getByLabelText('宽度mm')).toHaveValue(420);
  fireEvent.change(screen.getByLabelText('输出文件名'), { target: { value: '背景板' } });
  fireEvent.click(screen.getByText('新增 CDR / PSD'));
  const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (_, input) => {
    const { rows } = input as TraceDrawBatchGenerateRequest;
    if (switchProject) kernel.state.setWorkspaceMeta('Other', 'D:/Other');
    return {
      createdDirs: [], succeeded: 1, failed: 1,
      results: rows.map((row, i) => ({
        rowId: row.id, ok: i === 0, outputPath: null, previewPath: null, error: i ? '失败' : null,
      })),
    };
  });
  fireEvent.click(screen.getByText('一键批量生成'));
  await screen.findByText(/^TraceDraw · 已新建草稿$/);
  expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE, expect.objectContaining({
    projectRoot: 'D:/Demo',
    rows: [expect.objectContaining({ outputFormat: 'tracedraw', templatePath: null, widthMm: 420 }),
      expect.objectContaining({ outputFormat: 'cdr' })],
  }));
  expect(kernel.state.getState().intelligence?.plannedMaterials)
    .toEqual(switchProject ? undefined : ['背景板']);
});

it('uses the selected archive group and fills project values for a pasted TraceDraw batch', async () => {
  const kernel = createKernel();
  kernel.bridge.setMockHandler('public-archive:load', () => ({
    filePath: 'D:/Archive/public-archive.json',
    store: { version: 2, storageDir: 'D:/Archive', updatedAt: '2026-12-30', entries: [{
      id: 'native', kind: 'template', title: '展板', sourcePath: 'D:/Archive/展板.tdraw',
      category: '', tags: [], createdAt: '', updatedAt: '',
      templateSlots: [
        { kind: 'frame', key: 'TPL_A', label: 'A', layerName: 'TPL_A', pageIndex: 1, defaultValue: '' },
        { kind: 'text', key: '主标题', label: '主标题', layerName: 'TPL_A', pageIndex: 1, defaultValue: '' },
        { kind: 'text', key: '短句', label: '短句', layerName: 'TPL_B', pageIndex: 2, defaultValue: '' },
      ],
    }] satisfies PublicArchiveEntry[] },
  }));
  for (const plugin of [featurePublicArchivePlugin, featureProjectScaffoldPlugin]) {
    kernel.registerPlugin(plugin);
    await kernel.enablePlugin(plugin.manifest.id);
  }
  await kernel.ctx.publicArchive!.reload();
  kernel.state.setWorkspaceMeta('展会', 'D:/Demo');
  kernel.ctx.projectScaffold!.openPanel();
  render(<ProjectScaffoldPanel ctx={kernel.ctx} />);
  fireEvent.click(screen.getByRole('button',{name:'普通画稿'}));
  expect(screen.queryByRole('option', { name: '展板' })).toBeNull();
  fireEvent.click(screen.getByText('新增 TraceDraw 草稿'));
  fireEvent.click(screen.getByText('输出设置'));
  expect(screen.getByLabelText('后台保存到项目（.tdraw）')).toBeChecked();
  expect(screen.getByLabelText('目标目录')).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'图文海报'}));
  expect(screen.getAllByLabelText('主图 素材选择')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button',{name:'档案母版'}));
  fireEvent.change(screen.getByLabelText('TraceDraw 母版'), { target: { value: '["native","TPL_A"]' } });
  expect(screen.queryByLabelText('短句')).toBeNull();
  expect(screen.getByLabelText('主标题')).toBeVisible();
  fireEvent.click(screen.getByText('粘贴清单导入'));
  fireEvent.change(screen.getByLabelText('粘贴物料清单'), { target: { value: '入口,420x297,欢迎\n出口,300x200,再见' } });
  fireEvent.click(screen.getByText('导入清单'));
  expect(screen.getByLabelText('合并为单页拼版')).toBeChecked();
  const invoke = vi.spyOn(kernel.bridge, 'invoke').mockResolvedValue({
    createdDirs: [], succeeded: 2, failed: 0, results: [],
  });
  fireEvent.click(screen.getByRole('button',{name:'一键批量生成'}));
  await screen.findByText(/生成完成/);
  expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE, expect.objectContaining({
    grid: { columns: 2, gapX: 5, gapY: 5, margin: 10 },
    rows: [
      expect.objectContaining({ saveToProject: true, templatePath: 'D:/Archive/展板.tdraw', groupName: 'TPL_A',
        values: expect.objectContaining({ 主标题: '欢迎', 项目名称: '展会', 序号: '01' }) }),
      expect.objectContaining({ outputName: '出口', values: expect.objectContaining({ 序号: '02' }) }),
    ],
  }));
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

it('keeps editing local, previews only on demand and invalidates a stale response', async () => {
  const kernel = createKernel();
  kernel.registerPlugin(featureProjectScaffoldPlugin); await kernel.enablePlugin(featureProjectScaffoldPlugin.manifest.id);
  kernel.state.setWorkspaceMeta('展会','D:/Demo');
  render(<ProjectScaffoldPanel ctx={kernel.ctx} embedded/>);
  fireEvent.click(screen.getByText('新增 TraceDraw 草稿'));
  const middle = within(screen.getByRole('region',{name:'版式预览'}));
  const right = within(screen.getByRole('region',{name:'当前物料设置'}));
  const invoke = vi.spyOn(kernel.bridge,'invoke');
  fireEvent.click(middle.getByLabelText('编辑主标题'));
  expect(right.getByLabelText('主标题')).toHaveFocus();
  fireEvent.change(right.getByLabelText('主标题'),{target:{value:'开幕式'}});
  expect(middle.getByText('开幕式')).toBeVisible();
  fireEvent.click(right.getByLabelText('几何配图'));
  expect(middle.getByLabelText('几何配图')).toBeVisible();
  expect(invoke).not.toHaveBeenCalled();
  let finish!: (value:string) => void;
  invoke.mockImplementationOnce(() => new Promise<string>(resolve => {finish=resolve;}));
  fireEvent.click(middle.getByRole('button',{name:'实际预览'}));
  expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT, {
    rows:[expect.objectContaining({layout:'poster',values:expect.objectContaining({主标题:'开幕式',几何配图:true})})],grid:undefined,
  });
  fireEvent.click(middle.getByRole('button',{name:'快速文字'}));
  expect(right.queryByLabelText('主图 素材选择')).toBeNull();
  finish('data:image/png;base64,stale'); await waitFor(() => expect(middle.queryByRole('img',{name:'TraceDraw 实际预览'})).toBeNull());
  invoke.mockResolvedValueOnce('data:image/png;base64,Zm9v');
  fireEvent.click(middle.getByRole('button',{name:'实际预览'}));
  const proof = await middle.findByRole('img',{name:'TraceDraw 实际预览'}) as HTMLImageElement;
  expect(proof).toHaveAttribute('src','data:image/png;base64,Zm9v');
  Object.defineProperties(proof,{ naturalWidth:{value:800}, naturalHeight:{value:1600} });
  fireEvent.load(proof);
  expect(proof.style.width).toBe('min(88cqw, 41cqh)');
  fireEvent.click(middle.getByRole('button',{name:'放大预览'}));
  expect(proof.style.width).toBe('min(110cqw, 51.25cqh)');
  fireEvent.click(middle.getByRole('button',{name:'适应画布'}));
  expect(proof.style.width).toBe('min(88cqw, 41cqh)');
  fireEvent.click(middle.getByRole('button',{name:'缩小预览'}));
  expect(proof.style.width).toBe('min(66cqw, 30.75cqh)');
  expect(kernel.state.getState().intelligence?.plannedMaterials).toBeUndefined();
  expect(invoke.mock.calls.every(([cmd]) => cmd === IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT)).toBe(true);
});
it('keeps edits per material across selection, duplication, removal and empty state', async () => {
  const kernel=createKernel(); kernel.registerPlugin(featureProjectScaffoldPlugin);
  await kernel.enablePlugin(featureProjectScaffoldPlugin.manifest.id);
  render(<ProjectScaffoldPanel ctx={kernel.ctx} embedded/>);
  fireEvent.change(screen.getByLabelText('输出文件名'),{target:{value:'展板'}});
  fireEvent.click(screen.getByText('新增 TraceDraw 草稿'));
  fireEvent.change(screen.getByLabelText('输出文件名'),{target:{value:'海报'}});
  fireEvent.click(screen.getByRole('button',{name:'选择物料 1：展板'}));
  expect(screen.getByLabelText('输出格式')).toHaveValue('cdr');
  expect(screen.queryByRole('group',{name:'TraceDraw 版式'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'复制物料 展板'}));
  fireEvent.change(screen.getByLabelText('输出文件名'),{target:{value:'副本'}});
  fireEvent.click(screen.getByRole('button',{name:'删除物料 副本'}));
  expect(screen.getByLabelText('输出文件名')).toHaveValue('海报');
  fireEvent.click(screen.getByRole('button',{name:'删除物料 海报'}));
  fireEvent.click(screen.getByRole('button',{name:'删除物料 展板'}));
  expect(screen.getByText('尚无物料')).toBeVisible();
  expect(screen.getByRole('button',{name:'一键批量生成'})).toBeDisabled();
});
