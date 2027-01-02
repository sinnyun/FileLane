import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { forgetRecentThumbsIn } from './recentThumbs';
import { defaultNormalizePath, inNormalizedDirectory } from './format';

// One bus listener per live Context; only mounted cards for the changed file wake up.
// Keep bounded recent path versions so switching views does not revive an old warm URL.
type Listener = () => void;
interface Registry {
  changed: Map<string, number>;
  listeners: Map<string, Set<Listener>>;
  sequence: number;
}
const registries = new WeakMap<Context, Registry>();
function registry(ctx: Context): Registry {
  let r = registries.get(ctx);
  if (r) return r;
  const state: Registry = { changed: new Map(), listeners: new Map(), sequence: 0 };
  ctx.on('fs:items-changed', ({ changes, rootPath, rescanRequired }) => {
    const affected = new Set(changes.map(c => defaultNormalizePath(c.path)));
    if (rescanRequired && rootPath) {
      const root = defaultNormalizePath(rootPath);
      for (const path of forgetRecentThumbsIn(root)) affected.add(path);
      for (const path of state.listeners.keys()) if (inNormalizedDirectory(path, root)) affected.add(path);
    }
    for (const path of affected) {
      if (!path) continue;
      state.changed.delete(path);
      state.changed.set(path, ++state.sequence);
      state.listeners.get(path)?.forEach(fn => fn());
    }
    // Evict oldest non-visible records first, never reset a mounted card's version.
    if (state.changed.size > 1024) {
      for (const path of state.changed.keys()) {
        if (!state.listeners.has(path)) state.changed.delete(path);
        if (state.changed.size <= 1024) break;
      }
    }
  });
  registries.set(ctx, state);
  return state;
}
export function useLiveThumbRevision(ctx: Context | undefined, source: string | undefined): number {
  const path = source ? defaultNormalizePath(source) : '';
  const subscribe = useCallback((fn: Listener) => {
    if (!ctx || !path) return () => {};
    const r = registry(ctx);
    let set = r.listeners.get(path);
    if (!set) r.listeners.set(path, set = new Set());
    set.add(fn);
    return () => {
      set.delete(fn);
      if (!set.size) r.listeners.delete(path);
    };
  }, [ctx, path]);
  const snapshot = useCallback(() => ctx && path ? registries.get(ctx)?.changed.get(path) ?? 0 : 0, [ctx, path]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
