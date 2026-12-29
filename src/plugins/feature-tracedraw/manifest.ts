import type { PluginManifest } from '@core/kernel/types';

export const traceDrawManifest: PluginManifest = {
  id: 'feature-tracedraw',
  name: 'TraceDraw 矢量与 CDR 桥接',
  version: '0.1.0',
  category: 'feature',
  description:
    '托管开源 TraceDraw 并通过 MCP 与脚本驱动 .cdr 文件读取、模板替换、转曲、标注与导图，无需本机安装 CorelDRAW。',
  defaultEnabled: true,
};
