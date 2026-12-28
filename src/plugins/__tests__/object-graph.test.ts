import { describe, it, expect } from 'vitest';
import { connect, trace } from '../feature-lineage-tracker/logic/objectGraph';
import { buildMergedLineageGraph } from '../feature-lineage-tracker/logic/intelMerge';
import type { CanvasItem, IntelligenceSnapshot, DeliveryRecord } from '@shared/domain';

const snapshot = {
  rootPath: 'C:/demo',
  files: ['a', 'b', 'out'].map((relPath) => ({ relPath, name: relPath })),
  edges: ['a', 'b'].map((sourceRelPath) => ({
    sourceRelPath,
    targetRelPath: 'out',
    kind: 'export',
    confidence: 'confirmed',
  })),
} as IntelligenceSnapshot;

describe('project file relationships', () => {
  it('retains parallel meanings, deduplicates paths and counts deliveries once', () => {
    const first = connect(undefined, 'C:/demo/a', 'C:/demo/art', 'uses');
    expect(connect(first, 'c:/DEMO/a', 'c:/demo/art', 'uses')).toBe(first);
    const graph = connect(
      connect(first, 'C:/demo/a', 'C:/demo/art', 'spec'),
      'C:/demo/b',
      'C:/demo/art',
      'uses',
    );
    expect(graph.links).toHaveLength(3);
    const records = ['d1', 'd2'].map((id) => ({
      id,
      files: [{ relPath: 'out' }],
    })) as DeliveryRecord[];
    const result = trace(graph, 'C:/demo/art', snapshot, records);
    expect([
      result.drafts.size,
      result.paths.length,
      result.outputs.size,
      result.deliveries.size,
    ]).toEqual([2, 2, 1, 2]);
  });
  it('uses selected instance and preserves distinct evolution kinds', () => {
    const items = new Map(
      ['first', 'second'].map((id) => [id, { id, sourcePath: 'C:/demo/a' } as CanvasItem]),
    );
    const data = {
      ...snapshot,
      edges: [...snapshot.edges, { ...snapshot.edges[0]!, kind: 'derive' as const }],
    };
    for (const id of items.keys()) {
      const result = buildMergedLineageGraph(items, new Map(), data, [id], null);
      expect(result.relPathByNodeId.get('first')).toBe('a');
      expect(result.relPathByNodeId.get('second')).toBe('a');
      expect([...result.relations.values()].filter((e) => e.sourceId === id)).toHaveLength(2);
    }
  });
});
