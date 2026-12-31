import type { ExtensionRecord, ExtensionCapabilityKind } from '@shared/extensionHost';

export function capabilityExtensions(record: ExtensionRecord, kind: ExtensionCapabilityKind): string[] {
  return [...new Set(record.manifest.capabilities
    .filter(capability => capability.kind === kind)
    .flatMap(capability => capability.extensions ?? [])
    .map(ext => ext.trim().replace(/^\./, '').toLowerCase())
    .filter(Boolean))].sort();
}

export function capabilityDescriptors(record: ExtensionRecord, kind: ExtensionCapabilityKind) {
  if (!['thumbnail', 'preview'].includes(kind) && (record.manifest.worker.protocolVersion ?? 1) < 2) return [];
  return record.manifest.capabilities.filter(capability => capability.kind === kind).map(capability => ({
    capabilityId: capability.id || kind,
    label: capability.label || record.manifest.name,
    extensions: [...new Set((capability.extensions ?? []).map(ext => ext.trim().replace(/^\./, '').toLowerCase()).filter(Boolean))].sort(),
  }));
}
