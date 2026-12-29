import type { WorkspaceDocument } from './domain';

export function canOpenWorkspace(doc: WorkspaceDocument): boolean {
  if (
    !doc ||
    ![1, 2].includes(doc.version) ||
    !Array.isArray(doc.items) ||
    !Array.isArray(doc.relations) ||
    typeof doc.savedAt !== 'string' ||
    !doc.items.every(
      (item) => item && typeof item.id === 'string' && item.position && item.size && item.metadata,
    ) ||
    !doc.relations.every(
      (edge) =>
        edge &&
        typeof edge.id === 'string' &&
        typeof edge.sourceId === 'string' &&
        typeof edge.targetId === 'string',
    ) ||
    new Set(doc.items.map((item) => item.id)).size !== doc.items.length ||
    new Set(doc.relations.map((edge) => edge.id)).size !== doc.relations.length ||
    !doc.viewport?.bounds ||
    (doc.extensions !== undefined && (!doc.extensions || typeof doc.extensions!=='object' || Array.isArray(doc.extensions)))
  )
    return false;
  const graph = doc.objectGraph;
  if (graph === undefined) return true;
  if (
    doc.version !== 2 ||
    !graph?.paths ||
    typeof graph.paths !== 'object' ||
    Array.isArray(graph.paths) ||
    !Array.isArray(graph.links)
  )
    return false;
  if (
    graph.identities !== undefined &&
    (!graph.identities ||
      typeof graph.identities !== 'object' ||
      Array.isArray(graph.identities) ||
      !Object.entries(graph.identities).every(
        ([id, value]) => Object.hasOwn(graph.paths, id) && typeof value === 'string',
      ))
  )
    return false;
  if (
    graph.missing !== undefined &&
    (!Array.isArray(graph.missing) || !graph.missing.every((id) => Object.hasOwn(graph.paths, id)))
  )
    return false;
  return (
    new Set(graph.links.map((e) => e?.id).filter((id) => id !== undefined)).size ===
      graph.links.filter((e) => e?.id !== undefined).length &&
    Object.values(graph.paths).every((path) => typeof path === 'string' && !!path) &&
    graph.links.every(
      (e) =>
        !!e &&
        (e.id === undefined || (typeof e.id === 'string' && !!e.id)) &&
        (e.label == null || typeof e.label === 'string') &&
        e.from !== e.to &&
        typeof e.type === 'string' &&
        typeof e.from === 'string' &&
        typeof e.to === 'string' &&
        Object.hasOwn(graph.paths, e.from) &&
        Object.hasOwn(graph.paths, e.to),
    )
  );
}
