import { IPC_COMMANDS } from '@shared/protocol';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { connect, definitions, key, objectLinkId } from '../logic/objectGraph';
import type { CanvasRelationKind } from '@shared/domain';
import { buildMergedLineageGraph, getProjectIntelligenceLike } from '../logic/intelMerge';
import { getLineagePanelApi, type LineagePanelState, type LineagePanelApi } from '../logic/panelStore';
import { BottomLineagePanel } from './BottomLineagePanel';

const EMPTY_PANEL_STATE = {
  pairFolder: undefined,
  open: false,
  height: 260,
  pinnedCenterId: null as string | null,
  compareIds: [] as string[],
};

export function BottomLineageOverlay({ ctx }: { ctx: Context }) {
  const panelApi = getLineagePanelApi(ctx);

  const subscribePanel = useCallback(
    (onChange: () => void) => (panelApi ? panelApi.subscribe(onChange) : () => {}),
    [panelApi],
  );
  const getPanelState = useCallback(
    () => (panelApi ? panelApi.getState() : EMPTY_PANEL_STATE),
    [panelApi],
  );
  const panel = useSyncExternalStore(subscribePanel, getPanelState, getPanelState);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const inset = panel.open ? `${panel.height}px` : '0px';
    document.documentElement.style.setProperty('--fl-bottom-panel-inset', inset);
    return () => {
      document.documentElement.style.setProperty('--fl-bottom-panel-inset', '0px');
    };
  }, [panel.height, panel.open]);

  // A closed drawer needs only visibility and height, not a full copy of the
  // active canvas and its inferred file graph on every selection or drag.
  if (!panelApi || !panel.open) return null;
  return <OpenLineageOverlay ctx={ctx} panel={panel} panelApi={panelApi} />;
}

