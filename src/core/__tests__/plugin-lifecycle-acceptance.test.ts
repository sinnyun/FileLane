import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { toolSelection } from '@core/file-tools/fileExtensionActions';
import { IPC_COMMANDS as IPC, type IpcCommandMap } from '@shared/protocol';
import type { ExtensionRecord, ExtensionToolResult } from '@shared/extensionHost';
import extensionHost from '@plugins/feature-extension-host';

type PushListener = (message: { payload: unknown }) => void;
const transport = vi.hoisted(() => ({
  listen: vi.fn<(name: string, callback: PushListener) => Promise<() => void>>(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: transport.listen }));

const callbacks = new Set<PushListener>();
let kernel: FrontendKernel | undefined;
afterEach(async () => {
  kernel?.dispose();
  kernel = undefined;
  await Promise.resolve();
  callbacks.clear();
  transport.listen.mockReset();
  vi.unstubAllGlobals();
});

const HOST_ID = 'feature-extension-host';
const PACKAGE_COUNT = 16;
const CYCLES = 12;
const records = Array.from({ length: PACKAGE_COUNT }, (_, index): ExtensionRecord => {
  const id = 'bench.package-' + String(index).padStart(2, '0');
  return {
    manifest: {
      schemaVersion: 1, id, name: id, version: '1.0.0',
      worker: { entry: 'worker.exe', protocolVersion: 4 },
      capabilities: [
        { kind: 'thumbnail', extensions: ['flbench'] },
        { kind: 'preview', previewMode: 'mesh', extensions: ['flbench'] },
        { kind: 'tool', id: 'inspect', label: 'Read-only probe', extensions: ['flbench'] },
        { kind: 'inspector', id: 'details', label: 'Probe metadata', extensions: ['flbench'] },
      ],
    }, enabled: true, active: true,
  };
});

function createKernel() {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  transport.listen.mockImplementation(async (name, callback) => {
    expect(name).toBe('ipc:push');
    callbacks.add(callback);
    return () => { callbacks.delete(callback); };
  });
  return kernel = new FrontendKernel();
}

function current(host: FrontendKernel) {
  const value = host.ctx.extensionHost;
  if (!value) throw new Error('extension host service not available');
  return value;
}

// Wait on the real observable, not a polling interval that would inflate timing.
async function awaitState<T>(
  get: () => T,
  subscribe: (listener: () => void) => () => void,
  ready: (snapshot: T) => boolean,
) {
  if (ready(get())) return;
  await new Promise<void>((resolve, reject) => {
    let dispose = () => {};
    const timeout = setTimeout(() => {
      dispose();
      reject(Error('Timed out awaiting probe state'));
    }, 2000);
    const check = () => {
      if (!ready(get())) return;
      clearTimeout(timeout);
      dispose();
      resolve();
    };
    dispose = subscribe(check);
    check();
  });
}

function snapshot(host: FrontendKernel) {
  const media = host.ctx.assetMedia;
  const ui = host.ui.getSnapshot();
  return {
    builtinTools: ui.fileTools.filter(item => item.id === 'bench.builtin').length,
    packageTools: ui.fileTools.filter(item => item.id.startsWith('bench.package-')).length,
    inspectors: media.getFileInspectors('flbench').length,
    thumbnails: media.thumbnailProviderKey('flbench').split('|').filter(Boolean).length,
    extensionModals: ui.omniModals.filter(item => item.id.startsWith('extension-host-')).length,
    extensionSettings: ui.settings.filter(item => item.id === HOST_ID).length,
    rootPushSubscriptions: callbacks.size,
  };
}
function expected(activePackages: number, hostEnabled: boolean) {
  return {
    builtinTools: 1,
    packageTools: activePackages,
    inspectors: activePackages,
    thumbnails: activePackages,
    extensionModals: hostEnabled ? 2 : 0,
    extensionSettings: hostEnabled ? 1 : 0,
    rootPushSubscriptions: 1,
  };
}
function summary(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  return {
    n: values.length,
    medianMs: Number(((ordered[Math.floor((ordered.length - 1) / 2)]! + ordered[Math.floor(ordered.length / 2)]!) / 2).toFixed(3)),
    maxMs: Number(ordered.at(-1)!.toFixed(3)),
  };
}
const elapsed = (t: number) => Number((performance.now() - t).toFixed(3));

it('counts actual Cordis contributions and mock transport through idle, first use and twelve host cycles', async () => {
  const host = createKernel();
  let listed = records.map(item => ({ ...item, enabled: false, active: false }));
  const list = vi.fn(() => ({ extensions: structuredClone(listed) }));
  const run = vi.fn((request: IpcCommandMap[typeof IPC.EXTENSION_HOST_RUN_TOOL]['request']): ExtensionToolResult => {
    expect(request.capabilityId).toBe('inspect');
    return {
      extensionId: request.id, capabilityId: 'inspect', label: 'Read-only probe',
      report: { fields: [{ label: 'files', value: request.paths.length }] },
    };
  });
  host.bridge.setMockHandler(IPC.EXTENSION_HOST_LIST, list);
  host.bridge.setMockHandler(IPC.EXTENSION_HOST_RUN_TOOL, run);
  const push = vi.fn();
  const builtinRun = vi.fn();
  host.registerPlugin({
    manifest: { id: 'feature-bench', category: 'feature', name: 'Benchmark fixture', version: '1', description: '' },
    inject: ['ui'],
    apply(ctx) {
      ctx.effect(() => ctx.ui.registerFileTool({
        id: 'bench.builtin', label: 'Read-only probe', extensionName: 'Built-in probe', extensions: ['flbench'],
        run: builtinRun,
      }));
      ctx.effect(() => ctx.on('review:progress', push));
    },
  });
  host.registerPlugin({ ...extensionHost, manifest: { ...extensionHost.manifest, defaultEnabled: false } });

  let t = performance.now();
  await host.boot({ loadConfig: false });
  const hostDisabledBootMs = elapsed(t);
  const disabled = snapshot(host);
  expect(disabled).toEqual(expected(0, false));
  expect(list).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();

  t = performance.now();
  expect(await host.enablePlugin(HOST_ID)).toBe(true);
  let mounted = current(host);
  await awaitState(mounted.getSnapshot, mounted.subscribe, state => state.loaded);
  await host.ctx.events.flush();
  const installedDisabledMs = elapsed(t);
  const installedDisabled = snapshot(host);
  expect(installedDisabled).toEqual(expected(0, true));
  expect(list).toHaveBeenCalledTimes(1);

  listed = records;
  t = performance.now();
  expect(await mounted.refresh()).toBe(true);
  await host.ctx.events.flush();
  const enabledIdleMs = elapsed(t);
  const enabledIdle = snapshot(host);
  expect(enabledIdle).toEqual(expected(PACKAGE_COUNT, true));
  expect(run).not.toHaveBeenCalled();
  const original = host.ctx.assetMedia.resolveFilePreview('flbench');

  const sameRefresh: number[] = [];
  for (let i = 0; i < CYCLES; i++) {
    t = performance.now();
    expect(await mounted.refresh()).toBe(true);
    await host.ctx.events.flush();
    sameRefresh.push(elapsed(t));
    expect(host.ctx.assetMedia.resolveFilePreview('flbench')).toBe(original);
    expect(snapshot(host)).toEqual(enabledIdle);
  }

  const selection = [{ path: 'D:/fixtures/probe.flbench', name: 'probe.flbench', isDir: false, size: 100 }];
  const localTool = host.ui.getSnapshot().fileTools.find(item => item.id === 'bench.builtin')!;
  localTool.run(toolSelection(selection, localTool)!);
  expect(builtinRun).toHaveBeenCalledTimes(1);
  expect(run).not.toHaveBeenCalled();

  const toolTimes: number[] = [];
  const firstTool = host.ui.getSnapshot().fileTools.find(item => item.id === records[0]!.manifest.id + ':inspect')!;
  for (let i = 0; i < 11; i++) {
    t = performance.now();
    firstTool.run(toolSelection(selection, firstTool)!);
    const runner = mounted.toolRunner;
    await awaitState(runner.getSnapshot, runner.subscribe, state => state?.status === 'complete');
    toolTimes.push(elapsed(t));
    expect(runner.getSnapshot()?.report?.fields[0]?.value).toBe(1);
    expect(host.tasks.getCancelHandler(runner.getSnapshot()!.taskId)).toBeUndefined();
    runner.close();
  }
  expect(run).toHaveBeenCalledTimes(11);

  const disableTimes: number[] = [];
  const enableTimes: number[] = [];
  for (let i = 0; i < CYCLES; i++) {
    const stale = mounted;
    const staleTool = host.ui.getSnapshot().fileTools.find(item => item.id === firstTool.id)!;
    t = performance.now();
    expect(await host.disablePlugin(HOST_ID)).toBe(true);
    disableTimes.push(elapsed(t));
    expect(snapshot(host)).toEqual(expected(0, false));
    staleTool.run(toolSelection(selection, staleTool)!);
    expect(await stale.refresh()).toBe(false);

    t = performance.now();
    expect(await host.enablePlugin(HOST_ID)).toBe(true);
    mounted = current(host);
    await awaitState(mounted.getSnapshot, mounted.subscribe, state => state.loaded);
    await host.ctx.events.flush();
    enableTimes.push(elapsed(t));
    expect(mounted).not.toBe(stale);
    expect(snapshot(host)).toEqual(enabledIdle);
    for (const cb of callbacks) cb({ payload: { event: 'review:progress', payload: { message: 'cycle' } } });
  }
  expect(push).toHaveBeenCalledTimes(CYCLES);
  expect(transport.listen).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(2 + CYCLES * 2);
  expect(run).toHaveBeenCalledTimes(11);
  expect(host.tasks.getSnapshot().filter(task => task.status === 'running')).toHaveLength(0);

  host.dispose();
  expect(callbacks.size).toBe(0);
  await Promise.resolve();
  console.log('PLUGIN_LIFECYCLE_METRICS ' + JSON.stringify({
    packageCount: PACKAGE_COUNT, cycles: CYCLES, hostDisabledBootMs, installedDisabledMs, enabledIdleMs,
    disabled, installedDisabled, enabledIdle,
    sameManifestRefresh: summary(sameRefresh), firstToolMs: toolTimes[0], subsequentTool: summary(toolTimes.slice(1)),
    disable: summary(disableTimes), enable: summary(enableTimes),
    nativePushSubscriptionsAfterDispose: callbacks.size, nativeListenCalls: transport.listen.mock.calls.length,
    deliveredPushes: push.mock.calls.length, listIpcCalls: list.mock.calls.length,
    toolIpcCalls: run.mock.calls.length, builtinCalls: builtinRun.mock.calls.length,
  }));
});

it('coalesces sixteen simultaneous viewers and cleans pending requests on owner shutdown', async () => {
  const host = createKernel();
  host.bridge.setMockHandler(IPC.EXTENSION_HOST_LIST, () => ({ extensions: [records[0]!] }));
  let begin!: () => void;
  let fail!: (error: Error) => void;
  const load = vi.fn(() => { begin(); return new Promise<{ path: string | null }>((_resolve, reject) => { fail = reject; }); });
  const cancel = vi.fn(() => ({ cancelled: true }));
  host.bridge.setMockHandler(IPC.EXTENSION_HOST_LOAD_MODEL, load);
  host.bridge.setMockHandler(IPC.EXTENSION_HOST_CANCEL_TASK, cancel);
  host.registerPlugin(extensionHost);
  await host.boot({ loadConfig: false });
  const mounted = current(host);
  await awaitState(mounted.getSnapshot, mounted.subscribe, state => state.loaded);
  const runner = mounted.previewRunner;
  const id = records[0]!.manifest.id;
  const target = { path: 'D:/fixtures/probe.flbench', title: 'probe.flbench', revision: 1 };
  const samples: number[] = [];
  for (let i = 0; i < 4; i++) {
    const invoked = new Promise<void>(resolve => { begin = resolve; });
    const start = performance.now();
    const consumers = Array.from({ length: 16 }, () => runner.acquire(id, '1.0.0', { ...target, revision: i + 1 }));
    expect(new Set(consumers.map(request => request.promise)).size).toBe(1);
    const finished = Promise.allSettled(consumers.map(request => request.promise));
    await invoked;
    samples.push(elapsed(start));
    expect(load).toHaveBeenCalledTimes(i + 1);
    consumers.slice(1).forEach(request => request.release());
    expect(cancel).toHaveBeenCalledTimes(i);
    if (i === 3) {
      await host.disablePlugin(HOST_ID); // parent is the actual contribution owner
    } else {
      consumers[0]!.release();
      // Releasing the final consumer intentionally waits one timer turn.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(cancel).toHaveBeenCalledTimes(i + 1);
    expect((await finished).every(result => result.status === 'rejected')).toBe(true);
    fail(Error('任务已取消')); // settle the simulated IPC after cancellation
    consumers.forEach(request => request.release());
    expect(cancel).toHaveBeenCalledTimes(i + 1);
  }
  expect(host.ctx.assetMedia.resolveInteractiveFilePreview('flbench')).toBeNull();
  expect(transport.listen).toHaveBeenCalledTimes(1);
  host.dispose();
  expect(callbacks.size).toBe(0);
  console.log('PLUGIN_PREVIEW_RESOURCE_METRICS ' + JSON.stringify({
    batches: 4, viewersPerBatch: 16, totalConsumers: 64,
    sharedLoadIpcCalls: load.mock.calls.length, cancelIpcCalls: cancel.mock.calls.length,
    firstSharedSubmission: summary(samples), rootPushSubscriptionsAfterDispose: callbacks.size,
  }));
});
