import { FileTextIcon, PuzzleIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import {
  ReviewDeckPanel,
  ReviewDeckToolbarButton,
} from './components/ReviewDeckPanel';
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
        id: 'review-deck.toolbar',
        icon: FileTextIcon, groupIcon: PuzzleIcon,
        region: 'toolbar',
        workspaces: ['project'],
        group: '工作室工具',
        order: 37,
        component: ({ ctx: innerCtx }) => ReviewDeckToolbarButton({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'review-deck.panel',
        region: 'dialog',
        workspaces: ['project'],
        order: 37,
        component: ({ ctx: innerCtx }) => ReviewDeckPanel({ ctx: innerCtx }),
      }),
    );
  },
};

export default featureReviewDeckPlugin;
