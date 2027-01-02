import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { TaskPanel } from '@core/shell/TaskPanel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionRecord, ExtensionToolResult } from '@shared/extensionHost';
import { featureExtensionHost } from '../index';
import { ToolReportPanel } from '../components/ToolReportPanel';

const record = (enabled = true): ExtensionRecord => ({
  manifest: { schemaVersion: 1, id: 'test.tool', name: '示例扩展', version: '1.0.0',
    worker: { entry: 'worker.exe', protocolVersion: 2 },
    capabilities: [{ kind: 'tool', id: 'calculate', label: '计算', extensions: ['txt'] }] },
  enabled, active: enabled,
});
const target = [{ path: 'D:/fixtures/a.txt', name: 'a.txt' }];
const result: ExtensionToolResult = { extensionId: 'test.tool', capabilityId: 'calculate', label: '计算', report: { fields: [] } };
afterEach(cleanup);

it('uses one shared task record; closing asks cancellation without pretending that execution stopped', async () => {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureExtensionHost);
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({ extensions: [record()] }));
  const pending: Array<{ resolve: (value: ExtensionToolResult) => void; reject: (error: unknown) => void; requestId: string }> = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, req => new Promise((resolve, reject) => pending.push({ resolve, reject, requestId: req.requestId! })));
  const cancel = vi.fn(() => ({ cancelled: true }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, cancel);
  await kernel.boot({ loadConfig: false });
  try {
    const host = kernel.ctx.extensionHost!;
    await waitFor(() => expect(kernel.ui.getSnapshot().fileTools).toHaveLength(1));
    const tool = kernel.ui.getSnapshot().fileTools[0]!;
    const view = render(<><TaskPanel tasks={kernel.tasks}/><ToolReportPanel ctx={kernel.ctx}/></>);
    act(() => { tool.run(target); tool.run(target); });
    expect(pending).toHaveLength(1);
    expect(kernel.tasks.getSnapshot()).toHaveLength(1);
    expect(view.getByText('扩展工具 · 计算')).toBeTruthy();
    fireEvent.click(view.getByRole('button',{ name: '取消任务' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(kernel.tasks.getSnapshot()[0]).toMatchObject({ status: 'running', cancelRequested: true });
    expect(view.getByRole('button',{ name: '已请求取消，等待结束' })).toHaveProperty('disabled', true);
    act(() => { host.toolRunner.close(); tool.run(target); });
    expect(host.toolRunner.getSnapshot()).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(1);
    await act(async () => pending[0]!.reject(new Error('任务已取消')));
    await waitFor(() => expect(kernel.tasks.getSnapshot()[0]).toMatchObject({ status:'cancelled', cancelRequested: false }));
    expect(kernel.tasks.getCancelHandler(kernel.tasks.getSnapshot()[0]!.id)).toBeUndefined();
    expect(host.toolRunner.getSnapshot()).toBeNull();
    act(() => tool.run(target));
    expect(pending).toHaveLength(2);
    await act(async () => pending[1]!.resolve(result));
    await waitFor(() => expect(kernel.tasks.getSnapshot()[0]?.status).toBe('completed'));
    expect(kernel.tasks.getSnapshot().map(row => row.status)).toEqual(['completed', 'cancelled']);
    expect(host.toolRunner.getSnapshot()?.status).toBe('complete');
  } finally { kernel.dispose(); }
});

it('retains actual success if cancellation arrived too late and ignores an old owner result after disable', async () => {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureExtensionHost);
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({ extensions: [record()] }));
  let finish!: (result: ExtensionToolResult) => void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, () => new Promise(resolve => { finish = resolve; }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, () => ({ cancelled: false }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, ({ enabled }) => record(enabled));
  await kernel.boot({ loadConfig: false });
  try {
    const host = kernel.ctx.extensionHost!;
    await waitFor(() => expect(kernel.ui.getSnapshot().fileTools).toHaveLength(1));
    const tool = kernel.ui.getSnapshot().fileTools[0]!;
    tool.run(target);
    host.toolRunner.cancel();
    await waitFor(() => expect(kernel.tasks.getSnapshot()[0]?.cancelRequested).toBe(false));
    expect(kernel.tasks.getSnapshot()[0]?.status).toBe('running');
    await host.setEnabled('test.tool', false);
    await waitFor(() => expect(host.toolRunner.getSnapshot()).toBeNull());
    // Successful response from an already-finished IPC may race with cancellation:
    // history records that real result but the old report never reappears.
    finish(result);
    await waitFor(() => expect(kernel.tasks.getSnapshot()[0]?.status).toBe('completed'));
    expect(host.toolRunner.getSnapshot()).toBeNull();
    expect(kernel.ui.getSnapshot().fileTools).toHaveLength(0);
  } finally { kernel.dispose(); }
});

it('parent disable and restart leave one task per actual request and never re-open the old report', async () => {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureExtensionHost);
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({ extensions: [record()] }));
  const pending: Array<{ resolve: (value: ExtensionToolResult) => void; reject: (error: unknown) => void }> = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, () => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const cancel = vi.fn(() => ({cancelled:true}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, cancel);
  await kernel.boot({loadConfig:false});
  try {
    await waitFor(() => expect(kernel.ui.getSnapshot().fileTools).toHaveLength(1));
    const old = kernel.ctx.extensionHost!;
    kernel.ui.getSnapshot().fileTools[0]!.run(target);
    await kernel.disablePlugin('feature-extension-host');
    expect(kernel.ui.getSnapshot().fileTools).toHaveLength(0);
    expect(old.toolRunner.getSnapshot()).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    await kernel.enablePlugin('feature-extension-host');
    await waitFor(() => expect(kernel.ui.getSnapshot().fileTools).toHaveLength(1));
    const next = kernel.ctx.extensionHost!;
    expect(next).not.toBe(old);
    kernel.ui.getSnapshot().fileTools[0]!.run(target);
    pending[0]!.reject(new Error('任务已取消'));
    await waitFor(() => expect(kernel.tasks.getSnapshot().map(row=>row.status)).toEqual(['running','cancelled']));
    expect(next.toolRunner.getSnapshot()?.status).toBe('running');
    expect(old.toolRunner.getSnapshot()).toBeNull();
    pending[1]!.resolve(result);
    await waitFor(() => expect(kernel.tasks.getSnapshot().map(row=>row.status)).toEqual(['completed','cancelled']));
    expect(next.toolRunner.getSnapshot()?.status).toBe('complete');
  } finally {kernel.dispose();}
});
