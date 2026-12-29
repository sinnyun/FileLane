import { LayoutGridIcon } from '@shared/icons';
import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { AutoLayoutControls } from './components/AutoLayoutControls';
import {
  createAutoLayoutController,
  disposeAutoLayoutController,
} from './logic/controller';
import { featureAutoLayoutManifest } from './manifest';

export const featureAutoLayoutPlugin: FrontendPluginDefinition = {
  inject: ['canvasState', 'ui'],
  manifest: featureAutoLayoutManifest,
  apply(ctx) {
    const controller = createAutoLayoutController(ctx);

    ctx.effect(() => {
      const disposers: Array<() => void> = [
        ctx.ui.registerToolbarAction({
          id: 'auto-layout-controls',
          group: '布局',
          placement: 'popover',
          label: '自动布局', icon: LayoutGridIcon, groupIcon: LayoutGridIcon,
          order: 60,
          render: () => createElement(AutoLayoutControls, { ctx }),
        }),
        ctx.ui.registerContextMenuItem({
          id: 'auto-layout-run',
          label: '排列所选项目', icon: LayoutGridIcon,
          order: 40,
          hint: '自动布局',
          group: 'layout',
          when: ({ targetIds, allItemCount }) =>
            targetIds.length >= 2 || (targetIds.length === 0 && allItemCount >= 2),
          resolveLabel: ({ targetIds }) =>
            targetIds.length >= 2 ? '排列所选项目' : '排列全部节点',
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

export default featureAutoLayoutPlugin;
