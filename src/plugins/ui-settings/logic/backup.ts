import type { SettingField, SettingsSection } from '@core/services/ui.service';
import { fileSections } from '@core/services/filePreferences';

// Never serialize the workspace store, shell integration, credentials or tool paths.
const portable = new Set([
  'ui-theme',
  'browser',
  'browser-tabs',
  'project-layout',
  'workspace-library',
  'workspace-reactflow',
  'file-performance',
  ...fileSections.map((s) => s.id),
]);
const format = 'filelane.preferences';

function fieldsOf(section: SettingsSection) {
  return (section.fields ?? []).filter(
    (f) => section.id !== 'project-layout' || f.type === 'toggle',
  );
}
export function exportSettings(sections: readonly SettingsSection[]) {
  const data: Record<string, unknown> = {};
  for (const s of sections) {
    if (!portable.has(s.id)) continue;
    data[s.id] = s.backup
      ? s.backup.read()
      : Object.fromEntries(fieldsOf(s).map((f) => [f.label, f.value]));
  }
  return { format, version: 1, data };
}

function prepareField(f: SettingField, value: unknown) {
  if (f.type === 'toggle' && typeof value === 'boolean') return () => f.change(value);
  if (f.type === 'select' && typeof value === 'string' && f.options.some((o) => o.id === value))
    return () => f.change(value);
  if (
    f.type === 'range' &&
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= f.min &&
    value <= f.max
  )
    return () => f.change(value);
  throw new Error('配置值无效 · ' + f.label);
}
function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

export function prepareImport(raw: string, sections: readonly SettingsSection[]) {
  const parsed: unknown = JSON.parse(raw);
  if (!record(parsed) || parsed.format !== format || parsed.version !== 1 || !record(parsed.data))
    throw new Error('不支持的设置文件或版本');
  const updates: (() => void)[] = [];
  const names: string[] = [];
  let skipped = 0;
  for (const [id, data] of Object.entries(parsed.data)) {
    if (!portable.has(id)) throw new Error('存在不支持的设置分类');
    const section = sections.find((s) => s.id === id);
    if (!section) {
      skipped++;
      continue;
    }
    if (!record(data)) throw new Error('分类格式错误');
    if (section.backup) updates.push(section.backup.prepare(data));
    else {
      const fields = fieldsOf(section);
      // A profile also initializes dependent options, so apply it before individual overrides.
      const values = Object.entries(data);
      if (values.some(([key]) => !fields.some((f) => f.label === key)))
        throw new Error('包含未知选项 · ' + section.title);
      for (const field of fields) {
        if (Object.hasOwn(data, field.label)) updates.push(prepareField(field, data[field.label]));
      }
    }
    names.push(section.title);
  }
  if (!updates.length) throw new Error('没有可导入的设置');
  return { names, skipped, apply: () => updates.forEach((change) => change()) };
}

export function downloadJson(name: string, value: unknown) {
  const href = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = href;
  link.download = name + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
