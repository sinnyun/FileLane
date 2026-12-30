import { CopyIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { OrderPackPanel } from './components/OrderPackPanel';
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
        id: 'order-pack.tab',
        icon: CopyIcon,
        label: '下单整理',
        region: 'studio-tab',
        workspaces: ['studio'],
        order: 38,
        component: ({ ctx: innerCtx }) => OrderPackPanel({ ctx: innerCtx, embedded: true }),
      }),
    );
  },
};

export default featureOrderPackPlugin;
