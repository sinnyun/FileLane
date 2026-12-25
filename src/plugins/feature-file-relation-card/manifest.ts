import type { PluginManifest } from '@core/kernel/types';

export const featureFileRelationCardManifest: PluginManifest = {
  id: 'feature-file-relation-card',
  name: 'File Relation Cards (Schema Ports)',
  version: '0.1.0',
  category: 'feature',
  description:
    'Turns file items into structured schema cards (layers, tags, references, exports) with labeled per-row ports and validates field-level port connections (React Flow UI DatabaseSchemaNode style).',
  defaultEnabled: true,
};
