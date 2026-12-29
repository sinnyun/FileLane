import {isSystemQuickLookItem,openSystemQuickLook} from '@core/services/quickLook';
import { createElement } from 'react';
import type { Context } from 'cordis';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasItem } from '@shared/domain';
import { getFirstSelectedItem, isCanvasQuickLookTarget, shouldOpenQuickLook } from './logic/hotkey';
import { QuickLookToolbarAction } from './components/QuickLookHint';
import { LightboxOverlay } from './components/LightboxOverlay';
import { uiQuicklookManifest } from './manifest';
import type { QuickLookState } from './types';

export const uiQuicklookPlugin: FrontendPluginDefinition = {
  inject: ['bridge', 'canvasState', 'ui'],
  manifest: uiQuicklookManifest,
  apply(ctx: Context): void {
    const quickLookState: QuickLookState = {
      isOpen: false,
      activeItemId: null,
    };

    const openItem = (item: CanvasItem): void => {
      if (isSystemQuickLookItem(item)) void openSystemQuickLook(ctx,item.sourcePath);
    };

    ctx.effect(() => {
      const unregisterToolbar = ctx.ui.registerToolbarAction({
        id: 'quicklook-open',
        label: '快速预览',
        order: 50,
        render: () => createElement(QuickLookToolbarAction, { ctx, onOpen: openItem }),
      });

      const unregisterLightbox = ctx.ui.registerOmniModal({
        id: `${uiQuicklookManifest.id}-lightbox`,
        order: 20,
        component: LightboxOverlay,
      });

      const disposeTargetListener = ctx.on('quicklook:target-changed', ({ item }) => {
        quickLookState.isOpen = item !== null;
        quickLookState.activeItemId = item?.id ?? null;
      });

      const handleKeyDown = (event: KeyboardEvent): void => {
        if (!shouldOpenQuickLook(event) || !isCanvasQuickLookTarget(event.target)) {
          return;
        }
        const item = getFirstSelectedItem(ctx);
        if (!item) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openItem(item);
      };

      window.addEventListener('keydown', handleKeyDown, true);

      return () => {
        window.removeEventListener('keydown', handleKeyDown, true);
        disposeTargetListener();
        unregisterLightbox();
        unregisterToolbar();
        quickLookState.isOpen = false;
        quickLookState.activeItemId = null;
        void ctx.bridge.invoke('host:close-quicklook', {}).catch(() => {});
      };
    });
  },
};

export type { QuickLookState } from './types';
export { isEditableTarget, shouldOpenQuickLook } from './logic/hotkey';
export { QuickLookHint } from './components/QuickLookHint';
export { uiQuicklookManifest } from './manifest';

export default uiQuicklookPlugin;
