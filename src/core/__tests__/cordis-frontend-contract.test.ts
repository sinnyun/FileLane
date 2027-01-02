import { createElement } from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { PluginManagerModal } from '../shell/PluginManagerModal';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '../kernel';
import { IPC_COMMANDS, IPC_EVENTS, type IpcEventMap, type IpcEventName } from '@shared/protocol';

// Only the window transport is simulated; use the same bridge setup, kernel and
// Cordis subscriptions as App.tsx. Do not call private dispatchPushEvent directly.
type Callback = (message: { payload: unknown }) => void;
const native = vi.hoisted(() => ({ listen: vi.fn<(name: string, cb: Callback) => Promise<() => void>>() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
const callbacks = new Set<Callback>();
let kernel: FrontendKernel | undefined;
const strict = process.env.FILELANE_STRICT_ARCH_AUDIT === '1';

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

// Open P0 gaps from the audit, NOT passing contracts. New IPC_EVENTS run by
// default. Remove each exemption when fixed; strict mode runs all without skips.
const missing = new Set<IpcEventName>(['tracedraw:progress', 'review:progress', 'order:progress', 'apps:progress']);
for (const event of Object.values(IPC_EVENTS)) {
  it.skipIf(!strict && missing.has(event))('relays native ' + event + ' once with its original payload', async () => {
    const host = setUp();
    await host.boot({ loadConfig: false });
    const hit = vi.fn();
    host.ctx.on(event, hit);
    const payload = examples[event];
    send({ event, payload });
    expect(hit).toHaveBeenCalledTimes(1);
    expect(hit).toHaveBeenCalledWith(payload);
  });
}

it('does not treat a malformed push or frontend-only event as a native command', async () => {
  const host = setUp();
  await host.boot({ loadConfig: false });
  const hit = vi.fn();
  host.ctx.on('workspace:switched', hit);
  send(null); send({ event: 42 }); send({ event: 'workspace:switched', payload: { workspaceId: 'wrong-origin' } });
  expect(hit).not.toHaveBeenCalled();
});

it('disposes a late startup subscription without disconnecting the replacement root', async () => {
  const host = setUp();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  native.listen.mockImplementationOnce(async (_name, cb) => {
    callbacks.add(cb);
    await gate;
    return () => { callbacks.delete(cb); };
  });
  const stale = host.boot({ loadConfig: false });
  host.dispose();
  await host.boot({ loadConfig: false });
  release();
  await stale;
  expect(callbacks.size).toBe(1);
  const hit = vi.fn();
  host.ctx.on('library:progress', hit);
  send({ event: 'library:progress', payload: examples['library:progress'] });
  expect(hit).toHaveBeenCalledTimes(1);
  host.dispose();
  expect(callbacks.size).toBe(0);
});

// Uses the app's existing web bridge persistence model, not a user's real file.
// Native ownership is cross-checked in host.rs / kernel.rs in the audit.
it.skipIf(!strict)('retains an intervening backend preference across a subsequent frontend toggle', async () => {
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
