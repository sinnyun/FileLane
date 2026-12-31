import { afterEach, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS as IPC } from '@shared/protocol';
import type { ExtensionCatalog, ExtensionCatalogEntry, ExtensionRecord } from '@shared/extensionHost';
import hostPlugin from '../index';
import { releaseState } from './repository';

const row: ExtensionCatalogEntry = { id: 'test.catalog', name: '目录测试', version: '1.10.0', sha256: '1'.repeat(64),
  platform: 'windows-x86_64', tag: 'demo-v1.10.0', asset: 'demo.zip', sizeBytes: 256 };
const catalog = (items: ExtensionCatalogEntry[] = [row], stale = false): ExtensionCatalog =>
  ({ repositoryUrl: 'https://github.com/sinnyun/FileLane-Extensions', checkedAt: 12000, stale, extensions: items });
const installed = (version: string, enabled = true): ExtensionRecord => ({
  manifest: { schemaVersion: 1, id: row.id, version, name: row.name, worker: { entry: 'worker.exe' }, capabilities: [{ kind: 'preview', extensions: ['xyz'] }] },
  enabled, active: enabled,
});
let kernel: FrontendKernel;
afterEach(() => kernel?.dispose());
async function boot(records: ExtensionRecord[] = []) {
  kernel = new FrontendKernel();
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_LIST, () => ({ extensions: records }));
  kernel.registerPlugin(hostPlugin); await kernel.boot({ loadConfig: false });
  const host = kernel.ctx.extensionHost!;
  await waitFor(() => expect(host.getSnapshot().loaded).toBe(true));
  return host;
}

it('compares host release tuples numerically and never offers reinstall, downgrade or unknown version/platform', () => {
  expect(releaseState(row)).toBe('available');
  expect(releaseState(row, installed('1.9.99'))).toBe('update');
  expect(releaseState(row, installed('1.10.0'))).toBe('current');
  expect(releaseState(row, installed('1.11.0'))).toBe('ahead');
  for (const version of ['1.1','01.2.3','1.2.3-rc1','4294967296.0.0']) expect(releaseState({ ...row, version })).toBe('incompatible');
  expect(releaseState({ ...row, platform: 'linux' })).toBe('incompatible');
});

it('opens read-only, de-duplicates simultaneous checks, passes force, respects dispose', async () => {
  const host = await boot();
  const calls: unknown[] = [];
  let finish!: (data: ExtensionCatalog) => void;
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_CATALOG, p => { calls.push(p); return new Promise(resolve => { finish = resolve; }); });
  const first = host.repository.refresh();
  await host.repository.refresh();
  expect(calls).toEqual([{ force: false }]);
  finish(catalog()); await first;
  const second = host.repository.refresh(true);
  expect(calls).toEqual([{ force: false }, { force: true }]);
  const snapshot = host.repository.getSnapshot();
  await kernel.disablePlugin('feature-extension-host');
  finish(catalog([])); await second;
  expect(host.repository.getSnapshot()).toBe(snapshot);
});

it('accepts only the current pinned catalog tuple and atomically unmounts old active contributions on successful upgrade', async () => {
  const local = installed('1.9.99');
  const host = await boot([local]);
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_CATALOG, () => catalog());
  const requests: unknown[] = [];
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_INSTALL_REMOTE, p => { requests.push(p); return installed(row.version, false); });
  await host.repository.refresh();
  expect(await host.installRemote({ ...row, sha256: '2'.repeat(64) })).toBe(false);
  expect(requests).toEqual([]);
  await waitFor(() => expect(kernel.ctx.assetMedia.resolveFilePreview('xyz')?.version).toBe('1.9.99'));
  expect(await host.installRemote(row)).toBe(true);
  expect(requests).toEqual([{ id: row.id, version: row.version, sha256: row.sha256 }]);
  expect(host.getSnapshot().records[0]).toMatchObject({ active: false, enabled: false });
  await waitFor(() => expect(kernel.ctx.assetMedia.resolveFilePreview('xyz')).toBeNull());
});

it('stale or failed refresh keeps earlier rows visible without allowing changes or disabling local ZIP', async () => {
  const host = await boot();
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_CATALOG, () => catalog([row], true));
  await host.repository.refresh();
  expect(host.repository.canInstall(row)).toBe(false);
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_CATALOG, () => { throw Error('offline'); });
  await host.repository.refresh(true);
  expect(host.repository.getSnapshot()).toMatchObject({ catalog: { extensions: [row] }, loading: false, error: 'offline' });
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_INSTALL, () => installed('1.0.0', false));
  expect(await host.install('C:/fixtures/demo.zip')).toBe(true);
  expect(host.getSnapshot().records).toHaveLength(1);
});
