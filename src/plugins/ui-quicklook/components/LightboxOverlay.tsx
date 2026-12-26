import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { LightboxModal } from './LightboxModal';

export function LightboxOverlay({ ctx }: { ctx: Context }) {
  const [itemId, setItemId] = useState<string | null>(null);

  useEffect(() => {
    const offOpen = ctx.on('ui:open-lightbox', ({ itemId: nextId }) => {
      setItemId(nextId);
    });
    const offClose = ctx.on('ui:close-lightbox', () => {
      setItemId(null);
    });
    return () => {
      offOpen();
      offClose();
    };
  }, [ctx]);

  const subscribe = useCallback(
    (onChange: () => void) => ctx.canvasState.subscribeNonViewport(onChange),
    [ctx],
  );
  const getSnapshot = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!itemId) {
    return null;
  }
  const item = state.items.get(itemId);
  if (!item) {
    return null;
  }

  return <LightboxModal item={item} onClose={() => setItemId(null)} />;
}
