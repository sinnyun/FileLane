import type { PluginManifest } from '@core/kernel/types';
export const libraryManifest: PluginManifest = {
  id: 'workspace-library',
  name: '项目库',
  version: '0.1.0',
  category: 'workspace',
  description: '本地项目索引、文件集合与增量归档',
  defaultEnabled: true,
};
