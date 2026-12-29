import type { PluginManifest } from '@core/kernel/types';

export const featureFolderContainerManifest: PluginManifest = {
  id: 'feature-folder-container',
  name: '可折叠文件夹容器',
  version: '0.1.0',
  category: 'feature',
  description:
    '折叠文件夹或分组，显示子项数量，并将跨边界关系代理至容器边缘。',
  defaultEnabled: true,
};
