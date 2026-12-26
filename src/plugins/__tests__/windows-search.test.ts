import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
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
