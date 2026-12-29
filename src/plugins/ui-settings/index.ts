import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { SettingsButton } from './components/Settings';
import { settingsManifest } from './manifest';
export const settingsPlugin: FrontendPluginDefinition = {
  inject: ['ui'],
  manifest: settingsManifest,
  apply(ctx) {
    ctx.effect(() =>
      ctx.ui.registerTitleAction({
        id: 'settings',
        label: '设置',
        render: () => createElement(SettingsButton, { ctx }),
      }),
    );
  },
};

export default settingsPlugin;
