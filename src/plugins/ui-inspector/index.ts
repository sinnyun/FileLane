import { InfoIcon } from '@shared/icons';
import type { Context } from 'cordis';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { InspectorPanel } from './components/InspectorPanel';
import { uiInspectorManifest } from './manifest';

export const uiInspectorPlugin: FrontendPluginDefinition = {
  inject: ['canvasState', 'ui'],
  manifest: uiInspectorManifest,
  apply(ctx: Context): void {
    ctx.set('inspectorFields', {
      register: (slot) => ctx.ui.registerInspectorField(slot),
    });
    ctx.effect(() =>
      ctx.ui.registerSidebarPanel({
        id: 'ui-inspector-panel',
        title: '检查器', icon: InfoIcon,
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

export default uiInspectorPlugin;
