import { cleanup, render, waitFor } from '@testing-library/react';
import type { Context } from 'cordis';
import { afterEach, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import { ExtensionSettings } from './ExtensionSettings';
import featureExtensionHost from '../index';

afterEach(cleanup);

it('keeps an unreadable index distinct from no extensions, exposes recovery, and disables installation', async () => {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureExtensionHost);
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({
    extensions: [], indexReadOnly: true, indexNotice: '只读：请保留安装清单，修复后重启。',
  }));
  // Exercise the desktop presentation without using the actual native bridge or connecting to the catalog.
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CATALOG, () => { throw new Error('offline test'); });
  await kernel.boot({ loadConfig: false });
  try {
    const ctx = { extensionHost: kernel.ctx.extensionHost, bridge: { isTauri: () => true } } as unknown as Context;
    const view = render(<ExtensionSettings ctx={ctx} />);
    await waitFor(() => expect(view.getByRole('alert').textContent).toContain('修复后重启'));
    expect(view.getByText('安装清单不可用（只读）')).toBeTruthy();
    expect(view.queryByText('还没有安装功能扩展')).toBeNull();
    expect((view.getByRole('button', { name: '安装 / 更新 ZIP' }) as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByRole('button', { name: '刷新列表' }) as HTMLButtonElement).disabled).toBe(false);
    view.unmount();
  } finally { kernel.dispose(); }
});
