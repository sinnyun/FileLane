import type { ExtensionRecord, ExtensionCapabilityKind } from '@shared/extensionHost';

export function capabilityExtensions(record: ExtensionRecord, kind: ExtensionCapabilityKind): string[] {
  return [...new Set(record.manifest.capabilities
    .filter(capability => capability.kind === kind)
    .flatMap(capability => capability.extensions ?? [])
    .map(ext => ext.trim().replace(/^\./, '').toLowerCase())
    .filter(Boolean))].sort();
}
