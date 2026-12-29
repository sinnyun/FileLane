import { CopyIcon, PuzzleIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { OrderPackPanel, OrderPackToolbarButton } from './components/OrderPackPanel';
import { orderPackManifest } from './manifest';
import type { OrderPackService } from './types';

function createOrderPackService(): OrderPackService {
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

export const featureOrderPackPlugin: FrontendPluginDefinition = {
  manifest: orderPackManifest,
  inject: ['bridge', 'ui', 'canvasState', 'tasks'],
  apply(ctx) {
    const service = createOrderPackService();
    ctx.set('orderPack', service);
    ctx.effect(() => () => {
      if (ctx.get('orderPack') === service) {
        ctx.set('orderPack', undefined);
      }
    });

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'order-pack.toolbar',
        icon: CopyIcon, groupIcon: PuzzleIcon,
        region: 'toolbar',
        workspaces: ['project'],
        group: '工作室工具',
        order: 38,
        component: ({ ctx: innerCtx }) => OrderPackToolbarButton({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'order-pack.panel',
        region: 'dialog',
        workspaces: ['project'],
        order: 38,
        component: ({ ctx: innerCtx }) => OrderPackPanel({ ctx: innerCtx }),
      }),
    );
  },
};

export default featureOrderPackPlugin;
