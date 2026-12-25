import type { PluginManifest } from '@core/kernel/types';

export const featureFlowAssistManifest: PluginManifest = {
  id: 'feature-flow-assist',
  name: '流程辅助（历史、剪贴板与端口规则）',
  version: '0.1.0',
  category: 'feature',
  description:
    '专业级撤销/重做快捷键、Dify 风格复制/粘贴、Figma 风格对齐参考线以及基于 RealFlow 的类型化端口连接校验。',
  defaultEnabled: true,
};
