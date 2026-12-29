import { useCallback, useSyncExternalStore } from 'react';
import type { StateService } from './state.service';
import {
  CANVAS_EDGE_APPEARANCE_KEY, canvasEdgeAppearance, readCanvasEdgeAppearance,
  type CanvasEdgeAppearance,
} from '@shared/edgeAppearance';

/** Use the same project transaction and autosave path as other extension settings. */
export function setCanvasEdgeAppearance(
  state: StateService,
  patch: Partial<Pick<CanvasEdgeAppearance, 'route' | 'dashed'>>,
): void {
  const current = readCanvasEdgeAppearance(state.getState().extensions);
  const next = canvasEdgeAppearance(patch.route ?? current.route, patch.dashed ?? current.dashed);
  if (current === next) return;
  state.commitGraph({ extensions: { [CANVAS_EDGE_APPEARANCE_KEY]: next } });
}

export function useCanvasEdgeAppearance(state: StateService): CanvasEdgeAppearance {
  const subscribe = useCallback((listener: () => void) => state.subscribeNonViewport((next, prev) => {
    if (readCanvasEdgeAppearance(next.extensions) !== readCanvasEdgeAppearance(prev.extensions)) listener();
  }), [state]);
  const snapshot = useCallback(() => readCanvasEdgeAppearance(state.getState().extensions), [state]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
