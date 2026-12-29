import {
  ArchiveIcon,
  HardDriveIcon,
  InfoIcon,
  ShieldIcon,
} from '@shared/icons';
import { fileSections, prewarmThumbs } from '@core/services/filePreferences';
import { BackupPanel, CachePanel, DiagnosticsPanel } from './components/Maintenance';
import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { AdminModeSettings } from './components/AdminModeSettings';
import { SettingsButton } from './components/Settings';
import { settingsManifest } from './manifest';
export const settingsPlugin: FrontendPluginDefinition = {
  inject: ['ui', 'bridge', 'tasks', 'floatingPanels'],
  manifest: settingsManifest,
  apply(ctx) {
    ctx.effect(() =>
      ctx.ui.registerSettings({
        id: 'program-privilege',
        title: '程序', icon: ShieldIcon,
        order: 15,
        keywords: ['管理员', '管理员身份', '管理员权限', '启动权限', 'UAC', '以管理员身份运行程序'],
        component: AdminModeSettings,
      }),
    );
    for (const section of fileSections) ctx.effect(() => ctx.ui.registerSettings(section));
    ctx.effect(() =>
      ctx.ui.registerSettings({
        id: 'file-performance',
        title: '性能与缓存', icon: HardDriveIcon,
        order: 60,
        description: '关闭预热后，项目仍会建立搜索索引。已排队的任务将继续执行。',
        fields: [prewarmThumbs],
        reset: prewarmThumbs.reset,
        keywords: ['缩略图缓存', '清理缓存', '统计缓存'],
        component: CachePanel,
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerSettings({
        id: 'diagnostics',
        title: '诊断', icon: InfoIcon,
        order: 70,
        keywords: ['检测索引', '导出诊断报告', '任务', '逻辑处理器', '查询耗时', '运行环境'],
        component: DiagnosticsPanel,
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerSettings({
        id: 'backup',
        title: '设置备份', icon: ArchiveIcon,
        order: 80,
        keywords: ['导入设置', '导出设置', '备份'],
        component: BackupPanel,
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerTitleAction({
        id: 'settings',
        label: '设置',
        render: () => createElement(SettingsButton, { ctx }),
      }),
    );
  },
};

export default settingsPlugin;
