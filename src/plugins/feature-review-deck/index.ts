import { FileTextIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { ReviewDeckPanel } from './components/ReviewDeckPanel';
import { reviewDeckManifest } from './manifest';
import type { ReviewDeckService } from './types';

function createReviewDeckService(): ReviewDeckService {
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

export const featureReviewDeckPlugin: FrontendPluginDefinition = {
  manifest: reviewDeckManifest,
  inject: ['bridge', 'ui', 'canvasState', 'tasks'],
  apply(ctx) {
    const service = createReviewDeckService();
    ctx.set('reviewDeck', service);
    ctx.effect(() => () => {
      if (ctx.get('reviewDeck') === service) {
        ctx.set('reviewDeck', undefined);
      }
    });

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'review-deck.tab',
        icon: FileTextIcon,
        label: '审阅合 PDF',
        region: 'studio-tab',
        workspaces: ['studio'],
        order: 37,
        component: ({ ctx: innerCtx }) => ReviewDeckPanel({ ctx: innerCtx, embedded: true }),
      }),
    );
  },
};

export default featureReviewDeckPlugin;
