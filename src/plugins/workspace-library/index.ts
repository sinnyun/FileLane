import { librarySettings } from './settings';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { LibraryToolsSettings } from './components/LibraryToolsSettings';
import { LibraryWorkspace } from './components/LibraryWorkspace';
import { libraryManifest } from './manifest';
export { LibraryWorkspace };
export const workspaceLibraryPlugin: FrontendPluginDefinition = {
  inject: ['bridge', 'ui', 'workspace'],
  settings: librarySettings,
  manifest: libraryManifest,
  apply(ctx) {
    if (ctx.bridge.isTauri())
      ctx.effect(() =>
        ctx.ui.registerSettings({
          id: 'library-tools',
          title: '归档工具',
          keywords: ['压缩', '虚拟挂载', '虚拟盘', 'WinFsp', 'zpaqfranz'],
          order: 45,
          component: LibraryToolsSettings,
        }),
      );
    ctx.effect(() =>
      ctx.workspace.registerWorkspace(libraryManifest.id, {
        id: libraryManifest.id,
        label: libraryManifest.name,
        standalone: true,
        component: LibraryWorkspace,
      }),
    );
  },
};

export default workspaceLibraryPlugin;
