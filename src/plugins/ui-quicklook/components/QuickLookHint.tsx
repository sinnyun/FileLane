import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { getFirstSelectedItem } from '../logic/hotkey';

export interface QuickLookHintProps {
  hasSelection: boolean;
  onTrigger: () => void;
}

export function QuickLookHint({ hasSelection, onTrigger }: QuickLookHintProps) {
  return (
    <button
      type="button"
      className="fl-btn fl-toolbar-btn fl-quicklook-btn"
      disabled={!hasSelection}
      title="Preview selected item (Space)"
      onClick={onTrigger}
    >
      QuickLook (Space)
    </button>
  );
}

export interface QuickLookToolbarActionProps {
  ctx: Context;
  onOpen: (item: CanvasItem) => void;
}

export function QuickLookToolbarAction({ ctx, onOpen }: QuickLookToolbarActionProps) {
  const hasSelection = useSyncExternalStore(
    (onStoreChange) => ctx.canvasState.subscribe(onStoreChange),
    () => getFirstSelectedItem(ctx) !== null,
  );

  return (
    <QuickLookHint
      hasSelection={hasSelection}
      onTrigger={() => {
        const item = getFirstSelectedItem(ctx);
        if (item) {
          onOpen(item);
        }
      }}
    />
  );
}
