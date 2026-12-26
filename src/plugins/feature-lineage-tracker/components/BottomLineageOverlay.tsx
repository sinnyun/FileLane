import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { CanvasRelation, CanvasRelationKind } from '@shared/domain';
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

  const subscribePanel = useCallback(
    (onChange: () => void) => (panelApi ? panelApi.subscribe(onChange) : () => {}),
    [panelApi],
  );
  const getPanelState = useCallback(
    () => (panelApi ? panelApi.getState() : EMPTY_PANEL_STATE),
    [panelApi],
  );
  const panel = useSyncExternalStore(subscribePanel, getPanelState, getPanelState);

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

  const handleLocate = useCallback(
    (id: string) => {
      const item = ctx.canvasState.getState().items.get(id);
      if (!item) {
        return;
      }
      ctx.canvasState.setSelection([id], false);
      ctx.emit('intent:fit-view', { padding: 0.35 });
    },
    [ctx],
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
    [ctx],
  );

  if (!panelApi || !panel.open) {
    return null;
  }

  return (
    <BottomLineagePanel
      items={canvasState.items}
      relations={canvasState.relations}
      selectedIds={Array.from(canvasState.selection)}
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
    />
  );
}
