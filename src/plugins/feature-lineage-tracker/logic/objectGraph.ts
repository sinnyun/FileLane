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

/** Edit a manual relationship by its existing identity, never by display name. */
export function updateObjectLink(graph:ObjectGraph,relationId:string,patch:{type?:string;label?:string|null;reverse?:boolean}):ObjectGraph|null{
  const current=graph.links.find(edge=>objectLinkId(edge)===relationId);
  if(!current)return null;
  const type=patch.type??current.type;
  const from=patch.reverse?current.to:current.from,to=patch.reverse?current.from:current.to;
  if(!definitions.some(d=>d.type===type)||graph.links.some(edge=>edge!==current&&edge.type===type&&
      ((edge.from===from&&edge.to===to)||(type==='link'&&edge.from===to&&edge.to===from))))return null;
  const label=patch.label===undefined?current.label:patch.label;
  if(type===current.type&&from===current.from&&to===current.to&&label===current.label)return graph;
  return {...graph,links:graph.links.map(edge=>edge===current?{...edge,id:edge.id??crypto.randomUUID(),from,to,type,
    ...(patch.label!==undefined?{label}:{})}:edge)};
}
export function removeObjectLink(graph:ObjectGraph,relationId:string):ObjectGraph{
  const links=graph.links.filter(edge=>objectLinkId(edge)!==relationId);
  return links.length===graph.links.length?graph:{...graph,links};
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
