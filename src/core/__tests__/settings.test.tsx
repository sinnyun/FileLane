import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, it, expect } from 'vitest';
import { FrontendKernel } from '../kernel';
import { TitleBar } from '../shell/TitleBar';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
afterEach(cleanup);

it('collects live plugin settings beside the title before opening workspaces', async () => {
  const proto = HTMLDialogElement.prototype;
  if (!proto.showModal)
    proto.showModal = function () {
      this.open = true;
    };
  if (!proto.close)
    proto.close = function () {
      this.open = false;
    };
  const kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) kernel.registerPlugin(plugin);
  await kernel.boot({ loadConfig: false });
  try {
    render(
      <>
        <TitleBar kernel={kernel} />
        <BrowserWorkspace kernel={kernel} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    const panel = within(screen.getByRole('dialog', { name: '设置' }));
    expect(panel.getByTestId('theme-settings-panel')).toBeTruthy();
    const choose = (name: string) => fireEvent.click(panel.getByRole('button', { name }));
    choose('文件浏览');
    const hidden = panel.getByLabelText('显示隐藏文件') as HTMLInputElement;
    const initial = hidden.checked;
    fireEvent.click(hidden);
    expect(hidden.checked).toBe(!initial);
    choose('项目画布');
    fireEvent.change(panel.getByLabelText('交互预设'), { target: { value: 'mindmap' } });
    expect(localStorage.getItem('filelane.canvas.profile')).toBe('mindmap');
    expect((panel.getByLabelText('智能布线') as HTMLInputElement).checked).toBe(false);
    choose('项目库');
    fireEvent.change(panel.getByLabelText('缩略图大小', { exact: false }), {
      target: { value: '255' },
    });
    expect(localStorage.getItem('filelane.library.zoom')).toBe('255');
    await act(async () => {
      await kernel.disablePlugin('ui-theme');
    });
    expect(panel.queryByRole('button', { name: '外观' })).toBeNull();
    choose('关闭设置');
    expect(screen.queryByRole('dialog', { name: '设置' })).toBeNull();
  } finally {
    cleanup();
    await kernel.dispose();
  }
});
