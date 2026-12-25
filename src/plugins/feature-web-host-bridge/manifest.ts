import type { PluginManifest } from '@core/kernel/types';

export const featureWebHostBridgeManifest: PluginManifest = {
  id: 'feature-web-host-bridge',
  name: '网页端桌面能力桥接',
  version: '0.1.0',
  category: 'feature',
  description:
    '在纯浏览器模式下通过 File System Access API 与内存索引模拟 Tauri 桌面宿主能力：支持选择真实本地目录、流式加载、全局搜索、缩略图调度、压缩包展开与页面内快速预览。',
  defaultEnabled: true,
};
