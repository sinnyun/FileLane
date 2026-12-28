import { XYDrag, type XYDragInstance } from '@xyflow/system';
import type { ReactFlowStoreApi } from '@xyflow/react';
import type { CanvasFlowNode, CanvasFlowEdge } from '../types';
import { noteHitId } from './noteOverviewStore';

type Stores = ReactFlowStoreApi<CanvasFlowNode, CanvasFlowEdge>;
type Handler = (event: MouseEvent, node: CanvasFlowNode) => void;
export type HybridHandlers = { onNodeClick?: Handler; onNodeContextMenu?: Handler };

/** A narrow bridge for genuine mouse gestures whose original native target was
 * the pane before a static card could be mounted. Uses the SAME XYDrag engine
 * and store callbacks as the installed NodeWrapper; never dispatches events. */
export function bindColdMouse(stores: Stores, handlers: () => HybridHandlers) {
  const { optionsStore, nodesStore, edgesStore, viewportStore } = stores;
  let pending: {
    id: string;
    button: number;
    x: number;
    y: number;
    moved: boolean;
    pointerId: number;
    pen: boolean;
    directSelected: boolean;
    item: CanvasFlowNode['data']['item'];
  } | null = null;
  let drag: XYDragInstance | undefined;
  let timer: number | undefined;
  const cleanup = () => {
    drag?.destroy();
    drag = undefined;
    pending = null;
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const later = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = window.setTimeout(cleanup, 500);
  };
  const select = (id: string) => {
    const options = optionsStore.getState(),
      node = nodesStore.getState().nodeLookup.get(id);
    if (!node) return;
    if (options.nodesSelectionActive) optionsStore.setState({ nodesSelectionActive: false });
    if (!node.selected) options.addSelectedNodes([id]);
  };
  const matches = (event: MouseEvent) =>
    pending && Math.abs(event.clientX - pending.x) <= 3 && Math.abs(event.clientY - pending.y) <= 3;
  function mousedown(event: MouseEvent) {
    if (!event.isTrusted || !pending || event.button !== pending.button || !matches(event)) return;
    if (noteHitId(event.target) === pending.id) {
      cleanup();
      return;
    }
    const pane =
      event.target instanceof Element && event.target.classList.contains('react-flow__pane')
        ? event.target
        : null;
    const root = optionsStore.getState().domNode;
    if (!pane || !root?.contains(pane)) {
      cleanup();
      return;
    }
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (event.button !== 0) return;
    const id = pending.id;
    // D3's .drag listeners bind to the existing pane before this real event
    // reaches it. Parent zoom's listener receives no duplicate when XYDrag
    // starts because D3 owns and stops the genuine mouse event.
    drag = XYDrag<CanvasFlowNode, CanvasFlowEdge>({
      getStoreItems: () => {
        const { nodes, nodeLookup } = nodesStore.getState();
        const { edges } = edgesStore.getState();
        return {
          ...optionsStore.getState(),
          nodes,
          nodeLookup,
          edges,
          transform: viewportStore.getState().transform,
        };
      },
      onNodeMouseDown: select,
      onDragStart: () => {
        if (pending) pending.moved = true;
      },
      onDragStop: () => {
        if (pending) pending.moved = true;
        later();
      },
    });
    drag.update({ domNode: pane, nodeId: id, isSelectable: true, noDragClassName: 'nodrag' });
  }
  function mouseup() {
    if (pending) later();
  }
  function click(event: MouseEvent) {
    if (!event.isTrusted || !pending || pending.button !== 0) return;
    const token = pending;
    if (!token.moved && !matches(event)) return;
    const node = nodesStore.getState().nodeLookup.get(token.id);
    if (!node || (!token.moved && node.data.item !== token.item)) {
      cleanup();
      return;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
    if (!token.moved && !token.directSelected) {
      select(token.id);
      handlers().onNodeClick?.(event, node.internals.userNode);
      // The original trusted down happened on Pane. Match NodeWrapper's
      // browser focus without scrolling or synthesizing a pointer event.
      const el = optionsStore
        .getState()
        .domNode?.querySelector<HTMLElement>(
          '.react-flow__node[data-id="' + CSS.escape(token.id) + '"]',
        );
      if (el && el.tabIndex >= 0) el.focus({ preventScroll: true });
    }
    cleanup();
  }
  function penmove(event: PointerEvent) {
    const token = pending;
    if (!token?.pen || token.pointerId !== event.pointerId || !event.isTrusted || drag) return;
    if (
      Math.hypot(event.clientX - token.x, event.clientY - token.y) >
      Math.max(1, optionsStore.getState().nodeDragThreshold)
    )
      token.moved = true;
  }
  function penup(event: PointerEvent) {
    // Some browser pen paths do not deliver compatibility mousedown. A
    // trusted stationary tap still selects, but never simulates a drag.
    const token = pending;
    if (token?.pen && token.pointerId === event.pointerId && event.isTrusted) later();
    if (
      !token?.pen ||
      token.pointerId !== event.pointerId ||
      !event.isTrusted ||
      token.moved ||
      drag ||
      !matches(event)
    )
      return;
    const node = nodesStore.getState().nodeLookup.get(token.id);
    if (!node || node.data.item !== token.item) return;
    select(token.id);
    handlers().onNodeClick?.(event, node.internals.userNode);
    const wrapper = optionsStore
      .getState()
      .domNode?.querySelector<HTMLElement>(
        '.react-flow__node[data-id="' + CSS.escape(token.id) + '"]',
      );
    if (wrapper && wrapper.tabIndex >= 0) wrapper.focus({ preventScroll: true });
    token.directSelected = true;
    later();
  }
  function menu(event: MouseEvent) {
    if (!event.isTrusted || !pending || pending.button !== 2 || !matches(event)) return;
    const node = nodesStore.getState().nodeLookup.get(pending.id);
    if (node && node.data.item === pending.item) {
      event.stopImmediatePropagation();
      event.preventDefault();
      handlers().onNodeContextMenu?.(event, node.internals.userNode);
    }
    cleanup();
  }
  window.addEventListener('pointerdown', cleanup, true);
  window.addEventListener('mousedown', mousedown, true);
  window.addEventListener('mouseup', mouseup, true);
  window.addEventListener('pointerup', penup, true);
  window.addEventListener('pointermove', penmove, true);
  window.addEventListener('click', click, true);
  window.addEventListener('contextmenu', menu, true);
  window.addEventListener('pointercancel', cleanup, true);
  window.addEventListener('blur', cleanup);
  return {
    prime(e: PointerEvent, id: string) {
      if (
        !e.isTrusted ||
        (e.pointerType !== 'mouse' && e.pointerType !== 'pen') ||
        (e.button !== 0 && e.button !== 2) ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.metaKey
      )
        return false;
      const item = nodesStore.getState().nodeLookup.get(id)?.data.item;
      if (!item) return false;
      cleanup();
      pending = {
        id,
        button: e.button,
        x: e.clientX,
        y: e.clientY,
        moved: false,
        pointerId: e.pointerId,
        pen: e.pointerType === 'pen',
        directSelected: false,
        item,
      };
      if (e.pointerType !== 'pen') later();
      return true;
    },
    dispose() {
      cleanup();
      window.removeEventListener('pointerdown', cleanup, true);
      window.removeEventListener('mousedown', mousedown, true);
      window.removeEventListener('mouseup', mouseup, true);
      window.removeEventListener('pointerup', penup, true);
      window.removeEventListener('pointermove', penmove, true);
      window.removeEventListener('click', click, true);
      window.removeEventListener('contextmenu', menu, true);
      window.removeEventListener('pointercancel', cleanup, true);
      window.removeEventListener('blur', cleanup);
    },
  };
}
