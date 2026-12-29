import type { PluginManifest } from '@core/kernel/types';

export const orderPackManifest: PluginManifest = {
  id: 'feature-order-pack',
  name: '制作下单整理与打包',
  version: '0.1.0',
  category: 'feature',
  description:
    '聚合制作文件与核对截图，读取图片/PSD/CDR 物理尺寸，仅对下单副本执行 CDR 转曲与自动标注，按规则重命名打包并生成下单清单与 MCP 配置。',
  defaultEnabled: true,
};
