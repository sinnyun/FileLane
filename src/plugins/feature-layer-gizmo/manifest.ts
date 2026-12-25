import type { PluginManifest } from '@core/kernel/types';

export const featureLayerGizmoManifest: PluginManifest = {
  id: 'feature-layer-gizmo',
  name: 'Layer Transform Gizmo',
  version: '0.1.0',
  category: 'feature',
  description:
    'Engine-agnostic selection overlay with bounding box, corner resize handles, size HUD, and multi-item alignment actions.',
  defaultEnabled: true,
};
