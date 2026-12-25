import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { CardFieldRow, CardPortDefinition, RelationCardModel } from '../types';

/**
 * Port type colors shared by the card renderer and the port compatibility
 * validator. Structured (schema) ports let one file link to specific fields of
 * another (ER-diagram / Database Schema Node style).
 */
export const PORT_TYPE_COLORS: Record<CardPortDefinition['dataType'], string> = {
  asset: '#f472b6',
  layer: '#60a5fa',
  meta: '#fbbf24',
  entry: '#34d399',
  output: '#c084fc',
};

export const PORT_TYPE_LABELS: Record<CardPortDefinition['dataType'], string> = {
  asset: '外部资源',
  layer: '图层 / 元素',
  meta: '元数据 / 属性',
  entry: '目录 / 压缩包条目',
  output: '派生输出',
};

/** Port ids used on every card so schema ports and legacy edges coexist. */
export const DEFAULT_INPUT_HANDLE_ID = 'in';
export const DEFAULT_OUTPUT_HANDLE_ID = 'out';

/**
 * Each structured row exposes a symmetric pair of field-level ports:
 *  - `<key>`      target/in handle  (left edge of the row)
 *  - `<key>-out`  source/out handle (right edge of the row)
 * So a relation can point at a specific row from a specific row.
 */
export function rowPorts(
  key: string,
  dataType: CardPortDefinition['dataType'],
): CardPortDefinition[] {
  return [
    { id: key, label: key, dataType, kind: 'target' },
    { id: `${key}-out`, label: key, dataType, kind: 'source' },
  ];
}

function itemKindLabel(kind: CanvasItem['kind']): string {
  switch (kind) {
    case 'image':
      return '图片';
    case 'file':
      return '文件';
    case 'folder':
      return '文件夹';
    case 'archive':
      return '压缩包';
    case 'group':
      return '分组';
    case 'note':
      return '笔记';
  }
}

function formatBytes(raw: unknown): string | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return null;
  }
  if (raw < 1024) {
    return `${Math.round(raw)} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = raw / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`;
}

/**
 * Extracts structured rows for a CanvasItem. Metadata keys that represent
 * relationships are promoted into dedicated rows with their own connection
 * ports so field-level connections can be drawn.
 *
 * Convention: `metadata.refs` / `metadata.link` / `metadata.export` hold
 * comma- or newline-separated target names; `metadata.layers` and
 * `metadata.tags` are promoted to layer/meta rows.
 */
export function buildCardRows(item: CanvasItem): CardFieldRow[] {
  const rows: CardFieldRow[] = [];
  const meta = item.metadata;

  const createdAt = meta.createdAt;
  if (typeof createdAt === 'string' && createdAt.length > 0) {
    rows.push({
      id: 'row-created',
      label: '创建时间',
      value: createdAt,
      ports: [],
    });
  }

  const tags = meta.tags;
  if (typeof tags === 'string' && tags.trim().length > 0) {
    rows.push({
      id: 'row-tags',
      label: '标签',
      value: tags,
      ports: rowPorts('tag', 'meta'),
    });
  }

  const layers = meta.layers;
  if (typeof layers === 'string' && layers.trim().length > 0) {
    rows.push({
      id: 'row-layers',
      label: '图层',
      value: layers,
      ports: rowPorts('layer', 'layer'),
    });
  }

  const refs = meta.refs ?? meta.links ?? meta.references;
  if (typeof refs === 'string' && refs.trim().length > 0) {
    rows.push({
      id: 'row-refs',
      label: '引用',
      value: refs,
      ports: rowPorts('ref', 'asset'),
    });
  }

  const exportFormat = meta.export ?? meta.exports ?? meta.output;
  if (typeof exportFormat === 'string' && exportFormat.trim().length > 0) {
    rows.push({
      id: 'row-export',
      label: '导出',
      value: exportFormat,
      ports: rowPorts('export', 'output'),
    });
  }

  if (rows.length === 0) {
    const sizeLabel = formatBytes(meta.size);
    if (sizeLabel) {
      rows.push({ id: 'row-size', label: '大小', value: sizeLabel, ports: [] });
    }
    if (item.mimeType) {
      rows.push({ id: 'row-mime', label: 'MIME', value: item.mimeType, ports: [] });
    }
    if (item.sourcePath) {
      rows.push({ id: 'row-path', label: '路径', value: item.sourcePath, ports: [] });
    }
  }

  return rows;
}

/**
 * Normalizes a CanvasItem into a schema-style card model with explicit
 * input/output ports (labeled handles) attached to every row.
 */
