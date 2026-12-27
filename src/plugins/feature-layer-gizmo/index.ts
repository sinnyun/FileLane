import type { FrontendPluginDefinition } from '@core/kernel/types';
import { LayerGizmoOverlay } from './components/LayerGizmoOverlay';
import { featureLayerGizmoManifest } from './manifest';

export const featureLayerGizmoPlugin: FrontendPluginDefinition = {
  manifest: featureLayerGizmoManifest,
  apply(ctx) {
    ctx.effect(() => {
      const disposeOverlay = ctx.ui.registerCanvasOverlay({
        id: 'layer-gizmo-overlay',
        order: 50,
        space: 'world',
        component: LayerGizmoOverlay,
      });

      return () => {
        disposeOverlay();
      };
    });
  },
};
