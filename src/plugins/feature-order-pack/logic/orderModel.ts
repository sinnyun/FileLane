import type { MaterialSummary } from '@shared/domain';
import type { OrderItemRow } from '../types';

export function createEmptyOrderRow(overrides: Partial<OrderItemRow> = {}): OrderItemRow {
  return {
    id: `ord-${crypto.randomUUID()}`,
    enabled: true,
    name: '新下单物料',
    widthMm: 0,
    heightMm: 0,
    quantity: 1,
    unit: '套',
    material: '',
    note: '',
    productionFiles: [],
    previewScreenshots: [],
    convertToCurves: true,
    autoAnnotate: true,
    ...overrides,
  };
}

export function appendUniquePaths(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(existing);
  const out = [...existing];
  for (const raw of incoming) {
    const p = raw.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

export function buildOrderRowsFromMaterials(
  materials: readonly MaterialSummary[],
  rootPath: string,
): OrderItemRow[] {
  const sep = rootPath.includes('\\') ? '\\' : '/';
  const cleanRoot = rootPath.replace(/[\\/]+$/, '');
  const toFull = (rel: string | null) =>
    rel ? `${cleanRoot}${sep}${rel.replace(/[\\/]+/g, sep)}` : null;

  return materials
    .filter((m) => !m.isAuxiliary || m.hasProduction || m.hasOrder)
    .map((m) => {
      const prod = toFull(m.latestProductionRelPath ?? m.latestOrderRelPath ?? m.latestDesignRelPath);
      return createEmptyOrderRow({
        name: m.name,
        productionFiles: prod ? [prod] : [],
      });
    });
}

export function formatOrderFilenamePreview(index: number, row: OrderItemRow): string {
  const seq = String(index + 1).padStart(2, '0');
  const name = row.name.trim() || '未命名';
  const size = row.widthMm > 0 && row.heightMm > 0 ? `_${row.widthMm}x${row.heightMm}mm` : '';
  const qty = `${Math.max(1, row.quantity)}${row.unit.trim() || '套'}`;
  return `${seq}_${name}${size}_${qty}`;
}
