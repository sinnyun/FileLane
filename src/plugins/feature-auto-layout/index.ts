import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { AutoLayoutControls } from './components/AutoLayoutControls';
import {
  createAutoLayoutController,
  disposeAutoLayoutController,
} from './logic/controller';
import { featureAutoLayoutManifest } from './manifest';

export const featureAutoLayoutPlugin: FrontendPluginDefinition = {
  manifest: featureAutoLayoutManifest,
  apply(ctx) {
    const controller = createAutoLayoutController(ctx);

    ctx.effect(() => {
      const disposers: Array<() => void> = [
        ctx.ui.registerToolbarAction({
          id: 'auto-layout-controls',
          label: 'Auto Layout',
          order: 60,
          render: () => createElement(AutoLayoutControls, { ctx }),
        }),
        ctx.ui.registerContextMenuItem({
          id: 'auto-layout-run',
          label: 'Layout Selection',
          order: 40,
          hint: 'Auto Layout',
          onSelect: (ids) => {
            void controller.runLayout(ids).catch((err: unknown) => {
              console.warn('[feature-auto-layout] Layout selection failed:', err);
            });
          },
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeAutoLayoutController(ctx);
      };
    });
  },
};

export { featureAutoLayoutManifest } from './manifest';
export { AutoLayoutControls } from './components/AutoLayoutControls';
export {
  createAutoLayoutController,
  disposeAutoLayoutController,
  getAutoLayoutController,
  getAutoLayoutSnapshot,
} from './logic/controller';
export {
  DEFAULT_FORCE_ITERATIONS,
  DEFAULT_FORCE_LINK_DISTANCE,
  DEFAULT_NODE_GAP,
  DEFAULT_RANK_GAP,
  applyAutoLayout,
  buildAutoLayoutPatches,
  computeAutoLayout,
  computeD3TreeLayout,
  computeDagreLayout,
  computeEntitreeLayout,
  computeForceLayout,
  computeGridLayout,
  computeLayeredLayout,
  computeRadialLayout,
  computeTreeLayout,
  isFinitePosition,
  resolveDirection,
} from './logic/layouts';
export { computeElkLayout } from './logic/elk';
export type { ElkLayoutOptions, ElkLayoutResult } from './logic/elk';
export {
  AUTO_LAYOUT_ALGORITHMS,
  AUTO_LAYOUT_DIRECTIONS,
  AUTO_LAYOUT_LABELS,
} from './types';
export type {
  AutoLayoutAlgorithm,
  AutoLayoutContextSnapshot,
  AutoLayoutController,
  AutoLayoutDirection,
  AutoLayoutNode,
  AutoLayoutOptions,
  AutoLayoutPatch,
  AutoLayoutRel,
  AutoLayoutResult,
  LayoutInput,
  LayoutPositions,
} from './types';
