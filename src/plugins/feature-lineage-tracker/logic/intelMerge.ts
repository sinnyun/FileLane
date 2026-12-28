import { analyzedFileItem } from '@shared/analyzedFileItem';
import type { Context } from 'cordis';
import type {
  CanvasItem,
  CanvasRelation,
  EdgeConfidence,
  EvolutionKind,
  IntelligenceSnapshot,
} from '@shared/domain';

export interface IntelEdgeMeta {
  confidence: EdgeConfidence;
  sourceRelPath: string;
  targetRelPath: string;
  evolutionKind: EvolutionKind;
  evidence: string;
}

export interface ProjectIntelligenceLike {
  renderMaterialDetails?():import('react').ReactNode;
  getSnapshot(): IntelligenceSnapshot | null;
  getRevision(): number;
  subscribe(listener: () => void): () => void;
  getInspectedFileRelPath(): string | null;
  confirmEdge(sourceRelPath: string, targetRelPath: string, kind?: EvolutionKind): Promise<void>;
  rejectEdge(sourceRelPath: string, targetRelPath: string, kind?: EvolutionKind): Promise<void>;
}

const EVOLUTION_KIND_LABELS: Record<EvolutionKind, string> = {
  version: '版本',
  derive: '加工',
  split: '拆分',
  export: '导出',
};

function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function joinRootRel(rootPath: string, relPath: string): string {
  const sep = rootPath.includes('\\') && !rootPath.startsWith('/') ? '\\' : '/';
  const root = rootPath.replace(/[\\/]+$/, '');
  const rel = relPath.replace(/[\\/]+/g, sep);
  return `${root}${sep}${rel}`;
}

export function getProjectIntelligenceLike(ctx: Context): ProjectIntelligenceLike | undefined {
  try {
    const val = ctx.get('projectIntelligence');
    return typeof val === 'object' && val !== null
      ? (val as ProjectIntelligenceLike)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface MergedLineageGraph {
  items: Map<string, CanvasItem>;
  relations: Map<string, CanvasRelation>;
  intelEdgeMeta: Map<string, IntelEdgeMeta>;
  resolvedSelectedIds: string[];
  relPathByNodeId: Map<string, string>;
}

/**
 * Pure helper merging manual canvas items/relations with automatically inferred
 * disk-file evolution chains from `projectIntelligence`.
 */
export function buildMergedLineageGraph(
  canvasItems: ReadonlyMap<string, CanvasItem>,
  canvasRelations: ReadonlyMap<string, CanvasRelation>,
  snapshot: IntelligenceSnapshot | null,
  selectedIds: readonly string[],
  inspectedFileRelPath: string | null,
): MergedLineageGraph {
  const items = new Map<string, CanvasItem>(canvasItems);
  const relations = new Map<string, CanvasRelation>(canvasRelations);
  const intelEdgeMeta = new Map<string, IntelEdgeMeta>();
  const relPathByNodeId = new Map<string, string>();

  if (!snapshot) {
    return {
      items,
      relations,
      intelEdgeMeta,
      resolvedSelectedIds: [...selectedIds],
      relPathByNodeId,
    };
  }

  // Map existing canvas items by normalized absolute path so we reuse real node IDs.
  const nodeIdByAbsPath = new Map<string, string[]>();
  const selected = new Set(selectedIds);
  for (const [id, item] of canvasItems) {
    if (item.sourcePath) {
      const key = normalizePathKey(item.sourcePath);
      const ids = nodeIdByAbsPath.get(key) ?? [];
      ids.push(id);
      nodeIdByAbsPath.set(key, ids);
    }
  }

  const nodeIdByRel = new Map<string, string>();
  for (const file of snapshot.files) {
    const absPath = joinRootRel(snapshot.rootPath, file.relPath);
    const instances = nodeIdByAbsPath.get(normalizePathKey(absPath)) ?? [];
    for (const id of instances) relPathByNodeId.set(id, file.relPath);
    const existingId = instances.find(id => selected.has(id)) ?? instances[0];
    if (existingId) {
      nodeIdByRel.set(file.relPath, existingId);
      relPathByNodeId.set(existingId, file.relPath);
      continue;
    }
    const virtualId = `intel-file:${file.relPath}`;
    nodeIdByRel.set(file.relPath, virtualId);
    relPathByNodeId.set(virtualId, file.relPath);
    items.set(virtualId, analyzedFileItem(file, absPath));
  }

  for (const edge of snapshot.edges) {
    const sourceId = nodeIdByRel.get(edge.sourceRelPath);
    const targetId = nodeIdByRel.get(edge.targetRelPath);
    if (!sourceId || !targetId || sourceId === targetId) {
      continue;
    }
    const relId = `intel-edge:${JSON.stringify([edge.kind, edge.sourceRelPath, edge.targetRelPath])}`;
    relations.set(relId, {
      id: relId,
      sourceId,
      targetId,
      kind: 'derived',
      label: `${EVOLUTION_KIND_LABELS[edge.kind] ?? edge.kind} · ${edge.evidence}`,
    });
    intelEdgeMeta.set(relId, {
      confidence: edge.confidence,
      sourceRelPath: edge.sourceRelPath,
      targetRelPath: edge.targetRelPath,
      evolutionKind: edge.kind,
      evidence: edge.evidence,
    });
  }

  let resolvedSelectedIds = [...selectedIds];
  if (inspectedFileRelPath) {
    const hitId = nodeIdByRel.get(inspectedFileRelPath);
    if (hitId) {
      resolvedSelectedIds = [hitId];
    }
  }

  return {
    items,
    relations,
    intelEdgeMeta,
    resolvedSelectedIds,
    relPathByNodeId,
  };
}
