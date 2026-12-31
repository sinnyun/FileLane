import type { FrontendPluginDefinition } from '@core/kernel/types';
import { PuzzleIcon } from '@shared/icons';
import { extensionHostManifest } from './manifest';
import { ExtensionHostService } from './logic/service';
import { ExtensionSettings } from './components/ExtensionSettings';

export const featureExtensionHost: FrontendPluginDefinition = {
  manifest: extensionHostManifest,
  inject: ['bridge', 'ui', 'assetMedia'],
  apply(ctx) {
    const host = new ExtensionHostService(ctx);
    ctx.set('extensionHost', host);
    ctx.effect(() => () => {
      host.dispose();
      if (ctx.get('extensionHost') === host) ctx.set('extensionHost', undefined);
    });
    ctx.effect(() => ctx.ui.registerSettings({
      id: 'feature-extension-host',
      title: '功能扩展',
      icon: PuzzleIcon,
      order: 48,
      description: '安装独立发布的扩展，按需增加文件类型缩略图和预览。',
      keywords: ['ZIP', '扩展', '安装', '插件', '预览', '缩略图', '卸载', '更新'],
      component: ExtensionSettings,
    }));
    void host.refresh();
  },
};
export default featureExtensionHost;
