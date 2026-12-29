import type { FrontendPluginDefinition } from '@core/kernel/types';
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
  },
};

export default featureTraceDrawPlugin;
