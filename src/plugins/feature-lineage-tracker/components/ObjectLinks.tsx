import { FileIcon, InfoIcon, LinkIcon, PlusIcon, SearchIcon, TriangleAlertIcon, XIcon } from '@shared/icons';
import { useState } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { getProjectIntelligenceLike } from '../logic/intelMerge';
import { connect, key, definitions, trace, objectLinkId, removeObjectLink } from '../logic/objectGraph';

export function ObjectLinks({
  ctx,
  path,
  items,
  onLocate,
}: {
  onLocate?: (id: string) => void;
  ctx: Context;
  path: string;
  items: ReadonlyMap<string, CanvasItem>;
}) {
  const [choice, choose] = useState('uses');
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [target, select] = useState('');
  const state = ctx.canvasState.getState();
  const graph = state.objectGraph ?? { paths: {}, links: [], missing: undefined };
  const id = Object.keys(graph.paths).find(
    (k) => !graph.missing?.includes(k) && key(graph.paths[k]!) === key(path),
  );
  const files = new Map<string, string>();
  const nodeIds = new Map<string, string>();
  for (const item of items.values()) {
    if (
      item.sourcePath &&
      !item.archiveSource &&
      ['image', 'file'].includes(item.kind) &&
      key(item.sourcePath) !== key(path)
    ) {
      files.set(key(item.sourcePath), item.sourcePath);
      nodeIds.set(key(item.sourcePath), item.id);
    }
  }
  const snap = getProjectIntelligenceLike(ctx)?.getSnapshot() ?? null;
  const report = trace(graph, path, snap, state.intelligence?.deliveries ?? []);
  const reverse = choice.startsWith('-');
  const other = files.get(target);
  const canBind = (destination: string) =>
    !Object.entries(graph.paths).some(
      ([k, p]) => !graph.missing?.includes(k) && key(p) === key(destination),
    );
  const bind = (endpoint: string, destination: string) => {
    if (!canBind(destination) || ctx.canvasState.getState().objectGraph !== graph) return;
    const identities = { ...graph.identities };
    delete identities[endpoint];
    ctx.canvasState.setObjectGraph({
      ...graph,
      identities,
      paths: { ...graph.paths, [endpoint]: destination },
      missing: graph.missing?.filter((k) => k !== endpoint),
    });
  };
  return (
    <section style={{ padding: 16, overflow: 'auto', width: '100%', height: '100%' }}>
      <strong>{path}</strong>
      {graph.missing?.length ? (
        <details>
          <summary><TriangleAlertIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />待重新定位的文件（{graph.missing.length}）</summary>
          {graph.missing.map((endpoint) => (
            <div key={endpoint}>
              {graph.paths[endpoint]} → {path}
              <button
                className="fl-rf-quick-pill"
                disabled={!canBind(path)}
                onClick={() => bind(endpoint, path)}
              ><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                确认绑定到当前文件
              </button>
            </div>
          ))}
        </details>
      ) : null}
      <div style={{ display: 'flex', gap: 8, marginBlock: 12 }}>
        <span className="inline-flex items-center"><LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /><select aria-label="文件关系" value={choice} onChange={(e) => choose(e.target.value)}>
          {definitions.flatMap((d) => [
            <option key={d.type} value={d.type}>
              {d.forward}
            </option>,
            <option key={'-' + d.type} value={'-' + d.type}>
              {d.reverse}
            </option>,
          ])}
        </select></span>
        <input
          placeholder="筛选路径"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            select('');
          }}
        />
        <span className="inline-flex min-w-0 max-w-[60%] flex-1 items-center"><FileIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /><select
          style={{ minWidth: 0, width: '100%' }}
          aria-label="关联文件"
          value={target}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">选择项目文件</option>
          {[...files]
            .filter(([, v]) => v.toLowerCase().includes(search.toLowerCase()))
            .slice(0, 100)
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </select></span>
        <button
          className="fl-rf-quick-pill"
          disabled={!other}
          onClick={() => {
            if (!other) return;
            const next = connect(
              graph,
              reverse ? other : path,
              reverse ? path : other,
              choice.replace(/^-/, ''),
            );
            if (next !== graph) ctx.canvasState.setObjectGraph(next);
            select('');
          }}
        ><PlusIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
          添加关联
        </button>
      </div>
      <label>
        <SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />关系筛选{' '}
        <select value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="">全部类型</option>
          {definitions.map((d) => (
            <option key={d.type} value={d.type}>
              {d.forward}
            </option>
          ))}
        </select>
      </label>
      {graph.links.map((edge) => {
        if (filter && edge.type !== filter) return null;
        if (!id || (edge.from !== id && edge.to !== id)) return null;
        const def = definitions.find((d) => d.type === edge.type);
        const forward = edge.from === id;
        const endpoint = forward ? edge.to : edge.from;
        const missing = graph.missing?.includes(endpoint);
        const nodeId = nodeIds.get(key(graph.paths[endpoint]!));
        return (
          <div key={objectLinkId(edge)}>
            {missing && (
              <>
                <strong>文件缺失或身份已变更 · </strong>
                <button
                  className="fl-rf-quick-pill"
                  disabled={!other || !canBind(other)}
                  onClick={() => {
                    if (other) bind(endpoint, other);
                  }}
                ><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  重新定位到所选文件
                </button>
              </>
            )}
            {edge.label ? edge.label + ' · ' : ''}
            {(forward ? def?.forward : def?.reverse) ?? edge.type} ·{' '}
            {nodeId && !missing && onLocate ? (
              <button title="定位文件" onClick={() => onLocate(nodeId)}><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                {graph.paths[endpoint]}
              </button>
            ) : (
              graph.paths[endpoint]
            )}{' '}
            <button
              className="fl-rf-quick-pill"
              onClick={()=>{
                const live=ctx.canvasState.getState().objectGraph;
                if(live)ctx.canvasState.setObjectGraph(removeObjectLink(live,objectLinkId(edge)));
              }}
            ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              解除
            </button>
          </div>
        );
      })}
      {report.drafts.size > 0 && (
        <details>
          <summary><InfoIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            可能受影响 · {report.drafts.size} 份稿件 · {report.outputs.size} 个已确认导出件 ·{' '}
            {report.paths.length} 条路径 · {report.deliveries.size} 次相关交付
          </summary>
          {report.paths.map((edge, i) => (
            <div key={i}>
              {edge.sourceRelPath} → {edge.targetRelPath}
            </div>
          ))}
          <small>仅按当前使用关系及已确认导出追溯，不能证明历史交付已失效。</small>
        </details>
      )}
    </section>
  );
}
