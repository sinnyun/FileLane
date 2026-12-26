import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { FrontendKernel } from '@core/kernel/kernel';
import { getDialogStoreApi } from '../logic/dialogStore';
import { EdgeLabelModal, RenameModal } from './RenameModal';

const EMPTY_DIALOG_STATE = {
  renameTargetId: null as string | null,
  edgeLabelTargetId: null as string | null,
};

export function DialogsHost({ ctx }: { ctx: Context }) {
  const store = getDialogStoreApi(ctx);

  const subscribeDialog = useCallback(
    (onChange: () => void) => (store ? store.subscribe(onChange) : () => {}),
    [store],
  );
  const getDialog = useCallback(
    () => (store ? store.getState() : EMPTY_DIALOG_STATE),
    [store],
  );
  const dialog = useSyncExternalStore(subscribeDialog, getDialog, getDialog);

  const subscribeCanvas = useCallback(
    (onChange: () => void) => ctx.canvasState.subscribeNonViewport(onChange),
    [ctx],
  );
  const getCanvas = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const canvasState = useSyncExternalStore(subscribeCanvas, getCanvas, getCanvas);

  const kernelAdapter = {
    ctx,
    ui: ctx.ui,
    bridge: ctx.bridge,
    state: ctx.canvasState,
  } as unknown as FrontendKernel;

  if (!store) {
    return null;
  }

  const renameItem = dialog.renameTargetId ? canvasState.items.get(dialog.renameTargetId) : undefined;
  const edgeRelation = dialog.edgeLabelTargetId
    ? canvasState.relations.get(dialog.edgeLabelTargetId)
    : undefined;

  return (
    <>
      {renameItem ? (
        <RenameModal
          key={renameItem.id}
          kernel={kernelAdapter}
          item={renameItem}
          onClose={() => store.closeRename()}
        />
      ) : null}
      {edgeRelation ? (
        <EdgeLabelModal
          key={edgeRelation.id}
          kernel={kernelAdapter}
          relation={edgeRelation}
          onClose={() => store.closeEdgeLabel()}
        />
      ) : null}
    </>
  );
}
