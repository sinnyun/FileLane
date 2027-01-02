/** Declarative package contract shared by the native host and safe WebView contributions. */
export type ExtensionCapabilityKind = 'thumbnail' | 'preview' | 'tool' | 'inspector' | 'background' | 'template_scan';

export interface ExtensionCapability {
  kind: ExtensionCapabilityKind;
  id?: string | null;
  label?: string | null;
  /** Mesh viewer opt-in; only valid for preview capabilities with protocol version 3 or 4. */
  previewMode?: 'mesh' | null;
  /** File extensions, lowercase, no leading period in installed manifests. */
  extensions?: string[];
}

export interface ExtensionManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description?: string | null;
  worker: { entry: string; protocolVersion?: 1 | 2 | 3 | 4 | 5 | null };
  capabilities: ExtensionCapability[];
}

/** Explicit user choice; protocol 5 is a dedicated read-only template scanner. */
export interface TemplateScanSelection { id: string; capabilityId: string }

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  enabled: boolean;
  active: boolean;
  error?: string | null;
}


export interface ExtensionField {
  label: string;
  value: string | number | boolean | null;
  unit?: string | null;
}
export interface ExtensionReport {
  summary?: string | null;
  fields: ExtensionField[];
}
export interface ExtensionGroup {
  extensionId: string;
  capabilityId: string;
  label: string;
}
export interface ExtensionInspectorGroup extends ExtensionGroup {
  report?: ExtensionReport | null;
  error?: string | null;
  cached?: boolean;
}
export interface ExtensionToolResult extends ExtensionGroup {
  report: ExtensionReport;
}
export type BackgroundTrigger = 'interval' | 'on_change' | 'manual';
export interface ExtensionBackgroundConfig {
  enabled: boolean;
  paths: string[];
  intervalSeconds: number;
  trigger: BackgroundTrigger;
}
export interface ExtensionBackgroundJob extends ExtensionGroup, ExtensionBackgroundConfig {
  running: boolean;
  lastRunAt?: string | null;
  lastReport?: ExtensionReport | null;
  error?: string | null;
}
export interface ExtensionCatalogEntry {
  id: string;
  name: string;
  version: string;
  platform: string;
  sha256: string;
  sizeBytes: number;
  tag: string;
  asset: string;
}
export interface ExtensionCatalog {
  repositoryUrl: string;
  checkedAt: number;
  stale: boolean;
  warning?: string | null;
  extensions: ExtensionCatalogEntry[];
}
export interface ExtensionFileTarget { path: string; name: string }
