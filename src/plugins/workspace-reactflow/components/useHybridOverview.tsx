import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import type { ReactFlowStoreApi } from '@xyflow/react';
import type { CanvasFlowNode, CanvasFlowEdge } from '../types';
import { NoteOverviewContext, noteHitId } from './noteOverviewStore';
import {
  HybridGeometry,
  eligibleHybrid,
  canStaticHybrid,
  type HybridEntry,
  type HybridRun,
} from './hybridPlan';
import type { ReactNode } from 'react';
import { HybridPaperLayer } from './hybridPaperLayer';
import { hybridOverview } from '../settings';
import { bindColdMouse, type HybridHandlers } from './hybridColdMouse';

type Stores = ReactFlowStoreApi<CanvasFlowNode, CanvasFlowEdge>;
type Input = { ready: boolean; hover: string | null; held: string | null; force: boolean };
const initial: Input = { ready: false, hover: null, held: null, force: false };
const inactiveSubscription = () => () => {};
function stableEntries(a: readonly HybridEntry[], b: readonly HybridEntry[]) {
  return (
    a.length === b.length &&
    a.every((e, i) => {
      const f = b[i]!;
      return (
        e.id === f.id &&
        e.minX === f.minX &&
        e.minY === f.minY &&
        e.maxX === f.maxX &&
        e.maxY === f.maxY &&
        e.node.data.item === f.node.data.item &&
        e.z === f.z
      );
    })
  );
}
export function useHybridOverview(
  nativeIds: string[],
  stores: Stores,
  props: HybridHandlers & { rfId: string },
  mixed = false,
) {
  const overview = useContext(NoteOverviewContext);
  const [enableHybrid] = hybridOverview.useValue();
  const [surfaceFailure, setSurfaceFailure] = useState(false);
  const onUnavailable = useCallback(() => {
    setSurfaceFailure(true);
  }, []);
  const handlerRef = useRef(props);
  handlerRef.current = props;
  const rfId = props.rfId;
  const { nodesStore, edgesStore, viewportStore, connectionStore, optionsStore } = stores;
  const listen = !!overview && enableHybrid && !surfaceFailure;
  const nodes = useSyncExternalStore(
    listen ? nodesStore.subscribe : inactiveSubscription,
    nodesStore.getState,
    nodesStore.getState,
  );
  const edges = useSyncExternalStore(
    listen ? edgesStore.subscribe : inactiveSubscription,
    edgesStore.getState,
    edgesStore.getState,
  );
  const vp = useSyncExternalStore(
    listen ? viewportStore.subscribe : inactiveSubscription,
    viewportStore.getState,
    viewportStore.getState,
  );
  const connection = useSyncExternalStore(
    listen ? connectionStore.subscribe : inactiveSubscription,
    connectionStore.getState,
    connectionStore.getState,
  );
  const [input, setInput] = useState(initial);
  const inputRef = useRef(input);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const lastRuns = useRef<HybridRun[]>([]);
  const geometry = useRef(new HybridGeometry());
  const subscribePolicy = useCallback(
    (fn: () => void) =>
      listen ? (overview?.subscribe('__hybrid_policy__', fn) ?? (() => {})) : () => {},
    [overview, listen],
  );
  const readPolicy = useCallback(() => overview?.hybridAllowed() ?? false, [overview]);
  const policy = useSyncExternalStore(subscribePolicy, readPolicy, readPolicy);
  const lastNative = useRef<string[]>([]);
  const priorScene = useRef<ReturnType<HybridGeometry['plan']> | null>(null);
  const [, , zoom] = vp.transform;
  const pureEligible = listen && eligibleHybrid(nodes.nodeLookup, zoom, edges.edges.length, false);
  const mixedPlan = mixed && !pureEligible;
  const supported =
    enableHybrid &&
    !surfaceFailure &&
    policy &&
    input.ready &&
    !input.force &&
    !connection.connection.inProgress &&
    !connection.connectionClickStartHandle &&
    (pureEligible ||
      (mixedPlan && eligibleHybrid(nodes.nodeLookup, zoom, edges.edges.length, true)));
  const plan = useMemo(() => {
    if (!supported) return null;
    const active = new Set([input.hover, input.held].filter((id): id is string => id !== null));
    geometry.current.update(nodes.nodeLookup, nativeIds);
    if (mixedPlan) {
      for (const node of nodes.nodeLookup.values())
        if ((active.has(node.id) || node.selected || node.dragging) && !canStaticHybrid(node))
          return null;
    }
    const next = geometry.current.plan(active, mixedPlan);
    // A dense promotion closure is more expensive than the original native path.
    if (
      mixedPlan &&
      (next.nativeIds.length >= 1000 || next.nativeIds.length > 0.25 * nativeIds.length)
    )
      return null;
    return next.runs.length <= 8 && next.runs.length * vp.width * vp.height <= 16 * 1024 * 1024
      ? next
      : null;
  }, [
    supported,
    nodes.nodeLookup,
    nodes,
    nativeIds,
    input.hover,
    input.held,
    zoom,
    vp.width,
    vp.height,
    mixedPlan,
  ]);
  useLayoutEffect(() => {
    priorScene.current = plan;
  }, [plan]);
  if (plan) {
    lastRuns.current = plan.runs.map((r) => {
      const old = lastRuns.current.find((p) => p.key === r.key);
      return old && old.overlap === r.overlap && stableEntries(old.entries, r.entries)
        ? { ...r, entries: old.entries }
        : r;
    });
    if (
      lastNative.current.length !== plan.nativeIds.length ||
      lastNative.current.some((id, i) => id !== plan.nativeIds[i])
    )
      lastNative.current = plan.nativeIds;
  } else lastRuns.current = [];
  useLayoutEffect(() => {
    if (!overview || !enableHybrid || surfaceFailure) {
      inputRef.current = initial;
      setInput(initial);
      return;
    }
    const cold = bindColdMouse(stores, () => handlerRef.current);
    let externalDrag = false;
    let directPen: {
      id: string;
      x: number;
      y: number;
      time: number;
      pointerId: number;
      item: CanvasFlowNode['data']['item'];
    } | null = null;
    function host() {
      return optionsStore.getState().domNode;
    }
    function update(next: Input) {
      const old = inputRef.current;
      if (
        old.ready === next.ready &&
        old.hover === next.hover &&
        old.held === next.held &&
        old.force === next.force
      )
        return;
      inputRef.current = next;
      flushSync(() => {
        overview?.setHot('hover', next.hover);
        setInput(next);
      });
    }
    function targetId(x: number, y: number) {
      const root = host();
      if (!root) return null;
      const rect = root.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
      const [tx, ty, z] = viewportStore.getState().transform;
      return priorScene.current?.hit((x - rect.left - tx) / z, (y - rect.top - ty) / z) ?? null;
    }
    function inside(e: Event) {
      return e.target instanceof Node && !!host()?.contains(e.target);
    }
    function surface(e: Event) {
      return (
        e.target instanceof Element &&
        !!(e.target.closest('.react-flow__node') || e.target.classList.contains('react-flow__pane'))
      );
    }
    function force() {
      update({ ...initial, force: true });
    }
    function move(e: PointerEvent) {
      if (!e.isTrusted || !inside(e) || !surface(e) || externalDrag) return;
      if (e.pointerType !== 'mouse') {
        if (e.pointerType === 'pen') {
          const id = targetId(e.clientX, e.clientY);
          if (id && priorScene.current?.staticEntries.some((r) => r.id === id)) {
            const item = nodesStore.getState().nodeLookup.get(id)?.data.item;
            if (item)
              directPen = {
                id,
                x: e.clientX,
                y: e.clientY,
                time: performance.now(),
                item,
                pointerId: e.pointerId,
              };
          }
        }
        force();
        return;
      }
      directPen = null;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (e.buttons) return;
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.matches('input,textarea,[contenteditable=true]')
      )
        return;
      // Don't dismiss a keyboard-focused node to save a few shells.
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.matches(':focus-visible') &&
        host()?.contains(document.activeElement)
      )
        return;
      const id = noteHitId(e.target) ?? targetId(e.clientX, e.clientY);
      update({ ready: true, hover: id, held: null, force: false });
    }
    function down(e: PointerEvent) {
      if (!inside(e) || !surface(e)) return;
      if (e.pointerType !== 'mouse') {
        // Browser may keep the old Pane target for the first pen contact
        // even though pointerover already restored every native wrapper.
        // Reuse the actual ordinary-card hit and trusted pen compatibility
        // mouse events; no synthetic pointer or fake drag.
        if (e.pointerType === 'pen' && e.isPrimary && e.button === 0 && !noteHitId(e.target)) {
          const hit = targetId(e.clientX, e.clientY);
          const id =
            hit && priorScene.current?.staticEntries.some((r) => r.id === hit)
              ? hit
              : directPen &&
                  performance.now() - directPen.time < 1200 &&
                  directPen.pointerId === e.pointerId &&
                  nodesStore.getState().nodeLookup.get(directPen.id)?.data.item ===
                    directPen.item &&
                  Math.abs(e.clientX - directPen.x) <= 3 &&
                  Math.abs(e.clientY - directPen.y) <= 3
                ? directPen.id
                : null;
          force();
          const restored = noteHitId(document.elementFromPoint(e.clientX, e.clientY));
          if (id && restored === id && cold.prime(e, id)) {
            directPen = null;
            force();
            e.stopPropagation();
            return;
          }
        }
        directPen = null;
        force();
        return;
      }
      if (!priorScene.current) return;
      const target = noteHitId(e.target);
      const hit = targetId(e.clientX, e.clientY);
      if (
        hit !== null &&
        target === null &&
        priorScene.current.staticEntries.some((entry) => entry.id === hit)
      ) {
        if (cold.prime(e, hit)) {
          update({ ready: true, hover: hit, held: hit, force: false });
          // Browser chose the old Pane target; the following real mousedown
          // is handled by XYDrag, not a fabricated event.
          e.stopPropagation();
          return;
        }
        force();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (target) {
        update({ ...inputRef.current, hover: target, held: target });
        const el = (e.target as Element).closest<HTMLDivElement>('.react-flow__node');
        if (el)
          optionsStore
            .getState()
            .updateNodeInternals(
              new Map([[target, { id: target, nodeElement: el, force: true }]]),
              { triggerFitView: false },
            );
      } else update({ ...inputRef.current, held: null });
    }
    function up() {
      if (!inputRef.current.held) return;
      // No sync unmount in the capture phase before XYDrag handles its mouseup.
      const released = inputRef.current;
      setTimeout(() => {
        const current = inputRef.current;
        if (current === released && current.held) {
          inputRef.current = { ...current, held: null };
          setInput(inputRef.current);
        }
      });
    }
    function keyboard(e: KeyboardEvent) {
      if (['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key) || inside(e)) {
        directPen = null;
        force();
      }
    }
    function focus(e: FocusEvent) {
      if (
        e.target instanceof HTMLElement &&
        e.target.matches(':focus-visible,input,textarea,[contenteditable=true]') &&
        inside(e)
      )
        force();
    }
    const outside = () => {
      directPen = null;
      if (inputRef.current.ready || inputRef.current.held) force();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerover', move, true);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', outside, true);
    window.addEventListener('blur', outside);
    window.addEventListener('keydown', keyboard, true);
    window.addEventListener('focusin', focus, true);
    const startExternal = () => {
      externalDrag = true;
      outside();
    };
    const endExternal = () => {
      externalDrag = false;
    };
    window.addEventListener('dragenter', startExternal, true);
    window.addEventListener('dragover', startExternal, true);
    window.addEventListener('drop', endExternal, true);
    window.addEventListener('dragend', endExternal, true);
    const leaveExternal = (e: DragEvent) => {
      if (!e.relatedTarget) endExternal();
    };
    window.addEventListener('dragleave', leaveExternal, true);
    return () => {
      cold.dispose();
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerover', move, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', outside, true);
      window.removeEventListener('blur', outside);
      window.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('focusin', focus, true);
      window.removeEventListener('dragenter', startExternal, true);
      window.removeEventListener('dragover', startExternal, true);
      window.removeEventListener('drop', endExternal, true);
      window.removeEventListener('dragend', endExternal, true);
      window.removeEventListener('dragleave', leaveExternal, true);
    };
  }, [overview, optionsStore, viewportStore, nodesStore, enableHybrid, surfaceFailure]);
  // Re-evaluate a stationary mouse after camera changes. Layout effects run
  // before the next browser click; no fabricated event or new graph state.
  useLayoutEffect(() => {
    if (!plan || input.held || !pointer.current) return;
    const root = optionsStore.getState().domNode;
    if (!root) return;
    const rect = root.getBoundingClientRect(),
      p = pointer.current;
    const [tx, ty, z] = vp.transform;
    const id = plan.hit((p.x - rect.left - tx) / z, (p.y - rect.top - ty) / z);
    if (id !== inputRef.current.hover) {
      const next = { ...inputRef.current, hover: id };
      inputRef.current = next;
      overview?.setHot('hover', id);
      setInput(next);
    }
  }, [plan, vp.transform, input.held, optionsStore, overview]);
  const [x, y, z] = vp.transform;
  const camera = {
    x,
    y,
    zoom: z,
    width: vp.width,
    height: vp.height,
    pixelRatio: Math.min(
      devicePixelRatio || 1,
      2,
      Math.sqrt(
        (16 * 1024 * 1024) /
          Math.max(1, vp.width * vp.height * Math.max(1, plan?.runs.length ?? 1)),
      ),
    ),
  };
  const dimmed = Array.from(nodes.nodeLookup.values()).some((n) => n.selected);
  return {
    nativeIds: plan ? lastNative.current : nativeIds,
    compose: (children: ReactNode[]) => {
      if (!plan) return children;
      const result: Array<{ order: number; view: ReactNode }> = children.map((view, i) => ({
        view,
        order: plan.nativePositions[i]!,
      }));
      for (const run of lastRuns.current)
        result.push({
          order: run.order,
          view: (
            <HybridPaperLayer
              key={rfId + '-' + run.key}
              entries={run.entries}
              camera={camera}
              dimmed={dimmed}
              overlap={run.overlap}
              zIndex={run.z}
              onUnavailable={onUnavailable}
            />
          ),
        });
      return result.sort((a, b) => a.order - b.order).map((r) => r.view);
    },
  };
}
