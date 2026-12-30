import { defaultNormalizePath as watchPathKey } from '../file-browser/logic/format';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from './bridge.service';

type Bridge = Pick<BridgeService, 'invoke'> & Partial<Pick<BridgeService, 'directoryWatchSession'>>;
type Slot = {
  path: string; key: string; recursive: boolean; refs: number;
  state: 'idle' | 'opening' | 'open' | 'closing';
  retry?: ReturnType<typeof setTimeout>;
  backoff: number;
};
const registries = new WeakMap<Bridge, Map<string, Slot>>();
const sessionRegistries = new Map<symbol, Map<string, Slot>>();
export { watchPathKey };
export function pathInWatch(path: string, root: string): boolean {
  const child = watchPathKey(path), parent = watchPathKey(root);
  return child === parent || child.startsWith(parent + '/');
}
export function watchRescanTouches(path: string, root: string, recursive: boolean): boolean {
  return pathInWatch(path, root) || (recursive && pathInWatch(root, path));
}

/** Share the smallest set of OS subscriptions for all views on this bridge.
 * Install replacement coverage before closing an old handle during navigation.
 * A folder without descendants on screen uses a nonrecursive handle (important for drive roots).
 */
export function acquireDirectoryWatch(bridge: Bridge, path: string, recursive = false): () => void {
  if (!path) return () => {};
  // Real Cordis service reads are ephemeral proxies. The underlying session
  // token remains identical, so StrictMode cleanup can never unregister a
  // physical directory which another view has already leased on a new proxy.
  const session = bridge.directoryWatchSession;
  let slots = session ? sessionRegistries.get(session) : registries.get(bridge);
  if (!slots) {
    slots = new Map();
    if (session) sessionRegistries.set(session, slots);
    else registries.set(bridge, slots);
  }
  const registry = slots;
  const key = watchPathKey(path);
  const id = (recursive ? 'tree:' : 'dir:') + key;
  let slot = registry.get(id);
  if (!slot) registry.set(id, slot = { path, key, recursive, refs: 0, state: 'idle', backoff: 1000 });
  const leased = slot;
  leased.refs++;
  function reconcile() {
    const all = [...registry.entries()];
    const wanted = all.map(([, s]) => s).filter(s => s.refs > 0);
    // An unavailable recursive root must not prevent watching a reachable child.
    const covers = (a: Slot, b: Slot) => a !== b && a.recursive && pathInWatch(b.key, a.key);
    const minimal = new Set(wanted.filter(s => !wanted.some(a => !a.retry && covers(a, s))));
    for (const [id, s] of all) {
      const args = s.recursive ? { rootPath: s.path } : { rootPath: s.path, recursive: false };
      if (minimal.has(s) && s.state === 'idle' && !s.retry) {
        s.state = 'opening';
        void bridge.invoke(IPC_COMMANDS.FS_WATCH_DIRECTORY, args).then(() => {
          s.state = 'open'; s.backoff = 1000; reconcile();
        }, () => {
          s.state = 'idle';
          if (s.refs) {
            s.retry = setTimeout(() => { s.retry = undefined; reconcile(); }, s.backoff);
            s.backoff = Math.min(30000, s.backoff * 2);
          }
          reconcile();
        });
      } else if (!minimal.has(s)) {
        if (!s.refs && s.retry) { clearTimeout(s.retry); s.retry = undefined; }
        // A previous, broader subscription remains valid while replacement opens.
        const needed = wanted.some(w => (s === w || covers(s, w)) &&
          ![...minimal].some(m => m.state === 'open' && (m === w || covers(m, w))));
        if (s.state === 'open' && !needed) {
          s.state = 'closing';
          void bridge.invoke(IPC_COMMANDS.FS_UNWATCH_DIRECTORY, args).catch(() => {}).then(() => {
            s.state = 'idle'; reconcile();
          });
        } else if (!s.refs && s.state === 'idle') registry.delete(id);
      }
    }
    if (session && registry.size === 0 && sessionRegistries.get(session) === registry)
      sessionRegistries.delete(session);
  }
  reconcile();
  let released = false;
  return () => { if (!released) { released = true; leased.refs--; reconcile(); } };
}
