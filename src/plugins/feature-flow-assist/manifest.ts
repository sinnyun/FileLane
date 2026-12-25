import type { PluginManifest } from '@core/kernel/types';

export const featureFlowAssistManifest: PluginManifest = {
  id: 'feature-flow-assist',
  name: 'Flow Assist (History, Clipboard & Port Rules)',
  version: '0.1.0',
  category: 'feature',
  description:
    'Pro-level undo/redo shortcuts, Dify-style copy/paste, Figma-style alignment guides, and typed port connection validation powered by RealFlow.',
  defaultEnabled: true,
};
