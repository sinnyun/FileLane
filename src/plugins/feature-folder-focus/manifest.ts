import type { PluginManifest } from '@core/kernel/types';

export const folderFocusManifest: PluginManifest = {
  id: 'feature-folder-focus',
  name: '文件夹焦点区',
  version: '1.0.0',
  category: 'feature',
  description: '文件夹上部的独立焦点区，手动拖入文件或拖回主网格。停用插件时文件回到主网格，保留标记。',
  defaultEnabled: true,
};
