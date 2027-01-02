import type { ExtensionRecord, ExtensionCapabilityKind } from '@shared/extensionHost';

function supportedKind(record: ExtensionRecord, kind: ExtensionCapabilityKind) {
  const version = record.manifest.worker.protocolVersion ?? 1;
  if (version === 5 || kind === 'template_scan') return version === 5 && kind === 'template_scan';
  return kind === 'thumbnail' || kind === 'preview' || version >= 2;
}

export function capabilityExtensions(record: ExtensionRecord, kind: ExtensionCapabilityKind): string[] {
  if (!supportedKind(record, kind)) return [];
  return [...new Set(record.manifest.capabilities
    .filter(capability => capability.kind === kind)
    .flatMap(capability => capability.extensions ?? [])
    .map(ext => ext.trim().replace(/^\./, '').toLowerCase())
    .filter(Boolean))].sort();
}

export function capabilityDescriptors(record: ExtensionRecord, kind: ExtensionCapabilityKind) {
  if (!supportedKind(record, kind)) return [];
  return record.manifest.capabilities.filter(capability => capability.kind === kind).map(capability => ({
    capabilityId: capability.id || kind,
    label: capability.label || record.manifest.name,
    extensions: [...new Set((capability.extensions ?? []).map(ext => ext.trim().replace(/^\./, '').toLowerCase()).filter(Boolean))].sort(),
  }));
}
