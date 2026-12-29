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
export function collectDynamicSlots(
  rows: readonly ScaffoldRow[],
  templates: readonly PublicArchiveEntry[],
): TemplateSlotDescriptor[] {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const out: TemplateSlotDescriptor[] = [];

  for (const row of rows) {
    if (row.outputFormat !== 'cdr' || !row.templateId) continue;
    const tpl = byId.get(row.templateId);
    if (!tpl?.templateSlots) continue;
    for (const slot of tpl.templateSlots) {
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
    return { ...row, values: nextValues };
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
