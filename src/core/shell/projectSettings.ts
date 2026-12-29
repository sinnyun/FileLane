import { toggle } from '../services/preference';

export const projectTree = toggle('filelane.project.tree', '显示目录树', true);
export const projectSidebar = toggle('filelane.project.sidebar', '显示侧边栏', true);
export const showDevMetrics = toggle(
  'filelane.diagnostics.devMetrics',
  '显示性能与调试指标（帧间隔 / LOD）',
  false,
);
