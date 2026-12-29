import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { TaskPanel } from '@core/shell/TaskPanel';
import { IPC_COMMANDS } from '@shared/protocol';

afterEach(() => {
  cleanup();
});

describe('TaskService and TaskPanel', () => {
  it('copies full diagnostics for one task or the filtered list', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    const id = kernel.tasks.startTask({ category: 'copy', title: '文件 A', total: 8, completed: 2 });
    kernel.tasks.failTask(id, '拒绝访问', '/files/a.png');
    kernel.tasks.startTask({ category: 'move', title: '文件 B' });
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let value = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { value = text; } },
    });
    try {
      const view = render(createElement(TaskPanel, { tasks: kernel.tasks }));
      fireEvent.click(view.getByLabelText('复制任务详情 文件 A'));
      await view.findByText('已复制 1 条任务详情');
      expect(JSON.parse(value).tasks).toMatchObject([{
        id, error: '拒绝访问', detail: '/files/a.png', progressPercent: 25,
        completed: 2, total: 8, status: 'failed', elapsedMs: expect.any(Number),
      }]);
      fireEvent.click(view.getByText('复制列表'));
      await view.findByText('已复制 2 条任务详情');
      expect(JSON.parse(value).tasks).toHaveLength(2);
      fireEvent.click(view.getByRole('button', { name: '进行中' }));
      fireEvent.click(view.getByText('复制列表'));
      await view.findByText('已复制 1 条任务详情');
      expect(JSON.parse(value).tasks).toMatchObject([{ title: '文件 B', progressPercent: null }]);
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
      kernel.dispose();
    }
  });

  it('tracks manual task lifecycle and clears only finished history', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const copyId = kernel.tasks.startTask({
      category: 'copy',
      title: '复制文件 · hero.png',
      total: 2,
      completed: 0,
    });
    kernel.tasks.incrementTask(copyId, 1, '1/2');
    expect(kernel.tasks.getSnapshot()[0]).toMatchObject({
      id: copyId,
      category: 'copy',
      status: 'running',
      completed: 1,
      total: 2,
    });
    kernel.tasks.completeTask(copyId, '已创建 2 个副本');
    expect(kernel.tasks.getSnapshot()[0]?.status).toBe('completed');

    const moveId = kernel.tasks.startTask({
      category: 'move',
      title: '移动文件 · plan.dwg',
      total: 1,
      completed: 0,
    });
    kernel.tasks.failTask(moveId, '目标目录无写入权限');
    expect(kernel.tasks.getSnapshot()[0]).toMatchObject({
      status: 'failed',
      error: '目标目录无写入权限',
    });

    const activeId = kernel.tasks.startTask({
      category: 'folder',
      title: '加载文件夹 · 素材库',
      total: 1,
      completed: 0,
    });

    kernel.tasks.clearHistory();
    expect(kernel.tasks.getSnapshot().map((t) => t.id)).toEqual([activeId]);

    kernel.dispose();
  });

  it('auto-tracks folder scan events and thumbnail batch progress', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    kernel.ctx.emit('fs:chunk-ready', {
      taskId: 'scan-1',
      rootPath: '/photos/summer',
      entries: [],
      totalIndexed: 42,
      windowTruncated: false,
    });
    expect(kernel.tasks.getSnapshot()[0]).toMatchObject({
      id: 'scan-1',
      category: 'folder',
      status: 'running',
      completed: 42,
    });

    kernel.ctx.emit('fs:scan-complete', {
      taskId: 'scan-1',
      rootPath: '/photos/summer',
      totalIndexed: 100,
      emittedCount: 100,
      elapsedMs: 250,
      cancelled: false,
    });
    expect(kernel.tasks.getSnapshot()[0]).toMatchObject({
      id: 'scan-1',
      status: 'completed',
      completed: 100,
      total: 100,
    });

    const thumbId = kernel.tasks.registerThumbnailBatch(['img-1', 'img-2', 'img-3'], '素材库');
    kernel.ctx.emit('thumb:batch-ready', {
      generation: 1,
      items: [
        { id: 'img-1', lodLevel: 'lod1', cachePath: '/cache/1.png', assetUrl: null },
      ],
    });
    let thumbTask = kernel.tasks.getSnapshot().find((t) => t.id === thumbId);
    expect(thumbTask).toMatchObject({ status: 'running', completed: 1, total: 3 });

    kernel.ctx.emit('thumb:batch-ready', {
      generation: 1,
      items: [
        { id: 'img-2', lodLevel: 'lod1', cachePath: '/cache/2.png', assetUrl: null },
        { id: 'img-3', lodLevel: 'lod1', cachePath: '/cache/3.png', assetUrl: null },
      ],
    });
    thumbTask = kernel.tasks.getSnapshot().find((t) => t.id === thumbId);
    expect(thumbTask).toMatchObject({ status: 'completed', completed: 3, total: 3 });

    kernel.dispose();
  });

  it('renders TaskPanel with filters, progress bars, and clear history action', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const { container, getByRole, queryByText } = render(
      createElement(TaskPanel, { tasks: kernel.tasks }),
    );
    expect(container.querySelector('[data-testid="task-panel"]')).not.toBeNull();
    expect(container.textContent).toContain('暂无任务记录');

    act(() => {
      const copyId = kernel.tasks.startTask({
        category: 'copy',
        title: '复制文件 · a.png',
        total: 1,
      });
      kernel.tasks.completeTask(copyId);
      kernel.tasks.registerThumbnailBatch(['t1', 't2'], '图库');
    });

    expect(container.querySelector('[data-testid="task-running-count"]')?.textContent).toBe('1');
    expect(queryByText('复制文件 · a.png')).not.toBeNull();
    expect(queryByText('生成缩略图 · 图库')).not.toBeNull();

    // Filter to 缩略图 only.
    fireEvent.click(getByRole('button', { name: '缩略图' }));
    expect(queryByText('生成缩略图 · 图库')).not.toBeNull();
    expect(queryByText('复制文件 · a.png')).toBeNull();

    // Filter back to 全部 and clear history; running thumbnail task stays.
    fireEvent.click(getByRole('button', { name: '全部' }));
    fireEvent.click(getByRole('button', { name: '清空历史任务' }));
    expect(queryByText('复制文件 · a.png')).toBeNull();
    expect(queryByText('生成缩略图 · 图库')).not.toBeNull();

    kernel.dispose();
  });

  it('records copy tasks when duplicating items through StateService', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    kernel.state.enqueueUpserts([
      {
        id: 'file-1',
        kind: 'file',
        title: 'brief.pdf',
        sourcePath: '/tmp/brief.pdf',
        archiveSource: null,
        mimeType: 'application/pdf',
        position: { x: 0, y: 0 },
        size: { width: 180, height: 100 },
        rotation: 0,
        zIndex: 0,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {},
      },
    ]);
    kernel.state.flush();

    kernel.ctx.emit('intent:duplicate-items', { ids: ['file-1'] });

    const copyTask = kernel.tasks.getSnapshot().find((t) => t.category === 'copy');
    expect(copyTask).toBeDefined();
    expect(copyTask?.status).toBe('completed');
    expect(copyTask?.title).toContain('brief.pdf');

    kernel.dispose();
  });

  it('keeps IPC_COMMANDS.THUMB_REQUEST_BATCH callable without generation override', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    let capturedGeneration: number | undefined = 999;
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, (req) => {
      capturedGeneration = req.generation;
      return { queued: req.items.length };
    });

    const res = await kernel.bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
      items: [
        {
          id: 'img-1',
          sourcePath: '/photos/a.png',
          archiveSource: null,
          mtimeMs: 1,
          targetLod: 'lod1',
        },
      ],
    });
    expect(res.queued).toBe(1);
    expect(capturedGeneration).toBeUndefined();

    kernel.dispose();
  });
});
