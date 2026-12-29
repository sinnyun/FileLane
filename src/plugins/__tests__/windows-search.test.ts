import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { TitleBar } from '@core/shell/TitleBar';
import { Fragment } from 'react';
import { OmniSearchModal } from '../feature-photowall/components/OmniSearchModal';
import {
  createPhotoWallController,
  disposePhotoWallController,
} from '../feature-photowall/logic/controller';

it('searches only the chosen Windows folder and labels the fallback', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  const controller = createPhotoWallController(kernel.ctx);
  controller.setSearchOpen(true);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT');
  const windowsSearch = vi.fn(() => ({
    entries: [],
    elapsedMs: 11,
    fallback: true,
    hasMore: false,
  }));
  kernel.bridge.setMockHandler('fs:windows-search', windowsSearch);
  kernel.bridge.setMockHandler('host:pick-directory', () => ({ path: 'C:/Art' }));
  kernel.bridge.setMockHandler('fs:query-index', () => ({
    entries: [],
    elapsedMs: 1,
    matched: 0,
    totalIndexed: 92,
  }));
  const view = render(createElement(OmniSearchModal, { ctx: kernel.ctx }));
  try {
    fireEvent.click(view.getByRole('button', { name: /Windows Search/ }));
    await view.findByText('C:/Art');
    expect(windowsSearch).not.toHaveBeenCalled();
    fireEvent.change(view.getByRole('textbox'), { target: { value: 'kind:picture' } });
    await view.findByText(/系统索引不可用/);
    expect(windowsSearch).toHaveBeenCalledWith({
      query: 'kind:picture',
      rootPath: 'C:/Art',
      limit: 100,
    });
    fireEvent.click(view.getByRole('button', { name: 'FileLane 索引' }));
    await view.findByText(/共 92 项/);
    expect(view.queryByText(/系统索引不可用/)).toBeNull();
  } finally {
    view.unmount();
    vi.restoreAllMocks();
    disposePhotoWallController(kernel.ctx);
    await kernel.dispose();
  }
});

it('opens the same real global FileLane search from all three titlebar workspaces', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  const queryIndex = vi.fn(() => ({ entries: [], elapsedMs: 2, matched: 0, totalIndexed: 3 }));
  kernel.bridge.setMockHandler('fs:query-index', queryIndex);
  const controller = createPhotoWallController(kernel.ctx);
  const remove = kernel.ui.registerCommand({
    id: 'photowall-search',
    label: '全局搜索',
    execute: () => controller.toggleSearch(),
  });
  const ui = render(
    createElement(
      Fragment,
      null,
      createElement(TitleBar, { kernel, active: '浏览' }),
      createElement(OmniSearchModal, { ctx: kernel.ctx }),
    ),
  );
  try {
    for (const active of ['浏览', '项目', '项目库'] as const) {
      ui.rerender(
        createElement(
          Fragment,
          null,
          createElement(TitleBar, { kernel, active }),
          createElement(OmniSearchModal, { ctx: kernel.ctx }),
        ),
      );
      fireEvent.click(ui.getByRole('button', { name: '全局搜索' }));
      expect(ui.getByRole('dialog', { name: '全局搜索' })).toBeVisible();
      fireEvent.change(ui.getByRole('textbox'), { target: { value: 'global-' + active } });
      await ui.findByText(/共 3 项/);
      expect(queryIndex).toHaveBeenLastCalledWith({ query: 'global-' + active, limit: 100 });
      fireEvent.keyDown(ui.getByRole('textbox'), { key: 'Escape' });
      expect(ui.queryByRole('dialog', { name: '全局搜索' })).toBeNull();
    }
  } finally {
    ui.unmount();
    remove();
    disposePhotoWallController(kernel.ctx);
    await kernel.dispose();
  }
});
