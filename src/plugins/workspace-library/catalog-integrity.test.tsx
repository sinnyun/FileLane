import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { get } from 'idb-keyval';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import { LibraryWorkspace } from './index';
import { merge, type Scan } from './logic/model';

vi.mock('idb-keyval', () => ({ get: vi.fn(), set: vi.fn(async () => {}) }));
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

const root = 'D:/Synthetic', path = root + '/Catalog';
const actual = [70, 105, 976].map((size, i) => ({ relPath: 'test/' + i + '.txt', size, mtimeMs: 1 }));
const expectedBytes = 25287206773;
const full = [...actual, ...Array.from({ length: 554 }, (_, i) => ({
  relPath: 'test/extra-' + i + '.txt', size: i === 0 ? expectedBytes - 1151 - 553 : 1, mtimeMs: 1,
}))];
const archive = { mode: 'archived', archiveFileName: 'Catalog.zpaq', volumeCount: 1, versions: 1 };
const integrity = { status: 'incomplete' as const, expectedFileCount: 557, actualFileCount: 3,
  expectedBytes, actualBytes: 1151, reason: '项目自身的清单与归档记录不一致' };
function scan(complete: boolean, diagnose = true): Scan {
  return { files: [{ relPath: archive.archiveFileName, size: 4096, mtimeMs: 1 }], meta: {
    summary: '', projectType: '', tags: [], archive, hasFolioMeta: false, folioMigrated: true,
    groups: [{ files: complete ? full : actual }],
    ...(!complete && diagnose ? { catalogIntegrity: integrity, catalogOutOfSync: true, driftReason: integrity.reason } : {}),
  } };
}

it('updates the displayed inventory when a FileLane catalog becomes incomplete or is repaired, without reading Folio', () => {
  const good = { ...merge(path, scan(true)), tags: ['keep'] };
  const diagnosed = merge(path, scan(false), good, true);
  expect(diagnosed.files).toHaveLength(3);
  expect(diagnosed.catalogIntegrity).toEqual(integrity);
  expect(diagnosed.checked).toContain('清单不完整');
  const repaired = merge(path, scan(true), diagnosed, true);
  expect(repaired.files).toHaveLength(557);
  expect(repaired.catalogIntegrity).toBeUndefined();
  expect(repaired.catalogOutOfSync).toBe(false);
  expect(repaired.tags).toEqual(['keep']);
});

it('shows the real project-card status after checking the library and explains primary checkout before and after catalog repair', async () => {
  const kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const stale = merge(path, scan(false, false));
  vi.mocked(get).mockResolvedValue({ libs: [{ path: root, name: '库', projects: [stale] }] });
  let complete = false;
  const invoke = vi.fn(async (request: { action?: string }) => request.action === 'status' ? { mode: 'primary' } : {});
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, invoke);
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, async req => req.root ? { path: root, projects: ['Catalog'] } : scan(complete));
  try {
    const ui = render(<LibraryWorkspace ctx={kernel.ctx} />);
    const main = within(ui.container.querySelector('main')!);
    await main.findByText('Catalog');
    fireEvent.click(screen.getByTitle('扫描变更'));
    expect(await main.findByText(/清单不完整.*3.*557/)).toBeInTheDocument();
    fireEvent.click(main.getByText('Catalog'));
    const inspector = within(ui.container.querySelector('.lib-right') as HTMLElement);
    const warning = await inspector.findByRole('alert');
    expect(warning).toHaveTextContent('3');
    expect(warning).toHaveTextContent('557');
    expect(within(warning).getByRole('button', { name: '从归档重建清单' })).toBeEnabled();
    const openCheckout = () => fireEvent.click(inspector.getByText('检出与退出归档'));
    openCheckout();
    expect(inspector.getByRole('button', { name: '全部检出（保留归档）' })).toBeDisabled();
    expect(inspector.getByText(/同步主机.*不允许直接检出/)).toBeInTheDocument();
    expect(invoke.mock.calls.some(([r]) => r.action === 'reconcile' || r.action === 'restore')).toBe(false);
    complete = true; // An explicitly verified repair has now published FileLane's own complete index.
    fireEvent.click(inspector.getByRole('button', { name: '刷新状态' }));
    await waitFor(() => expect(inspector.queryByRole('alert')).toBeNull());
    expect(inspector.getByText('557 项')).toBeInTheDocument();
    expect(inspector.getByRole('button', { name: '全部检出（保留归档）' })).toBeDisabled();
    expect(inspector.getByText(/同步主机.*不允许直接检出/)).toBeInTheDocument();
  } finally { cleanup(); await kernel.dispose(); }
});
