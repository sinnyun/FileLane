import type { PublicArchiveEntry, TemplateSlotDescriptor } from '@shared/domain';
import type { ScaffoldRow } from '../types';

export const DEFAULT_SCAFFOLD_DIRS = [
  '01_资料',
  '02_平面设计文件',
  '03_导图',
  '04_制作文件',
  '05_下单文件',
] as const;

export function createEmptyScaffoldRow(overrides: Partial<ScaffoldRow> = {}): ScaffoldRow {
  return {
    id: `row-${crypto.randomUUID()}`,
    enabled: true,
    outputFormat: 'cdr',
    templateId: '',
    outputName: '新物料',
    targetSubdir: '02_平面设计文件',
    values: {},
    widthMm: 210,
    heightMm: 297,
    dpi: 150,
    fitToA3: true,
    groupName: '平面物料',
    paletteColors: [],
    ...overrides,
  };
}

/**
 * Merge all unique scripted template slots referenced by the currently active rows.
 * Slots with the same `kind:key` share a single table column so users fill once per row.
 */
export const isNativeTemplate = (entry: PublicArchiveEntry) => /\.tdraw$/i.test(entry.sourcePath ?? '');
export const usesArchive = (row: ScaffoldRow) => row.outputFormat === 'tracedraw' && row.layout === 'archive';

const fields = {
  material: ['主标题', '主图', '几何配图', '主题色', '材质', '工艺', '数量', '备注', '项目名称', '序号'],
  poster: ['主标题', '副标题', '主图', '几何配图', '主题色', '备注', '项目名称'],
  text: ['主标题', '副标题', '主题色'],
};

export function rowSlots(row: ScaffoldRow, template?: PublicArchiveEntry): TemplateSlotDescriptor[] {
  if (row.outputFormat === 'cdr') return template?.templateSlots ?? [];
  if (row.outputFormat !== 'tracedraw' || !row.layout || row.layout === 'blank') return [];
  if (row.layout === 'archive') {
    return (template?.templateSlots ?? []).filter(s => s.kind !== 'frame' && s.layerName === row.groupName);
  }
  return fields[row.layout].map(key => ({
    kind: key === '几何配图' ? 'toggle' : key === '主图' ? 'image' : key === '主题色' ? 'color' : 'text',
    key, label: key, pageIndex: 1, layerName: '', defaultValue: '',
  }));
}

export function layoutValues(row: ScaffoldRow, project: string, index: number) {
  const v = row.values;
  const size = v['尺寸'] || `${row.widthMm} × ${row.heightMm} mm`;
  const title = v['主标题'] || row.outputName;
  return {
    ...v,
    主标题: title, 文本: v['文本'] || title,
    项目名称: v['项目名称'] || project,
    序号: v['序号'] || String(index + 1).padStart(2, '0'),
    尺寸: size,
    规格: v['规格'] || [v['材质'], v['工艺'], size, v['数量'], v['备注']].filter(Boolean).join(' · '),
  };
}

export function collectDynamicSlots(
  rows: readonly ScaffoldRow[],
  templates: readonly PublicArchiveEntry[],
): TemplateSlotDescriptor[] {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const out: TemplateSlotDescriptor[] = [];

  for (const row of rows) {
    for (const slot of rowSlots(row, byId.get(row.templateId))) {
      const id = `${slot.kind}:${slot.key}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(slot);
    }
  }
  return out;
}

export function applyGlobalValuesToRows(
  rows: readonly ScaffoldRow[],
  globalValues: Record<string, string | number | boolean>,
): ScaffoldRow[] {
  const keys = Object.keys(globalValues).filter((k) => {
    const v = globalValues[k];
    return v !== '' && v !== undefined && v !== null;
  });
  if (keys.length === 0) return [...rows];
  return rows.map((row) => {
    const nextValues = { ...row.values };
    for (const k of keys) {
      nextValues[k] = globalValues[k]!;
    }
    return { ...row, values: nextValues, lastResult: undefined };
  });
}

function parseSizePair(raw: string): { widthMm?: number; heightMm?: number } {
  const m = /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i.exec(raw);
  if (!m) return {};
  return { widthMm: Number(m[1]), heightMm: Number(m[2]) };
}

/**
 * Parse pasted manifest lines (tab/comma separated, e.g. from Excel or WeChat):
 * `门头拱门\t3000x1200\t主标题文案`
 */
export function parsePastedManifestRows(
  rawText: string,
  defaultTemplateId = '',
): ScaffoldRow[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((line) => {
    const cols = line.includes('\t')
      ? line.split('\t').map((c) => c.trim())
      : line.split(/[,，]/).map((c) => c.trim());
    const name = cols[0] || '未命名物料';
    const size = cols[1] ? parseSizePair(cols[1]) : {};
    const titleText = cols[2] || name;
    return createEmptyScaffoldRow({
      templateId: defaultTemplateId,
      outputName: name,
      widthMm: size.widthMm ?? 210,
      heightMm: size.heightMm ?? 297,
      values: { 主标题: titleText },
    });
  });
}

export function buildPlannedMaterialNames(
  rows: readonly ScaffoldRow[],
  existing: readonly string[] = [],
): string[] {
  const seen = new Set(existing.map((s) => s.trim()).filter(Boolean));
  const out = [...seen];
  for (const row of rows) {
    if (!row.enabled) continue;
    const name = row.outputName.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}
