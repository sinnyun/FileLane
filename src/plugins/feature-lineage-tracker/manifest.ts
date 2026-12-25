import type { PluginManifest } from '@core/kernel/types';

export const featureLineageTrackerManifest: PluginManifest = {
  id: 'feature-lineage-tracker',
  name: 'Lineage & Version Tracker',
  version: '0.1.0',
  category: 'feature',
  description:
    'Data-lineage highlight for version trees: walks CanvasRelations upstream/downstream from the selection, dims unrelated nodes and marks the full ancestor/descendant chain.',
  defaultEnabled: true,
};
