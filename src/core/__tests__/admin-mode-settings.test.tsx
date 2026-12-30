import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_COMMANDS, type AdminModeStatus } from '@shared/protocol';
import { AdminModeSettings } from '@plugins/ui-settings/components/AdminModeSettings';
import { settingsPlugin } from '@plugins/ui-settings';
import { exportSettings } from '@plugins/ui-settings/logic/backup';
import { FrontendKernel } from '../kernel';
import { TitleBar } from '../shell/TitleBar';

afterEach(cleanup);
const ordinary: AdminModeStatus = { supported: true, enabled: false, currentElevated: false };
const control = () => screen.getByRole('checkbox', { name: '以管理员身份运行程序' });

it('registers a searchable program setting and saves startup intent without misreporting the current token', async () => {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(settingsPlugin);
  await kernel.boot({ loadConfig: false });
  try {
    let actual = ordinary;
    vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
    const getter = vi.fn(() => actual);
    const setter = vi.fn(({ enabled }: { enabled: boolean }) => (actual = { ...actual, enabled }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_ADMIN_MODE, getter);
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_SET_ADMIN_MODE, setter);
    const proto = HTMLDialogElement.prototype;
    if (!proto.showModal) proto.showModal = function () { this.open = true; };
    if (!proto.close) proto.close = function () { this.open = false; };
    render(<TitleBar kernel={kernel} />);
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    const panel = within(screen.getByRole('dialog', { name: '设置' }));
    fireEvent.change(panel.getByRole('searchbox'), { target: { value: '管理员权限' } });
    expect(panel.getByRole('article', { name: '程序' })).toBeTruthy();
    expect(await screen.findByText('当前进程：普通权限')).toBeTruthy();
    expect(control()).not.toBeChecked();
    fireEvent.click(control());
    expect(await screen.findByText(/待重启（下次以管理员身份启动）/)).toBeTruthy();
    expect(control()).toBeChecked();
    expect(screen.getByText('当前进程：普通权限')).toBeTruthy();
    expect(setter).toHaveBeenCalledExactlyOnceWith({ enabled: true });
    expect(JSON.stringify(exportSettings(kernel.ui.getSnapshot().settings))).not.toContain('program-privilege');
    fireEvent.click(panel.getByRole('button', { name: '关闭设置' }));
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    await screen.findByText(/待重启（下次以管理员身份启动）/);
    expect(control()).toBeChecked();
    // Window privilege badge once, then a fresh status on each settings open.
    expect(getter).toHaveBeenCalledTimes(3);
  } finally {
    cleanup();
    await kernel.dispose();
  }
});

it('switches the next startup back to ordinary while retaining the elevated current process', async () => {
  const kernel = new FrontendKernel();
  try {
    vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_ADMIN_MODE, () => ({
      ...ordinary, enabled: true, currentElevated: true,
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_SET_ADMIN_MODE, ({enabled}) => ({
      ...ordinary, enabled, currentElevated: true,
    }));
    render(<AdminModeSettings ctx={kernel.ctx} />);
    await screen.findByText('当前进程：管理员权限');
    expect(control()).toBeChecked();
    fireEvent.click(control());
    await screen.findByText(/待重启（下次以普通身份启动）/);
    expect(screen.getByText('当前进程：管理员权限')).toBeTruthy();
    expect(control()).not.toBeChecked();
  } finally {
    cleanup();
    await kernel.dispose();
  }
});

it('keeps cancellation visible and on ordinary permissions; never claims an unsuccessful save worked', async () => {
  const kernel = new FrontendKernel();
  try {
    vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
    const getter = vi.fn(() => ({ ...ordinary, enabled: true, startupError: 'Windows 管理员授权已取消。' }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_ADMIN_MODE, getter);
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_SET_ADMIN_MODE, () => { throw new Error('无法写入设置'); });
    render(<AdminModeSettings ctx={kernel.ctx} />);
    await screen.findByText('Windows 管理员授权已取消。');
    expect(screen.getByText('当前进程：普通权限')).toBeTruthy();
    fireEvent.click(control());
    await screen.findByText(/无法保存启动方式/);
    await waitFor(() => expect(control()).toBeChecked());
    expect(getter).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
    await kernel.dispose();
  }
});

it('disables the startup preference on web or ineligible accounts', async () => {
  const kernel = new FrontendKernel();
  try {
    const unsupported = { ...ordinary, supported: false, unavailableReason: '当前 Windows 账户无法使用自身管理员令牌' };
    const handler = vi.fn(() => unsupported);
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_ADMIN_MODE, handler);
    const desktop = vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(false);
    const first = render(<AdminModeSettings ctx={kernel.ctx} />);
    expect(control()).toBeDisabled();
    expect(handler).not.toHaveBeenCalled();
    first.unmount();
    desktop.mockReturnValue(true);
    render(<AdminModeSettings ctx={kernel.ctx} />);
    expect(await screen.findByText(unsupported.unavailableReason)).toBeTruthy();
    expect(control()).toBeDisabled();
  } finally {
    cleanup();
    await kernel.dispose();
  }
});


it('allows saving a launch preference in developer mode, without trying to elevate the dev server', async () => {
  const kernel = new FrontendKernel();
  try {
    vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
    const dev = { ...ordinary, unavailableReason: '当前是本地开发服务器模式，仅保存偏好。' };
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_ADMIN_MODE, () => dev);
    const setter = vi.fn(({ enabled }: { enabled: boolean }) => ({ ...dev, enabled }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_SET_ADMIN_MODE, setter);
    render(<AdminModeSettings ctx={kernel.ctx} />);
    await screen.findByText(dev.unavailableReason);
    expect(control()).toBeEnabled();
    fireEvent.click(control());
    expect(await screen.findByText(/启动偏好已保存：管理员模式 · 请使用正式版重启生效/)).toBeTruthy();
    expect(screen.getByText('当前进程：普通权限')).toBeTruthy();
    expect(control()).toBeChecked();
    expect(setter).toHaveBeenCalledExactlyOnceWith({ enabled: true });
  } finally {
    cleanup();
    await kernel.dispose();
  }
});

it('shows Explorer drop guidance for the actual elevated token, not the saved future preference', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
    const status = { ...ordinary, enabled: true };
    const getter = vi.fn(() => status);
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_ADMIN_MODE, getter);
    const view = render(<TitleBar kernel={kernel} />);
    await waitFor(() => expect(getter).toHaveBeenCalled());
    expect(screen.queryByRole('button', {name:'管理员权限：查看文件拖入限制'})).toBeNull();
    view.unmount();
    status.currentElevated = true;
    status.enabled = false;
    render(<TitleBar kernel={kernel} />);
    const hint=await screen.findByRole('button', {name:'管理员权限：查看文件拖入限制'});
    expect(hint.getAttribute('title')).toContain('普通资源管理器');
    fireEvent.click(hint);
    expect(kernel.ui.getSnapshot().toasts.some(t => t.message.includes('导入素材'))).toBe(true);
  } finally { cleanup(); await kernel.dispose(); }
});
