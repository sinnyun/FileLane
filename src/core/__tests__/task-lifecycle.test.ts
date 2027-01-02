import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { TaskPanel } from '@core/shell/TaskPanel';

afterEach(cleanup);

it('keeps cancellation requested distinct from terminal state and releases handlers', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    const tasks = kernel.tasks;
    const id = tasks.startTask({ category: 'copy', title: '复制测试', total: 2, completed: 1 });
    let cancellation!: (result: boolean) => void;
    const cancel = vi.fn(() => new Promise<boolean>(resolve => { cancellation = resolve; }));
    tasks.setCancelHandler(id, cancel);
    const view = render(createElement(TaskPanel, { tasks }));
    fireEvent.click(view.getByRole('button', { name: '取消' }));
    fireEvent.click(view.getByRole('button', { name: '已请求取消' }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(view.getByRole('button', { name: '已请求取消' })).toHaveProperty('disabled', true);
    expect(tasks.getSnapshot()[0]).toMatchObject({ status: 'running', cancelRequested: true, finishedAt: null });
    await act(async () => cancellation(false));
    expect(view.getByRole('button', { name: '取消' })).toHaveProperty('disabled', false);
    expect(tasks.getSnapshot()[0]).toMatchObject({ status: 'running', cancelRequested: false });
    fireEvent.click(view.getByRole('button', { name: '取消' }));
    await act(async () => cancellation(true));
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(tasks.getSnapshot()[0]).toMatchObject({ status: 'running', cancelRequested: true });
    act(() => tasks.cancelTask(id, '执行器确认取消'));
    expect(tasks.getSnapshot()[0]).toMatchObject({ status: 'cancelled', cancelRequested: false, completed: 1 });
    expect(tasks.getCancelHandler(id)).toBeUndefined();
    expect(view.queryByRole('button', { name: '已请求取消' })).toBeNull();
    const terminal = tasks.getSnapshot();
    act(() => {
      tasks.updateTask(id, { completed: 2, status: 'running' });
      tasks.incrementTask(id, 1);
      tasks.failTask(id, '迟到失败');
      tasks.completeTask(id, '迟到成功');
    });
    expect(tasks.getSnapshot()).toBe(terminal);
    tasks.setCancelHandler(id, cancel);
    expect(tasks.getCancelHandler(id)).toBeUndefined();
  } finally { kernel.dispose(); }
});

it('keeps a cancelled directory scan terminal even after late completion/progress; honours actual cancellation count', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    const taskId = 'scan-identity-1', rootPath = 'D:/fixture';
    kernel.ctx.emit('fs:chunk-ready', { taskId, rootPath, entries: [], totalIndexed: 1, windowTruncated: false });
    kernel.ctx.emit('fs:scan-complete', { taskId, rootPath, totalIndexed: 3, emittedCount: 1, elapsedMs: 5, cancelled: true });
    const terminal = kernel.tasks.getSnapshot();
    expect(terminal).toHaveLength(1);
    expect(terminal[0]).toMatchObject({ id: taskId, status: 'cancelled', total: 0, completed: 3 });
    kernel.ctx.emit('fs:chunk-ready', { taskId, rootPath, entries: [], totalIndexed: 4, windowTruncated: false });
    kernel.ctx.emit('fs:scan-complete', { taskId, rootPath, totalIndexed: 8, emittedCount: 8, elapsedMs: 10, cancelled: false });
    expect(kernel.tasks.getSnapshot()).toBe(terminal);
  } finally { kernel.dispose(); }
});

it('does not report re-owned thumbnail entries as generated or leave earlier batches running', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    const tasks = kernel.tasks;
    const ready = (...ids: string[]) => kernel.ctx.emit('thumb:batch-ready', {
      generation: 1, items: ids.map(id => ({ id, lodLevel: 'lod1' as const, cachePath: '/cache/'+id+'.png', assetUrl: null })),
    });
    const a = tasks.registerThumbnailBatch(['a', 'b', 'c']);
    ready('a');
    const b = tasks.registerThumbnailBatch(['b']);
    expect(tasks.getSnapshot().find(task => task.id === a)).toMatchObject({ status: 'running', completed: 1, total: 3 });
    ready('b');
    ready('c', 'c');
    expect(tasks.getSnapshot().find(task => task.id === a)).toMatchObject({ status: 'cancelled', completed: 2, total: 3 });
    expect(tasks.getSnapshot().find(task => task.id === b)).toMatchObject({ status: 'completed', completed: 1, total: 1 });
    const c = tasks.registerThumbnailBatch(['d']);
    const d = tasks.registerThumbnailBatch(['d']);
    expect(tasks.getSnapshot().find(task => task.id === c)).toMatchObject({ status: 'cancelled', completed: 0 });
    ready('d');
    expect(tasks.getSnapshot().find(task => task.id === d)).toMatchObject({ status: 'completed', completed: 1 });
    expect(tasks.getSnapshot().filter(task => task.status === 'running')).toHaveLength(0);
  } finally { kernel.dispose(); }
});
