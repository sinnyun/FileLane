import type { CanvasItem } from '@shared/domain';

/** Type tag rendered on a field-level port (colors live in the renderer). */
export type CardPortDataType = 'asset' | 'layer' | 'meta' | 'entry' | 'output';

export interface CardPortDefinition {
  id: string;
  label: string;
  dataType: CardPortDataType;
  kind: 'source' | 'target';
}

export interface CardFieldRow {
  id: string;
  label: string;
  value: string;
  ports: CardPortDefinition[];
}

/** Normalized view-model for rendering a file card as a schema-style node. */
export interface RelationCardModel {
  itemId: string;
  title: string;
  kindLabel: string;
  subtitle: string;
  rows: CardFieldRow[];
  inputPorts: CardPortDefinition[];
  outputPorts: CardPortDefinition[];
  defaultTargetHandleId: string;
  defaultSourceHandleId: string;
}

export interface RelationCardSummary {
  inbound: number;
  outbound: number;
  kinds: string[];
}

/** Handler contract passed to the relation card component by the workspace. */
export interface RelationCardHandlers {
  onSelectItem?: (itemId: string, additive: boolean) => void;
  onOpenItem?: (item: CanvasItem) => void;
}

export interface RelationCardState {
  /** Map of item id → card model built from the latest canvas state. */
  models: Map<string, RelationCardModel>;
}
