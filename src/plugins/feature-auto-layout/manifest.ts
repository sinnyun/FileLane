import type { PluginManifest } from '@core/kernel/types';

export const featureAutoLayoutManifest: PluginManifest = {
  id: 'feature-auto-layout',
  name: 'Auto Layout Engine',
  version: '0.1.0',
  category: 'feature',
  description:
    'Nine auto layout algorithms: RealFlow layered/tree/force/radial/grid, ELK nested containers, d3-hierarchy variable-size tidy tree, entitree-flex multi-parent tree, and dagre variable-size cards. Single undoable commit with viewport fit.',
  defaultEnabled: true,
};