function OpenLineageOverlay({ ctx, panel, panelApi }: {
  ctx: Context;
  panel: LineagePanelState;
  panelApi: LineagePanelApi;
}) {
  const intelApi = getProjectIntelligenceLike(ctx);
  const subscribeIntel = useCallback(
    (onChange: () => void) => (intelApi ? intelApi.subscribe(onChange) : () => {}),
    [intelApi],
  );
  const getIntelRevision = useCallback(() => (intelApi ? intelApi.getRevision() : 0), [intelApi]);
  useSyncExternalStore(subscribeIntel, getIntelRevision, getIntelRevision);

  const subscribeCanvas = useCallback(
    (onChange: () => void) => ctx.canvasState.subscribeNonViewport(onChange),
    [ctx],
  );
  const getCanvasState = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const canvasState = useSyncExternalStore(subscribeCanvas, getCanvasState, getCanvasState);

  const analysis = intelApi?.getSnapshot() ?? null;
  const inspected = intelApi?.getInspectedFileRelPath() ?? null;
  const merged = useMemo(() => {
    const result = buildMergedLineageGraph(
      canvasState.items,
      canvasState.relations,
      analysis,
      Array.from(canvasState.selection),
      inspected,
    );
    const graph = canvasState.objectGraph;
    if (graph) {
      const ids = new Map<string, string>();
      for (const item of result.items.values()) {
        if (!item.sourcePath || item.archiveSource) continue;
        const path = key(item.sourcePath);
        if (
          !ids.has(path) ||
          canvasState.selection.has(item.id) ||
          panel.pinnedCenterId === item.id
        )
          ids.set(path, item.id);
      }
      graph.links.forEach((edge) => {
        if (graph.missing?.includes(edge.from) || graph.missing?.includes(edge.to)) return;
        const sourceId = ids.get(key(graph.paths[edge.from]!));
        const targetId = ids.get(key(graph.paths[edge.to]!));
        if (!sourceId || !targetId || sourceId === targetId) return;
        const id = objectLinkId(edge);
        result.relations.set(id, {
          id,
          sourceId,
          targetId,
          kind: edge.type === 'derived' ? 'derived' : edge.type === 'link' ? 'link' : 'reference',
          label: edge.label ?? definitions.find((d) => d.type === edge.type)?.forward ?? edge.type,
        });
      });
    }
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    canvasState.items,
    canvasState.relations,
    canvasState.selection,
    canvasState.objectGraph,
    panel.pinnedCenterId,
    analysis,
    inspected,
  ]);

  const handleLocate = useCallback(
    (id: string) => {
      const snap = ctx.canvasState.getState();
      const item = snap.items.get(id);
      if (item) {
        ctx.canvasState.setSelection([id], false);
        ctx.emit('intent:fit-view', { padding: 0.35,nodeIds:[id] });
        return;
      }
      // Virtual disk file node: locate its parent folder on the canvas.
      const virtualItem = merged.items.get(id);
      if (virtualItem?.sourcePath) {
        const clean = virtualItem.sourcePath.replace(/\\/g, '/');
        const dirKey = clean.slice(0, Math.max(0, clean.lastIndexOf('/'))).toLowerCase();
        for (const candidate of snap.items.values()) {
          if (
            (candidate.kind === 'folder' || candidate.kind === 'group') &&
            candidate.sourcePath &&
            candidate.sourcePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === dirKey
          ) {
            ctx.canvasState.setSelection([candidate.id], false);
            ctx.emit('intent:fit-view', { padding: 0.28, nodeIds: [candidate.id] });
            return;
          }
        }
        const path = virtualItem.sourcePath;
        const showPath=()=>ctx.ui.pushToast(`文件位置：${path}`, 'info', 3000);
        if(!ctx.bridge.isTauri())showPath();
        else void ctx.bridge.invoke(IPC_COMMANDS.FS_REVEAL_ENTRY,{path}).then(result=>{
          if(!result.revealed)showPath();
        }).catch(showPath);
      }
    },
    [ctx, merged.items],
  );

  const handleUpdateRelation = useCallback(
    (relationId: string, patch: { kind?: CanvasRelationKind; label?: string | null }) => {
      const snap = ctx.canvasState.getState();
      const graph=snap.objectGraph;
      if(graph && relationId.startsWith('object-link:')){
        const current=graph.links.find(edge=>objectLinkId(edge)===relationId);
        if(!current)return;
        const type=patch.kind??current.type;
        if(!definitions.some(d=>d.type===type)||graph.links.some(edge=>edge!==current&&edge.type===type&&
           ((edge.from===current.from&&edge.to===current.to)||(type==='link'&&edge.from===current.to&&edge.to===current.from)))){
          ctx.ui.pushToast('关系类型不支持或已存在','warning');return;
        }
        ctx.canvasState.setObjectGraph({...graph,links:graph.links.map(edge=>edge===current?
          {...edge,id:edge.id??crypto.randomUUID(),type,...(patch.label!==undefined?{label:patch.label}:{})}:edge)});
        return;
      }
      const existing = snap.relations.get(relationId);
      if (!existing) {
        return;
      }
      if (patch.kind) {
        const verdict = ctx.canvasState.validateConnection({
          ...existing,
          kind: patch.kind,
          excludeRelationId: relationId,
        });
        if (verdict !== true) {
          ctx.ui.pushToast(verdict, 'warning', 2200);
          return;
        }
      }
      const next = Array.from(snap.relations.values()).map((r) =>
        r.id === relationId
          ? {
              ...r,
              ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
              ...(patch.label !== undefined ? { label: patch.label } : {}),
            }
          : r,
      );
      ctx.emit('intent:set-relations', { relations: next });
    },
    [ctx],
  );

  const handleRemoveRelation = useCallback(
    (relationId: string) => {
      if (relationId.startsWith('object-link:')) {
        const graph = ctx.canvasState.getState().objectGraph;
        if (graph)
          ctx.canvasState.setObjectGraph({
            ...graph,
            links: graph.links.filter(edge=>objectLinkId(edge)!==relationId),
          });
        return;
      }
      ctx.emit('intent:remove-relations', { ids: [relationId] });
    },
    [ctx],
  );

  const handleCreateRelation = useCallback(
    (sourceId: string, targetId: string, kind: CanvasRelationKind) => {
      const state = ctx.canvasState.getState();
      if (state.items.has(sourceId) && state.items.has(targetId)) {
        ctx.emit('intent:connect-items', { sourceId, targetId, kind });
        return;
      }
      const from = merged.items.get(sourceId)?.sourcePath;
      const to = merged.items.get(targetId)?.sourcePath;
      if (!from || !to || kind === 'contains' || key(from) === key(to)) {
        ctx.ui.pushToast('请先将不同文件放到画布再建立此类连线', 'info', 2000);
        return;
      }
      ctx.canvasState.setObjectGraph(connect(state.objectGraph, from, to, kind));
    },
    [ctx, merged.items],
  );


  return (
    <BottomLineagePanel
      key={JSON.stringify([canvasState.rootPath, panel.pairFolder])}
      pairFolder={panel.pairFolder}
      ctx={ctx}
      items={merged.items}
      relations={merged.relations}
      selectedIds={merged.resolvedSelectedIds}
      pinnedCenterId={panel.pinnedCenterId}
      compareIds={panel.compareIds}
      height={panel.height}
      onHeightChange={panelApi.setHeight}
      onClose={() => panelApi.setOpen(false)}
      onPinCenter={panelApi.pinCenter}
      onLocateItem={handleLocate}
      onAddCompare={panelApi.addCompare}
      onRemoveCompare={panelApi.removeCompare}
      onUpdateRelation={handleUpdateRelation}
      onRemoveRelation={handleRemoveRelation}
      onCreateRelation={handleCreateRelation}
      intelEdgeMeta={merged.intelEdgeMeta}
      onConfirmIntelEdge={
        intelApi ? (src, dst, kind) => void intelApi.confirmEdge(src, dst, kind) : undefined
      }
      onRejectIntelEdge={
        intelApi ? (src, dst, kind) => void intelApi.rejectEdge(src, dst, kind) : undefined
      }
    />
  );
}
