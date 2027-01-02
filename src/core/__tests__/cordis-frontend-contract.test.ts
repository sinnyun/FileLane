import { createElement } from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { PluginManagerModal } from '../shell/PluginManagerModal';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '../kernel';
import { IPC_COMMANDS, IPC_EVENTS, type IpcEventMap } from '@shared/protocol';

// Only the window transport is simulated; use the same bridge setup, kernel and
// Cordis subscriptions as App.tsx. Do not call private dispatchPushEvent directly.
type Callback = (message: { payload: unknown }) => void;
const native = vi.hoisted(() => ({ listen: vi.fn<(name: string, cb: Callback) => Promise<() => void>>() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
const callbacks = new Set<Callback>();
let kernel: FrontendKernel | undefined;

const examples = {
  'fs:chunk-ready': { taskId: 'scan', rootPath: 'X:/', entries: [], totalIndexed: 0, windowTruncated: false },
  'fs:scan-complete': { taskId: 'scan', rootPath: 'X:/', totalIndexed: 0, emittedCount: 0, elapsedMs: 1, cancelled: false },
  'fs:items-changed': { rootPath: 'X:/', changes: [], rescanRequired: true },
  'thumb:batch-ready': { generation: 1, items: [] },
  'quicklook:target-changed': { item: null },
  'intel:snapshot-ready': { rootPath: 'X:/', snapshot: { rootPath: 'X:/', analyzedAtMs: 0, totalFiles: 0,
    visibleFilesAfterFold: 0, files: [], edges: [], materials: [], folderFolds: [], directoryPairs: [], staleAlerts: [] } },
  'library:progress': { message: 'probe', snapshot: {} },
  'apps:progress': { appId: 'probe', message: 'probe' },
  'tracedraw:progress': { message: 'probe' },
  'order:progress': { message: 'probe' },
  'review:progress': { message: 'probe' },
  'asset-vault:scan-progress': { vaultId: 'v', taskId: 'j', sourceId: 's', phase: 'scanning', processed: 0 },
  'asset-vault:entries-changed': { vaultId: 'v', reason: 'scan' },
  'asset-vault:vault-switched': { vaultId: 'v', vaultName: 'v', vaultDir: 'X:/v' },
  'asset-vault:ai-progress': { vaultId: 'v', runId: 'r', mode: 'test', phase: 'running',
    processed: 0, total: 1, succeeded: 0, failed: 0, skipped: 0 },
} satisfies IpcEventMap;

function setUp() {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  native.listen.mockImplementation(async (name, cb) => {
    expect(name).toBe('ipc:push');
    callbacks.add(cb);
    return () => { callbacks.delete(cb); };
  });
  return kernel = new FrontendKernel();
}
function send(envelope: unknown) { for (const cb of callbacks) cb({ payload: envelope }); }
afterEach(async () => {
  cleanup();
  kernel?.dispose();
  kernel = undefined;
  await Promise.resolve();
  callbacks.clear();
  native.listen.mockReset();
  vi.unstubAllGlobals();
});

for (const event of Object.values(IPC_EVENTS)) {
  it('relays native ' + event + ' once with its original payload and stops on unsubscribe', async () => {
    const host = setUp();
    await host.boot({ loadConfig: false });
    const hit = vi.fn();
    const unsubscribe = host.ctx.on(event, hit);
    const payload = examples[event];
    send({ event, payload });
    expect(hit).toHaveBeenCalledTimes(1);
    expect(hit.mock.calls[0]?.[0]).toBe(payload);
    unsubscribe();
    send({ event, payload });
    expect(hit).toHaveBeenCalledTimes(1);
  });
}

it('does not route malformed pushes, unknown names or frontend-only events', async () => {
  const host = setUp();
  await host.boot({ loadConfig: false });
  const internal = vi.fn();
  const progress = vi.fn();
  host.ctx.on('workspace:switched', internal);
  host.ctx.on('library:progress', progress);
  send(null);
  send({ event: 42, payload: {} });
  send({ event: 'unknown:native-event', payload: {} });
  send({ event: 'workspace:switched', payload: { workspaceId: 'wrong-origin' } });
  send({ event: 'library:progress' });
  send({ event: 'library:progress', payload: null });
  send({ event: 'library:progress', payload: 'malformed' });
  send({ event: 'library:progress', payload: [] });
  expect(internal).not.toHaveBeenCalled();
  expect(progress).not.toHaveBeenCalled();
});

it('disposes a late startup subscription without disconnecting the replacement root', async () => {
  const host = setUp();
  let release!: () => void;
  let staleCallback!: Callback;
  const gate = new Promise<void>(resolve => { release = resolve; });
  native.listen.mockImplementationOnce(async (_name, cb) => {
    staleCallback = cb;
    callbacks.add(cb);
    await gate;
    return () => { callbacks.delete(cb); };
  });
  const stale = host.boot({ loadConfig: false });
  const early = vi.fn();
  const disposeEarly = host.ctx.on('library:progress', early);
  staleCallback({ payload: { event: 'library:progress', payload: examples['library:progress'] } });
  expect(early).not.toHaveBeenCalled();
  disposeEarly();
  host.dispose();
  await host.boot({ loadConfig: false });
  const hit = vi.fn();
  host.ctx.on('library:progress', hit);
  const envelope = { event: 'library:progress', payload: examples['library:progress'] };

  // The transport may still have both callbacks until the old registration
  // returns. Only one is the current owner; this must not double-dispatch.
  expect(callbacks.size).toBe(2);
  send(envelope);
  expect(hit).toHaveBeenCalledTimes(1);

  release();
  await stale;
  expect(callbacks.size).toBe(1);
  staleCallback({ payload: envelope });
  expect(hit).toHaveBeenCalledTimes(1);
  send(envelope);
  expect(hit).toHaveBeenCalledTimes(2);

  const currentCallback = [...callbacks][0];
  host.dispose();
  expect(callbacks.size).toBe(0);
  // A previously queued transport callback cannot re-emit after disposal.
  currentCallback({ payload: envelope });
  expect(hit).toHaveBeenCalledTimes(2);
});

// Uses the app's existing web bridge persistence model, not a user's real file.
// Native ownership is cross-checked in host.rs / kernel.rs in the audit.
it('retains an intervening backend preference across a subsequent frontend toggle', async () => {
  const host = kernel = new FrontendKernel();
  host.registerPlugin({ manifest: { id: 'feature-probe', name: 'probe', category: 'feature', version: '1', description: '' },
    inject: {}, apply() {} });
  await host.bridge.invoke(IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, { pluginId: 'worker-probe', enabled: true });
  await host.boot();
  const manager = render(createElement(PluginManagerModal, { kernel: host, open: true, embedded: true, onClose() {} }));
  await manager.findByText('worker-probe');
  const frontend = within(manager.getByRole('heading', { name: /前端插件/ }).closest('section')!).getByRole('checkbox');
  const backend = within(manager.getByRole('heading', { name: '后端插件' }).closest('section')!).getByRole('checkbox');
  expect(backend).toBeChecked();
  fireEvent.click(backend);
  await waitFor(() => expect(backend).not.toBeChecked());
  expect((await host.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined)).backend['worker-probe']).toEqual({ enabled: false });
  fireEvent.click(frontend);
  await waitFor(() => expect(frontend).not.toBeChecked());
  const saved = await host.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined);
  expect(saved.backend['worker-probe']).toEqual({ enabled: false });
  expect(saved.frontend['feature-probe']).toEqual({ enabled: false });
});
