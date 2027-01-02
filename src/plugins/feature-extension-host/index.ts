import type { FrontendPluginDefinition } from '@core/kernel/types';
import { createElement } from 'react';
import { InteractivePreviewOutlet } from './components/InteractivePreviewOutlet';
import { FileInspectorOutlet } from '@core/file-tools/FileInspectorOutlet';
import { fileExtensionOf } from '@core/services/assetMedia.service';
import { isDiskEntry } from '@shared/diskEntry';
import { FileModelPreviewPanel } from './components/FileModelPreviewPanel';
import { ToolReportPanel } from './components/ToolReportPanel';
import { PuzzleIcon } from '@shared/icons';
import { extensionHostManifest } from './manifest';
import { ExtensionHostService } from './logic/service';
import { ExtensionSettings } from './components/ExtensionSettings';
import { ExtensionBackgroundRules } from './components/ExtensionBackgroundRules';

export const featureExtensionHost: FrontendPluginDefinition = {
  manifest: extensionHostManifest,
  inject: ['bridge', 'ui', 'assetMedia', 'floatingPanels', 'tasks'],
  apply(ctx) {
    const host = new ExtensionHostService(ctx);
    ctx.set('extensionHost', host);
    ctx.effect(() => () => {
      host.dispose();
      if (ctx.get('extensionHost') === host) ctx.set('extensionHost', undefined);
    });
    ctx.effect(() => ctx.ui.registerOmniModal({ id: 'extension-host-tool-report', order: 80, component: ToolReportPanel }));
    ctx.effect(() => ctx.ui.registerOmniModal({ id: 'extension-host-model-preview', order: 81, component: FileModelPreviewPanel }));
    ctx.effect(() => ctx.assetMedia.registerInspectorSection({
      id: 'extension-host-file-inspectors', order: 200,
      match: entry => Boolean(entry.sourcePath && !entry.fileMeta?.isDirectory &&
        (!entry.diskIdentity?.status || entry.diskIdentity.status === 'online') &&
        ctx.assetMedia.getFileInspectors(fileExtensionOf(entry.sourcePath)).length),
      component: ({ entry }) => createElement(FileInspectorOutlet, { ctx, path: entry.sourcePath, revision: entry.updatedAt }),
    }));
    // Canvas inspector is optional. Its own Cordis service controls this slot's lifetime.
    ctx.inject(['inspectorFields'], scope => {
      scope.effect(() => scope.inspectorFields.register({
        id: 'extension-host-interactive-previews', order: 199,
        component: ({ ctx, item }) => item.kind !== 'folder' && isDiskEntry(item)
          ? createElement(InteractivePreviewOutlet, { ctx, path: item.sourcePath, title: item.title, revision: String(item.metadata.mtimeMs ?? 0) }) : null,
      }));
      scope.effect(() => scope.inspectorFields.register({
        id: 'extension-host-file-inspectors', order: 200,
        component: ({ ctx, item }) => item.kind !== 'folder' && isDiskEntry(item)
          ? createElement(FileInspectorOutlet, { ctx, path: item.sourcePath, revision: String(item.metadata.mtimeMs ?? 0) }) : null,
      }));
    });
    ctx.effect(() => ctx.ui.registerWorkspaceContribution({
      id: 'extension-host-background-rules', region: 'task-panel', workspaces: ['browse', 'project', 'library', 'archive'],
      order: 80, component: ExtensionBackgroundRules,
    }));
    ctx.effect(() => ctx.ui.registerSettings({
      id: 'feature-extension-host',
      title: '功能扩展',
      icon: PuzzleIcon,
      order: 48,
      description: '从内置 GitHub 仓库安装、更新，也可管理本地 ZIP 扩展。',
      keywords: ['GitHub', '扩展仓库', 'ZIP', '扩展', '安装', '插件', '预览', '缩略图', '卸载', '更新', '后台任务', '检查器', '文件工具'],
      component: ExtensionSettings,
    }));
    void host.refresh();
  },
};
export default featureExtensionHost;
