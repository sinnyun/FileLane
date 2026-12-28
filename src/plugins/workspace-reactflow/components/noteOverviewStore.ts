import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { CanvasItem } from '@shared/domain';

// Upper bounds (not the exact viewport zoom): never simplify a card that is
// still readable. Quantization avoids updating thousands of subscriptions on
// every wheel tick; the two thresholds add hysteresis at the overview boundary.
const bands = [0.06, 0.09, 0.12, 0.16];
export function noteOverviewBand(zoom: number, previous: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0 || zoom > (previous ? 0.16 : 0.12)) return 0;
  if (previous && zoom <= previous && zoom >= previous * 0.7) return previous;
  return bands.find((v) => zoom <= v) ?? 0;
}

export function plainOverviewNote(item: CanvasItem, band: number): boolean {
  return (
    band > 0 &&
    item.kind === 'note' &&
    !item.parentGroupId &&
    item.rotation === 0 &&
    item.size.width > 0 &&
    item.size.height > 0 &&
    item.size.width * band <= 32 &&
    item.size.height * band <= 24 &&
    Object.keys(item.metadata).every((k) => ['content', 'summary', 'excerpt'].includes(k))
  );
}

export class NoteOverviewStore {
  private band = 0;
  private allowed = false;
  private wiring = false;
  private directInput = false;
  private hovering: string | null = null;
  private focused: string | null = null;
  private subs = new Map<string, Set<() => void>>();
  private measure:
    | ((updates: Map<string, { id: string; nodeElement: HTMLDivElement; force: true }>) => void)
    | null = null;
  private pending = new Map<string, { id: string; nodeElement: HTMLDivElement; force: true }>();
  private scheduled = false;

  setMeasure(fn: typeof this.measure) {
    this.measure = fn;
    if (!fn) this.pending.clear();
  }
  restored(id: string, element: HTMLDivElement) {
    if (!this.measure) return;
    this.pending.set(id, { id, nodeElement: element, force: true });
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.flushMeasurements();
    });
  }
  flushMeasurements() {
    if (!this.pending.size) return;
    const updates = this.pending;
    this.pending = new Map();
    for (const [id, v] of updates) if (!v.nodeElement.isConnected) updates.delete(id);
    if (updates.size) this.measure?.(updates);
  }

  subscribe(id: string, listener: () => void): () => void {
    const set = this.subs.get(id) ?? new Set();
    this.subs.set(id, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.subs.delete(id);
    };
  }
  hybridAllowed(): boolean { return this.allowed && this.band > 0 && !this.wiring && !this.directInput; }
  read(id: string): number {
    return this.allowed &&
      !this.wiring &&
      !this.directInput &&
      id !== this.hovering &&
      id !== this.focused
      ? this.band
      : 0;
  }
  configure(allowed: boolean, zoom: number): void {
    const band = noteOverviewBand(zoom, this.band);
    if (band === this.band && allowed === this.allowed) return;
    this.allowed = allowed;
    this.band = band;
    this.notify();
  }
  camera(zoom: number) {
    this.configure(this.allowed, zoom);
  }
  // A touch-capable laptop can still have a real mouse. Device capability
  // alone must not force every mouse gesture down the full-content path.
  inputMode(pointerType: string): void {
    if (!pointerType) return;
    const direct = pointerType === 'touch' || pointerType === 'pen';
    if (this.directInput !== direct) {
      this.directInput = direct;
      if (this.allowed && this.band) this.notify();
    }
  }
  setWiring(on: boolean) {
    if (on !== this.wiring) {
      this.wiring = on;
      if (this.allowed && this.band) this.notify();
    }
  }
  setHot(kind: 'hover' | 'focus', id: string | null) {
    const previous = kind === 'hover' ? this.hovering : this.focused;
    if (previous === id) return;
    if (kind === 'hover') this.hovering = id;
    else this.focused = id;
    if (!this.allowed || !this.band || this.wiring) return;
    if (previous) this.subs.get(previous)?.forEach((fn) => fn());
    if (id) this.subs.get(id)?.forEach((fn) => fn());
  }
  private notify() {
    this.subs.forEach((listeners) => listeners.forEach((fn) => fn()));
  }
}

export const NoteOverviewContext = createContext<NoteOverviewStore | null>(null);
export function useNoteOverview(item: CanvasItem): boolean {
  const store = useContext(NoteOverviewContext);
  const subscribe = useCallback(
    (fn: () => void) => store?.subscribe(item.id, fn) ?? (() => {}),
    [store, item.id],
  );
  const snapshot = useCallback(() => store?.read(item.id) ?? 0, [store, item.id]);
  return plainOverviewNote(item, useSyncExternalStore(subscribe, snapshot, snapshot));
}

export function noteHitId(target: EventTarget | null): string | null {
  return target instanceof Element
    ? (target.closest<HTMLElement>('.react-flow__node[data-id]')?.dataset.id ?? null)
    : null;
}
