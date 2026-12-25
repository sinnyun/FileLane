import type { Context } from 'cordis';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { InspectorPanel } from './components/InspectorPanel';
import { uiInspectorManifest } from './manifest';

export const uiInspectorPlugin: FrontendPluginDefinition = {
  manifest: uiInspectorManifest,
  apply(ctx: Context): void {
    ctx.effect(() =>
      ctx.ui.registerSidebarPanel({
        id: 'ui-inspector-panel',
        title: 'Inspector',
        order: 10,
        component: InspectorPanel,
      }),
    );
  },
};

export type { InspectorViewModel } from './types';
export { formatFileSize, formatLodLabel, parseNumericInput, buildInspectorViewModel } from './logic/inspector';
export { InspectorPanel } from './components/InspectorPanel';
export { uiInspectorManifest } from './manifest';
