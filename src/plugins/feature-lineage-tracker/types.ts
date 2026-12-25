export type LineageNodeRole =
  | 'selected'
  | 'source'
  | 'ancestor'
  | 'target'
  | 'descendant'
  | 'dimmed';

export interface LineageState {
  active: boolean;
  /** Selected seed node ids. */
  selectedIds: string[];
  /** All transitive upstream (ancestor) ids. */
  ancestorIds: string[];
  /** All transitive downstream (descendant) ids. */
  descendantIds: string[];
  /** Relations that belong to the highlighted lineage. */
  upstreamRelationIds: string[];
  downstreamRelationIds: string[];
  /** Every node participating in the highlighted lineage (selected + ancestors + descendants). */
  highlightNodeIds: string[];
  /** Per-node presentation role for the renderer. */
  nodeRoles: Map<string, LineageNodeRole>;
  /** Per-relation presentation role: 'upstream' | 'downstream' | 'dimmed'. */
  relationRoles: Map<string, 'upstream' | 'downstream' | 'dimmed'>;
}

/** Per-item presentation hint published with the `lineage:changed` event. */
export interface LineageHighlightItem {
  id: string;
  role: LineageNodeRole;
  opacity: number;
}

export interface LineageStats {
  active: boolean;
  ancestors: number;
  descendants: number;
  dimmed: number;
}
