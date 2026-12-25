import type { PluginManifest } from '@core/kernel/types';

export const featureFolderContainerManifest: PluginManifest = {
  id: 'feature-folder-container',
  name: '可折叠文件夹容器',
  version: '0.1.0',
  category: 'feature',
  description:
    '子流程容器与轨道：折叠文件夹/分组以隐藏子项（实时显示数量），将跨边界关系代理至容器边缘，并支持将项目排列为水平/垂直轨道。',
  defaultEnabled: true,
};
