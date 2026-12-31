import { LayoutGridIcon } from '@shared/icons';
import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { AppLauncherButton } from './components/AppLauncherButton';
import { AppManagerSettingsEntry } from './components/AppManagerSettingsEntry';
import { createAppManagerClientService } from './logic/service';
import { appManagerManifest } from './manifest';

export const featureAppManagerPlugin: FrontendPluginDefinition = {
  manifest: appManagerManifest,
  inject: ['bridge', 'ui', 'tasks', 'floatingPanels'],
  apply(ctx) {
    const service = createAppManagerClientService(ctx);
    ctx.set('apps', service);
    ctx.effect(() => () => {
      if (ctx.get('apps') === service) {
        ctx.set('apps', undefined);
      }
    });

    if (ctx.bridge.isTauri()) {
      ctx.effect(() =>
        ctx.ui.registerSettings({
          id: 'app-manager',
          title: '应用与工具管理', icon: LayoutGridIcon,
          order: 45,
          keywords: [
            '应用管理',
            '应用启动',
            '软件管理',
            '下载',
            '更新',
            'GitHub',
            '存放目录',
            '归档工具',
            '压缩',
            '虚拟挂载',
            'zpaqfranz',
            'WinFsp',
            'CDR',
            'TraceDraw',
            'MCP',
            'LM Studio',
            'lmstudio',
            'AI',
            '大模型',
            '本地模型',
            'Argus',
            'Light C',
            'Tools 3000',
            'Tool3k',
            'Winc',
            'Zed',
            'WezTerm',
            'Prism',
            'Vestigo',
            'Ardia',
            '清风输入法',
            'WindInput',
            'FreeType',
            'ArtCraft',
            'SolidCraft',
          ],
          component: AppManagerSettingsEntry,
        }),
      );

      ctx.effect(() =>
        ctx.ui.registerTitleAction({
          id: 'app-manager',
          label: '应用管理',
          render: () => createElement(AppLauncherButton, { ctx }),
        }),
      );
    }
  },
};

export default featureAppManagerPlugin;
