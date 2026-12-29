import type { FrontendPluginDefinition } from '@core/kernel/types';
import { ThemeSettingsPanel } from './components/ThemeSettingsPanel';
import { createThemeController, disposeThemeController } from './logic/controller';
import { uiThemeManifest } from './manifest';

export const uiThemePlugin: FrontendPluginDefinition = {
  inject: ['ui'],
  manifest: uiThemeManifest,
  settings: { title: '外观', order: 10, component: ThemeSettingsPanel },
  apply(ctx) {
    ctx.effect(() => {
      const api = createThemeController(ctx);
      ctx.set('theme', api);

      return () => disposeThemeController(ctx);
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
  CategoryRadius,
  RadiusCategory,
  ThemeConfig,
  ThemePreset,
  ThemePresetId,
  ThemeRadius,
  ThemeServiceApi,
  ThemeTokens,
} from './types';

export default uiThemePlugin;
