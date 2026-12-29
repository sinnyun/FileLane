import type { FrontendPluginDefinition } from '@core/kernel/types';
import { branchItem } from '@core/services/branchItem';
import { featureBranchManifest } from './manifest';
import { registerBranchMenu } from './logic/menu';

export const featureBranchPlugin: FrontendPluginDefinition = {
  manifest: featureBranchManifest,
  inject: ['canvasState', 'ui'],
  apply(ctx) {
    return registerBranchMenu(ctx, (id) => branchItem(ctx, id));
  },
};
export default featureBranchPlugin;
