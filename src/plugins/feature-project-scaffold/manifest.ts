import type { PluginManifest } from '@core/kernel/types';

export const projectScaffoldManifest: PluginManifest = {
  id: 'feature-project-scaffold',
  name: '建项脚手架与模板批量创建',
  version: '0.1.0',
  category: 'feature',
  description:
    '根据标准目录预设与公共档案中的脚本化 CDR 模板，在表格界面中批量填写文案、Logo、配色与尺寸，通过 TraceDraw 脚本批量生成项目文件。',
  defaultEnabled: true,
};
