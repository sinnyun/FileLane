import type { CardPortLike, RelationCardModelLike } from './services';

/**
 * Port-type colors mirror the `feature-file-relation-card` schema vocabulary
 * (`asset / layer / meta / entry / output`). Duplicated as plain constants
 * because plugins must not import each other.
 */
export const SCHEMA_PORT_COLORS: Record<string, string> = {
  asset: '#f472b6',
  layer: '#60a5fa',
  meta: '#fbbf24',
  entry: '#34d399',
  output: '#c084fc',
};

export const SCHEMA_DEFAULT_PORT_COLOR = '#94a3b8';

export const SCHEMA_HEADER_HEIGHT = 36;
export const SCHEMA_ROW_HEIGHT = 30;
export const SCHEMA_FOOTER_PADDING = 14;
export const SCHEMA_MIN_CARD_HEIGHT = 80;

export interface SchemaCardPortLayout {
  id: string;
  label: string;
  dataType: string;
  kind: 'source' | 'target';
  color: string;
  /** Vertical center of the handle relative to the node's top edge. */
  top: number;
}

export interface SchemaCardRowLayout {
  id: string;
  label: string;
  value: string;
  top: number;
  height: number;
  ports: SchemaCardPortLayout[];
}

export interface SchemaCardLayout {
  title: string;
  kindLabel: string;
  subtitle: string;
  headerHeight: number;
  rowHeight: number;
  height: number;
  rows: SchemaCardRowLayout[];
  /** Default `in` handle (positioned in the header). */
  defaultInput: SchemaCardPortLayout | null;
  /** Default `out` handle (positioned in the header). */
  defaultOutput: SchemaCardPortLayout | null;
}

export function schemaPortColor(dataType: string): string {
  return SCHEMA_PORT_COLORS[dataType] ?? SCHEMA_DEFAULT_PORT_COLOR;
}

function toPortLayout(port: CardPortLike, top: number): SchemaCardPortLayout {
  return {
    id: port.id,
    label: port.label,
    dataType: port.dataType,
    kind: port.kind,
    color: schemaPortColor(port.dataType),
    top,
  };
}

/**
 * Computes the per-row handle offsets and total card height for a schema card
 * rendered from a `feature-file-relation-card` model. Pure so it can be unit
 * tested without React Flow.
 */
export function buildSchemaCardLayout(model: RelationCardModelLike): SchemaCardLayout {
  const headerCenter = SCHEMA_HEADER_HEIGHT / 2;
  const rows: SchemaCardRowLayout[] = model.rows.map((row, index) => {
    const top = SCHEMA_HEADER_HEIGHT + index * SCHEMA_ROW_HEIGHT;
    const center = top + SCHEMA_ROW_HEIGHT / 2;
    return {
      id: row.id,
      label: row.label,
      value: row.value,
      top,
      height: SCHEMA_ROW_HEIGHT,
      ports: row.ports.map((port) => toPortLayout(port, center)),
    };
  });

  const defaultInputPort =
    model.inputPorts.find((port) => port.id === model.defaultTargetHandleId) ?? null;
  const defaultOutputPort =
    model.outputPorts.find((port) => port.id === model.defaultSourceHandleId) ?? null;

  const naturalHeight =
    SCHEMA_HEADER_HEIGHT + rows.length * SCHEMA_ROW_HEIGHT + SCHEMA_FOOTER_PADDING;
  return {
    title: model.title,
    kindLabel: model.kindLabel,
    subtitle: model.subtitle,
    headerHeight: SCHEMA_HEADER_HEIGHT,
    rowHeight: SCHEMA_ROW_HEIGHT,
    height: Math.max(SCHEMA_MIN_CARD_HEIGHT, naturalHeight),
    rows,
    defaultInput: defaultInputPort ? toPortLayout(defaultInputPort, headerCenter) : null,
    defaultOutput: defaultOutputPort ? toPortLayout(defaultOutputPort, headerCenter) : null,
  };
}

/** True when a schema card layout exposes the default `in`/`out` handles. */
export function hasDefaultSchemaPorts(layout: SchemaCardLayout): boolean {
  return layout.defaultInput !== null && layout.defaultOutput !== null;
}
