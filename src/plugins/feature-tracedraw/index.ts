import type { FrontendPluginDefinition } from '@core/kernel/types';
import { TraceDrawSettingsPanel } from './components/TraceDrawSettingsPanel';
import { createTraceDrawClientService } from './logic/service';
import { traceDrawManifest } from './manifest';

export const featureTraceDrawPlugin: FrontendPluginDefinition = {
  manifest: traceDrawManifest,
  inject: ['bridge', 'ui', 'tasks'],
  apply(ctx) {
    const service = createTraceDrawClientService(ctx);
    ctx.set('tracedraw', service);
    ctx.effect(() => () => {
      if (ctx.get('tracedraw') === service) {
        ctx.set('tracedraw', undefined);
      }
    });

    if (ctx.bridge.isTauri()) {
      ctx.effect(() =>
        ctx.ui.registerSettings({
          id: 'tracedraw-tool',
          title: 'CDR / TraceDraw 工具',
          keywords: ['CDR', 'TraceDraw', 'MCP', '矢量', '模板', '转曲'],
          order: 46,
          component: TraceDrawSettingsPanel,
        }),
      );
    }
  },
};

export default featureTraceDrawPlugin;