export function buildRelationCardModel(item: CanvasItem): RelationCardModel {
  const rows = buildCardRows(item);
  const inputPorts: CardPortDefinition[] = [];
  const outputPorts: CardPortDefinition[] = [];

  for (const row of rows) {
    for (const port of row.ports) {
      if (port.kind === 'target') {
        inputPorts.push(port);
      } else {
        outputPorts.push(port);
      }
    }
  }

  // Every card always exposes a default pair so generic links can attach even
  // when no structured rows exist.
  inputPorts.unshift({
    id: DEFAULT_INPUT_HANDLE_ID,
    label: '连接',
    dataType: item.kind === 'archive' ? 'entry' : 'asset',
    kind: 'target',
  });
  outputPorts.push({
    id: DEFAULT_OUTPUT_HANDLE_ID,
    label: '连接',
    dataType: 'output',
    kind: 'source',
  });

  return {
    itemId: item.id,
    title: item.title,
    kindLabel: itemKindLabel(item.kind),
    subtitle: item.sourcePath ?? item.mimeType ?? item.kind,
    rows,
    inputPorts,
    outputPorts,
    defaultTargetHandleId: DEFAULT_INPUT_HANDLE_ID,
    defaultSourceHandleId: DEFAULT_OUTPUT_HANDLE_ID,
  };
}

/**
 * Returns all ports declared by a card (input + output), deduplicated by id.
 */
export function getCardPorts(item: CanvasItem): CardPortDefinition[] {
  const model = buildRelationCardModel(item);
  return [...model.inputPorts, ...model.outputPorts];
}

/**
 * Resolves the port type for a handle reference on a relation endpoint.
 * Unknown handles fall back to the card's default asset/link type so legacy
 * relations without handle ids continue to validate.
 */
export function resolvePortType(
  item: CanvasItem,
  handleId: string | null | undefined,
  endpoint: 'source' | 'target',
): CardPortDefinition['dataType'] {
  const model = buildRelationCardModel(item);
  const id =
    handleId && handleId.length > 0
      ? handleId
      : endpoint === 'source'
        ? model.defaultSourceHandleId
        : model.defaultTargetHandleId;
  const candidates =
    endpoint === 'source' ? model.outputPorts : model.inputPorts;
  const match = candidates.find((port) => port.id === id);
  if (match) {
    return match.dataType;
  }
  return endpoint === 'source' ? 'output' : 'asset';
}

/**
 * Validates a field-level connection between two cards.
 * Rules:
 *  - source port must belong to source's output ports
 *  - target port must belong to target's input ports
 *  - compatible pairs: output→asset, output→entry, layer→layer, asset→asset,
 *    meta→meta, entry→entry
 * Returns `true` or a human readable reason.
 */
export function validateFieldConnection(
  source: CanvasItem,
  target: CanvasItem,
  sourceHandle: string | null | undefined,
  targetHandle: string | null | undefined,
): true | string {
  const sourceModel = buildRelationCardModel(source);
  const targetModel = buildRelationCardModel(target);
  const sourceId = sourceHandle ?? sourceModel.defaultSourceHandleId;
  const targetId = targetHandle ?? targetModel.defaultTargetHandleId;
  const sourcePort = sourceModel.outputPorts.find((port) => port.id === sourceId);
  const targetPort = targetModel.inputPorts.find((port) => port.id === targetId);

  if (!sourcePort) {
    return `未知源端口：${sourceId}`;
  }
  if (!targetPort) {
    return `未知目标端口：${targetId}`;
  }

  const compatible =
    sourcePort.dataType === targetPort.dataType ||
    (sourcePort.dataType === 'output' &&
      (targetPort.dataType === 'asset' ||
        targetPort.dataType === 'entry' ||
        targetPort.dataType === 'layer')) ||
    (sourcePort.dataType === 'asset' && targetPort.dataType === 'entry');

  if (!compatible) {
    return `端口类型不兼容：${sourcePort.dataType} → ${targetPort.dataType}`;
  }
  return true;
}

/**
 * Summarizes what an item references/derives from for the card badge area.
 */
export function summarizeRelations(
  itemId: string,
  relations: ReadonlyMap<string, CanvasRelation>,
): { inbound: number; outbound: number; kinds: string[] } {
  let inbound = 0;
  let outbound = 0;
  const kinds = new Set<string>();
  for (const rel of relations.values()) {
    if (rel.targetId === itemId) {
      inbound += 1;
      kinds.add(rel.kind);
    }
    if (rel.sourceId === itemId) {
      outbound += 1;
      kinds.add(rel.kind);
    }
  }
  return { inbound, outbound, kinds: Array.from(kinds) };
}
