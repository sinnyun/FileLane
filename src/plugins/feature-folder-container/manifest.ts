import type { PluginManifest } from '@core/kernel/types';

export const featureFolderContainerManifest: PluginManifest = {
  id: 'feature-folder-container',
  name: 'Collapsible Folder Containers',
  version: '0.1.0',
  category: 'feature',
  description:
    'Sub-flow containers & swimlanes: collapse a folder/group to hide its descendants (with live child count), proxy dangling relations onto the container edge, compute collapsed bounds, and arrange staged items into horizontal/vertical swimlane tracks.',
  defaultEnabled: true,
};
