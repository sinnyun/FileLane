import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { CanvasRelation, CanvasRelationKind } from '@shared/domain';
import { buildMergedLineageGraph, getProjectIntelligenceLike } from '../logic/intelMerge';
import { getLineagePanelApi } from '../logic/panelStore';
import { BottomLineagePanel } from './BottomLineagePanel';

const EMPTY_PANEL_STATE = {
  open: false,
  height: 260,
  pinnedCenterId: null as string | null,
  compareIds: [] as string[],
};

export function BottomLineageOverlay({ ctx }: { ctx: Context }) {
  const panelApi = getLineagePanelApi(ctx);
  const intelApi = getProjectIntelligenceLike(ctx);

  const subscribePanel = useCallback(
    (onChange: () => void) => (panelApi ? panelApi.subscribe(onChange) : () => {}),
    [panelApi],
  );
  const getPanelState = useCallback(
    () => (panelApi ? panelApi.getState() : EMPTY_PANEL_STATE),
    [panelApi],
  );
  const panel = useSyncExternalStore(subscribePanel, getPanelState, getPanelState);

  const subscribeIntel = useCallback(
    (onChange: () => void) => (intelApi ? intelApi.subscribe(onChange) : () => {}),
    [intelApi],
  );
  const getIntelRevision = useCallback(
    () => (intelApi ? intelApi.getRevision() : 0),
    [intelApi],
  );
  const intelRevision = useSyncExternalStore(subscribeIntel, getIntelRevision, getIntelRevision);

  const subscribeCanvas = useCallback(
    (onChange: () => void) => ctx.canvasState.subscribeNonViewport(onChange),
    [ctx],
  );
  const getCanvasState = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const canvasState = useSyncExternalStore(subscribeCanvas, getCanvasState, getCanvasState);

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

  const merged = useMemo(() => {
    const snap = intelApi?.getSnapshot() ?? null;
    const inspected = intelApi?.getInspectedFileRelPath() ?? null;
    return buildMergedLineageGraph(
      canvasState.items,
      canvasState.relations,
      snap,
      Array.from(canvasState.selection),
      inspected,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasState.items, canvasState.relations, canvasState.selection, intelApi, intelRevision]);

  const handleLocate = useCallback(
    (id: string) => {
      const snap = ctx.canvasState.getState();
      const item = snap.items.get(id);
      if (item) {
        ctx.canvasState.setSelection([id], false);
        ctx.emit('intent:fit-view', { padding: 0.35 });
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
        ctx.ui.pushToast(`文件位置：${virtualItem.sourcePath}`, 'info', 2000);
      }
    },
    [ctx, merged.items],
  );

  const handleUpdateRelation = useCallback(
    (relationId: string, patch: { kind?: CanvasRelationKind; label?: string | null }) => {
      const snap = ctx.canvasState.getState();
      const existing = snap.relations.get(relationId);
      if (!existing) {
        return;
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
      ctx.emit('intent:remove-relations', { ids: [relationId] });
    },
    [ctx],
  );

  const handleCreateRelation = useCallback(
    (sourceId: string, targetId: string, kind: CanvasRelationKind) => {
      const srcRel = merged.relPathByNodeId.get(sourceId);
      const dstRel = merged.relPathByNodeId.get(targetId);
      if (intelApi && srcRel && dstRel) {
        void intelApi.confirmEdge(srcRel, dstRel, 'derive');
        return;
      }
      const rel: CanvasRelation = {
        id: `rel-lineage-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        sourceId,
        targetId,
        kind,
        label: null,
      };
      const snap = ctx.canvasState.getState();
      ctx.emit('intent:set-relations', {
        relations: [...Array.from(snap.relations.values()), rel],
      });
    },
    [ctx, intelApi, merged.relPathByNodeId],
  );

  if (!panelApi || !panel.open) {
    return null;
  }

  return (
    <BottomLineagePanel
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
        intelApi ? (src, dst) => void intelApi.rejectEdge(src, dst) : undefined
      }
    />
  );
}
