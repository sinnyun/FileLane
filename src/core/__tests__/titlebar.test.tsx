import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TitleBar } from '../shell/TitleBar';

const controls = vi.hoisted(() => ({
  isMaximized: vi.fn().mockResolvedValue(false),
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => controls }));

afterEach(cleanup);

it('selects one workspace at a time in the window title bar', () => {
  render(<TitleBar />);
  const selected = () => screen.getByRole('button', { pressed: true }).textContent;
  expect(selected()).toBe('浏览');
  for (const name of ['项目', '项目库', '全局档案', '工作室', '浏览']) {
    fireEvent.click(screen.getByRole('button', { name }));
    expect(selected()).toBe(name);
  }
});

it('routes window commands and updates the restore button after resizing', async () => {
  render(<TitleBar />);
  fireEvent.click(screen.getByRole('button', { name: '最小化' }));
  expect(controls.minimize).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '最大化' }));
  controls.isMaximized.mockResolvedValue(true);
  fireEvent.resize(window);
  fireEvent.click(await screen.findByRole('button', { name: '还原' }));
  expect(controls.toggleMaximize).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(controls.close).toHaveBeenCalledOnce();
});
