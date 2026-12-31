/** Declarative package contract. Only thumbnail/preview are wired in host v1. */
export type ExtensionCapabilityKind = 'thumbnail' | 'preview' | 'tool' | 'inspector' | 'background';

export interface ExtensionCapability {
  kind: ExtensionCapabilityKind;
  /** File extensions, lowercase, no leading period in installed manifests. */
  extensions?: string[];
}

export interface ExtensionManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description?: string | null;
  worker: { entry: string };
  capabilities: ExtensionCapability[];
}

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  enabled: boolean;
  active: boolean;
  error?: string | null;
}
