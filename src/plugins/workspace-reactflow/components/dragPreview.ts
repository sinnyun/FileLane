import type { CanvasRelation, Point2D } from '@shared/domain';
import type { MutableRefObject } from 'react';
import type { CanvasFlowNode } from '../types';

export type DragPreview = NonNullable<ReturnType<typeof createDragPreview>>;

/** If an asynchronous graph change connects the previewed card, switch back
 * immediately to the controlled geometry so the new edge has the correct anchor. */
export function settleIncidentPreview(
  ref: MutableRefObject<DragPreview | null>,
  relations: ReadonlyMap<string, CanvasRelation>,
): { id: string; position: Point2D } | null {
  const preview = ref.current;
  if (!preview) return null;
  for (const relation of relations.values()) {
    if (relation.sourceId === preview.id || relation.targetId === preview.id) {
      const settled = { id: preview.id, position: preview.position };
      preview.clear();
      ref.current = null;
      return settled;
    }
  }
  return null;
}

export const mapNodeClass = (node: { id: string }) => 'fl-map-' + encodeURIComponent(node.id);

// React Flow still owns pointer capture, selection and the final position. For a
// single disconnected card only its own layers need a transient translation.
export function createDragPreview(root: HTMLElement, node: CanvasFlowNode, zoom: number) {
  const selector = '[data-id="' + CSS.escape(node.id) + '"]';
  const element = root.querySelector<HTMLElement>('.react-flow__node' + selector);
  if (!element || element.style.translate) return null;
  const mapNodes = root.getElementsByClassName(mapNodeClass(node));
  let map = mapNodes[0] as SVGRectElement | undefined;
  // There are thousands of cards in an overview, but only selected cards have
  // toolbars. A live class collection avoids a full subtree query per move.
  const toolbars = root.getElementsByClassName('react-flow__node-toolbar');
  const findToolbar = () => {
    for (const candidate of toolbars) {
      if (candidate instanceof HTMLElement && candidate.dataset.id === node.id) return candidate;
    }
    return undefined;
  };
  let toolbar = findToolbar();
  if (toolbar?.style.translate || map?.style.translate) return null;
  const start = node.position;
  const oldWillChange = element.style.willChange;
  element.style.willChange = 'translate';
  let last = start;
  let painted: Point2D | null = null;
  let frame: number | null = null;
  let invalid = false;

  const validLayers = () => {
    if (!element.isConnected) return false;
    if (!toolbar?.isConnected) {
      const replacement = findToolbar();
      if (replacement?.style.translate) return false;
      toolbar = replacement;
    }
    if (!map?.isConnected) {
      const replacement = mapNodes[0] as SVGRectElement | undefined;
      if (replacement?.style.translate) return false;
      map = replacement;
    }
    return true;
  };
  const paint = () => {
    if (!validLayers()) {
      invalid = true;
      return;
    }
    const dx = last.x - start.x;
    const dy = last.y - start.y;
    element.style.translate = dx + 'px ' + dy + 'px';
    if (toolbar) toolbar.style.translate = dx * zoom + 'px ' + dy * zoom + 'px';
    if (map) map.style.translate = element.style.translate;
    painted = last;
  };

  return {
    id: node.id,
    get position() {
      return last;
    },
    move(position: Point2D, currentZoom: number) {
      if (invalid || currentZoom !== zoom || !validLayers()) return false;
      // Preserve the exact latest snapped position for drop/undo, but avoid
      // forcing the browser to process a DOM update for every hardware event.
      last = position;
      if (!painted) paint();
      if (frame === null) {
        frame = requestAnimationFrame(() => {
          frame = null;
          if (!painted || last.x !== painted.x || last.y !== painted.y) paint();
        });
      }
      return !invalid;
    },
    clear() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      invalid = true;
      element.style.translate = '';
      element.style.willChange = oldWillChange;
      if (toolbar) toolbar.style.translate = '';
      if (map) map.style.translate = '';
    },
  };
}
