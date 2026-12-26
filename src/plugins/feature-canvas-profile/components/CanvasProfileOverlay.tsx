import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { CanvasProfileApi } from '../types';
import { WireDropPopup } from './WireDropPopup';

export function CanvasProfileOverlay({ ctx }: { ctx: Context }) {
  const api = (ctx as unknown as { get?: (name: string) => unknown }).get?.(
    'canvasProfile',
  ) as CanvasProfileApi | undefined;

  const subscribe = useCallback(
    (onChange: () => void) => (api ? api.subscribe(onChange) : () => {}),
    [api],
  );
  const getSnapshot = useCallback(() => (api ? api.getPendingWireDrop() : null), [api]);
  const pending = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!api || !pending) {
    return null;
  }

  const sourceItem = ctx.canvasState.getState().items.get(pending.sourceNodeId);
  const sourceTitle = sourceItem?.title ?? '节点';

  return (
    <WireDropPopup
      pending={pending}
      profile={api.getActiveProfile()}
      sourceTitle={sourceTitle}
      stageRect={pending.stageRect}
      onSelect={(candidate) => api.selectWireDropCandidate(candidate)}
      onCancel={() => api.closeWireDrop()}
    />
  );
}
