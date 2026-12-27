import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import {
  getThemeController,
  ThemeSettingsPanel,
  THEME_STORAGE_KEY,
  uiThemePlugin,
} from '@plugins/ui-theme';

let kernel: FrontendKernel | undefined;

async function bootTheme() {
  kernel = new FrontendKernel();
  kernel.registerPlugin(uiThemePlugin);
  await kernel.boot({ loadConfig: false });
  return kernel;
}

afterEach(async () => {
  cleanup();
  await kernel?.dispose();
  kernel = undefined;
  localStorage.removeItem(THEME_STORAGE_KEY);
});

it('migrates an existing theme and persists independent radius settings', async () => {
  localStorage.setItem(
    THEME_STORAGE_KEY,
    JSON.stringify({
      presetId: 'slate-light',
      accentOverride: null,
      radius: 'lg',
    }),
  );
  const current = await bootTheme();
  const api = getThemeController(current.ctx)!;
  expect(api.getConfig().radiusOverrides).toEqual({
    card: 'default',
    node: 'default',
    button: 'default',
  });
  render(<ThemeSettingsPanel ctx={current.ctx} />);
  fireEvent.change(screen.getByLabelText('卡片圆角'), { target: { value: 'none' } });
  fireEvent.change(screen.getByLabelText('画布节点圆角'), { target: { value: 'lg' } });
  fireEvent.change(screen.getByLabelText('按钮圆角'), { target: { value: 'sm' } });
  expect(document.documentElement.style.getPropertyValue('--fl-card-radius')).toBe('0px');
  expect(document.documentElement.style.getPropertyValue('--fl-node-radius')).toBe('16px');
  expect(document.documentElement.style.getPropertyValue('--fl-button-radius')).toBe('4px');
  expect(JSON.parse(localStorage.getItem(THEME_STORAGE_KEY)!).radiusOverrides).toEqual({
    card: 'none',
    node: 'lg',
    button: 'sm',
  });
  act(() => api.setCategoryRadius('node', 'default'));
  expect(document.documentElement.getAttribute('data-radius-node')).toBe('lg');
  expect(api.getConfig().radiusOverrides.card).toBe('none');
  fireEvent.click(screen.getByRole('button', { name: '重置主题' }));
  expect(document.documentElement.hasAttribute('data-radius-card')).toBe(false);
  expect(document.documentElement.style.getPropertyValue('--fl-button-radius')).toBe('');
});

it('applies the common radius to categories that follow it while preserving overrides', async () => {
  const current = await bootTheme();
  const api = getThemeController(current.ctx)!;
  api.setCategoryRadius('node', 'lg');
  api.setRadius('none');
  expect(document.documentElement.style.getPropertyValue('--fl-card-radius')).toBe('0px');
  expect(document.documentElement.style.getPropertyValue('--fl-button-radius')).toBe('0px');
  expect(document.documentElement.style.getPropertyValue('--fl-node-radius')).toBe('16px');
  api.setRadius('md');
  expect(document.documentElement.hasAttribute('data-radius-card')).toBe(false);
  expect(document.documentElement.getAttribute('data-radius-node')).toBe('lg');
});

it('restores valid overrides and ignores invalid stored values', async () => {
  localStorage.setItem(
    THEME_STORAGE_KEY,
    JSON.stringify({
      radiusOverrides: { card: 'lg', node: 'toString', button: 'none' },
    }),
  );
  const current = await bootTheme();
  expect(getThemeController(current.ctx)?.getConfig().radiusOverrides).toEqual({
    card: 'lg',
    node: 'default',
    button: 'none',
  });
  await current.disablePlugin('ui-theme');
  expect(document.documentElement.hasAttribute('data-radius-card')).toBe(false);
  expect(document.documentElement.style.getPropertyValue('--fl-button-radius')).toBe('');
});
