import { FolderPlusIcon, PuzzleIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import {
  ProjectScaffoldPanel,
  ProjectScaffoldToolbarButton,
} from './components/ProjectScaffoldPanel';
import { projectScaffoldManifest } from './manifest';
import type { ProjectScaffoldService } from './types';

function createProjectScaffoldService(): ProjectScaffoldService {
  let open = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  return {
    isOpen: () => open,
    openPanel: () => {
      open = true;
      notify();
    },
    closePanel: () => {
      if (!open) return;
      open = false;
      notify();
    },
    togglePanel: () => {
      open = !open;
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const featureProjectScaffoldPlugin: FrontendPluginDefinition = {
  manifest: projectScaffoldManifest,
  inject: {
    bridge: { required: true },
    ui: { required: true },
    canvasState: { required: true },
    tasks: { required: true },
    publicArchive: { required: false },
  },
  apply(ctx) {
    const service = createProjectScaffoldService();
    ctx.set('projectScaffold', service);
    ctx.effect(() => () => {
      if (ctx.get('projectScaffold') === service) {
        ctx.set('projectScaffold', undefined);
      }
    });

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'project-scaffold.toolbar',
        icon: FolderPlusIcon, groupIcon: PuzzleIcon,
        region: 'toolbar',
        workspaces: ['project'],
        group: '工作室工具',
        order: 36,
        component: ({ ctx: innerCtx }) => ProjectScaffoldToolbarButton({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'project-scaffold.panel',
        region: 'dialog',
        workspaces: ['project'],
        order: 36,
        component: ({ ctx: innerCtx }) => ProjectScaffoldPanel({ ctx: innerCtx }),
      }),
    );
  },
};

export default featureProjectScaffoldPlugin;
