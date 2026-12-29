import { librarySettings } from './settings';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { LibraryWorkspace } from './components/LibraryWorkspace';
import { libraryManifest } from './manifest';
export { LibraryWorkspace };
export const workspaceLibraryPlugin: FrontendPluginDefinition = {
  inject: ['bridge', 'ui', 'workspace'],
  settings: librarySettings,
  manifest: libraryManifest,
  apply(ctx) {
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
