import type { PluginManifest } from '@core/kernel/types';

export const folderWorkbenchManifest: PluginManifest = {
  id: 'feature-folder-workbench',
  name: '画布主容器',
  version: '1.0.0',
  category: 'feature',
  description: '按原点锚定的自由比例分区浏览文件夹，保留文件来源与画布关系。',
  defaultEnabled: true,
};
