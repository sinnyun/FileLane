import type { ObjectGraph, IntelligenceSnapshot, DeliveryRecord } from '@shared/domain';

export const definitions = [
  { type: 'link', forward: '一般关联', reverse: '关联来源' },
  { type: 'reference', forward: '引用', reverse: '被引用' },
  { type: 'derived', forward: '衍生出', reverse: '衍生自' },
  { type: 'uses', forward: '使用素材', reverse: '被用于' },
  { type: 'spec', forward: '参考规范', reverse: '被参考' },
];

export function key(path: string) {
  const normalized = path.replaceAll('\\', '/').replace(/[/]+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function objectLinkId(edge: ObjectGraph['links'][number]) {
  return 'object-link:' + (edge.id ?? JSON.stringify([edge.type, edge.from, edge.to]));
}

export function connect(
  graph: ObjectGraph | undefined,
  from: string,
  to: string,
  type: string,
): ObjectGraph {
  const paths = { ...graph?.paths };
  const identify = (path: string) => {
    const found = Object.keys(paths).find(
      (id) => !graph?.missing?.includes(id) && key(paths[id]!) === key(path),
    );
    if (found) return found;
    const id = crypto.randomUUID();
    paths[id] = path;
    return id;
  };
  const edge = {
    id: crypto.randomUUID(),
    from: identify(from),
    to: identify(to),
    type,
    source: 'manual' as const,
  };
  const links = graph?.links ?? [];
  if (
    edge.from === edge.to ||
    links.some(
      (e) =>
        e.type === type &&
        ((e.from === edge.from && e.to === edge.to) ||
          (type === 'link' && e.from === edge.to && e.to === edge.from)),
    )
  ) {
    return graph ?? { paths: {}, links: [] };
  }
  return { ...graph, paths, links: [...links, edge] };
}

export function trace(
  graph: ObjectGraph,
  path: string,
  snap: IntelligenceSnapshot | null,
  records: DeliveryRecord[],
) {
  const drafts = new Set(
    graph.links
      .filter(
        (e) =>
          e.type === 'uses' &&
          !graph.missing?.includes(e.from) &&
          !graph.missing?.includes(e.to) &&
          key(graph.paths[e.to]!) === key(path),
      )
      .map((e) => key(graph.paths[e.from]!)),
  );
  const paths = (snap?.edges ?? []).filter(
    (e) =>
      e.kind === 'export' &&
      e.confidence === 'confirmed' &&
      drafts.has(key(key(snap!.rootPath) + '/' + e.sourceRelPath)),
  );
  const outputs = new Set(paths.map((e) => e.targetRelPath));
  const deliveries = new Set(
    records.filter((r) => r.files.some((f) => outputs.has(f.relPath))).map((r) => r.id),
  );
  return { drafts, paths, outputs, deliveries };
}
