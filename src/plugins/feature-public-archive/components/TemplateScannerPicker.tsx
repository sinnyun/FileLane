import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { preference } from '@core/services/preference';
import type { ExtensionRecord, TemplateScanSelection } from '@shared/extensionHost';
import { extractFileExtension } from '@shared/publicArchiveNode';

const BUILTIN = '';
const EMPTY: readonly ExtensionRecord[] = [];
const savedScanner = preference<string>('filelane.templateScanner.v1', BUILTIN, raw =>
  /^[a-z0-9][a-z0-9._-]{0,79}:[a-z0-9_-]{1,80}$/.test(raw) ? raw : BUILTIN);
const valueFor = (s: TemplateScanSelection) => s.id + ':' + s.capabilityId;

export function templateScannerOptions(records: readonly ExtensionRecord[]) {
  return records.flatMap(record => {
    if (!record.enabled || !record.active || record.error ||
      record.manifest.worker.protocolVersion !== 5 || record.manifest.capabilities.length !== 1) return [];
    const capability = record.manifest.capabilities[0];
    if (capability?.kind !== 'template_scan' || !capability.id ||
      capability.extensions?.length !== 1 || capability.extensions[0] !== 'tdraw') return [];
    return [{ selection: { id: record.manifest.id, capabilityId: capability.id }, label: record.manifest.name }];
  });
}

/** The installed package list stays owned by the existing Cordis extension host. */
export function useTemplateScanner(ctx: Context, path?: string | null) {
  // Core UI contributions refresh the optional parent service when it is
  // enabled or disposed; the live host remains the authoritative package list.
  useSyncExternalStore(cb => ctx.ui?.subscribe?.(cb) ?? (() => {}),
    () => ctx.extensionHost, () => undefined);
  const host = ctx.extensionHost;
  const records = useSyncExternalStore(cb => host?.subscribe(cb) ?? (() => {}),
    () => host?.getSnapshot().records ?? EMPTY, () => EMPTY);
  const [saved, setSaved] = savedScanner.useValue();
  const options = templateScannerOptions(records);
  const supports = extractFileExtension(path ?? '') === 'tdraw';
  const chosen = supports ? options.find(o => valueFor(o.selection) === saved) : undefined;
  return {
    selection: chosen?.selection,
    picker: supports ? (
      <label className="fl-template-scanner-picker" title="仅扫描 .tdraw 的模板槽位，不打开 TraceDraw 或修改文件">
        <span>扫描器 </span>
        <select aria-label="模板槽位扫描器" value={chosen ? valueFor(chosen.selection) : BUILTIN}
          onChange={e => setSaved(e.target.value)}>
          <option value={BUILTIN}>内置扫描器</option>
          {options.map(o => <option key={valueFor(o.selection)} value={valueFor(o.selection)}>{o.label}（扩展）</option>)}
        </select>
        {saved && !chosen && <small>原扩展不可用，当前使用内置扫描器。</small>}
        {!options.length && !saved && <small>可在插件管理中安装并启用模板扫描扩展。</small>}
      </label>
    ) : null,
  };
}
