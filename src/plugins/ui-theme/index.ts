import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { ThemeQuickToggle } from './components/ThemeQuickToggle';
import { ThemeSettingsPanel } from './components/ThemeSettingsPanel';
import { createThemeController, disposeThemeController } from './logic/controller';
import { uiThemeManifest } from './manifest';

export const uiThemePlugin: FrontendPluginDefinition = {
  manifest: uiThemeManifest,
  apply(ctx) {
    ctx.effect(() => {
      const api = createThemeController(ctx);
      ctx.provide('theme', null);
      ctx.set('theme', api);

      const disposers: Array<() => void> = [
        ctx.ui.registerToolbarAction({
          id: 'ui-theme-switcher',
          label: 'Theme',
          order: 85,
          render: () => createElement(ThemeQuickToggle, { ctx }),
        }),
        ctx.ui.registerSidebarPanel({
          id: `${uiThemeManifest.id}-panel`,
          title: 'Theme',
          order: 90,
          component: ThemeSettingsPanel,
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeThemeController(ctx);
      };
    });
  },
};

export { uiThemeManifest } from './manifest';
export { ThemeQuickToggle } from './components/ThemeQuickToggle';
export { ThemeSettingsPanel } from './components/ThemeSettingsPanel';
export {
  createThemeController,
  disposeThemeController,
  getThemeController,
} from './logic/controller';
export {
  DEFAULT_THEME_CONFIG,
  THEME_ACCENT_SWATCHES,
  THEME_PRESETS,
  THEME_RADIUS_VALUES,
  THEME_STORAGE_KEY,
  applyThemeToElement,
  clearThemeFromElement,
  getThemePreset,
  isValidPresetId,
  isValidRadius,
} from './logic/presets';
export type {
  ThemeConfig,
  ThemePreset,
  ThemePresetId,
  ThemeRadius,
  ThemeServiceApi,
  ThemeTokens,
} from './types';
