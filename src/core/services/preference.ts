import { useSyncExternalStore, type SetStateAction } from 'react';

// Store primitive preferences in their own keys so older raw string values remain readable.
export function preference<T extends string | boolean | number>(
  key: string,
  fallback: T,
  parse: (raw: string) => T,
) {
  const listeners = new Set<() => void>();
  let value = fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) value = parse(raw);
  } catch {
    /* Storage may be unavailable. */
  }
  const read = () => value;
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  };
  function change(next: SetStateAction<T>) {
    const result = typeof next === 'function' ? next(value) : next;
    if (Object.is(result, value)) return;
    value = result;
    try {
      localStorage.setItem(key, String(value));
    } catch {
      /* Keep session preferences usable. */
    }
    listeners.forEach((cb) => cb());
  }
  return {
    get value() {
      return value;
    },
    change,
    subscribe,
    useValue() {
      return [useSyncExternalStore(subscribe, read, read), change] as const;
    },
  };
}
export function toggle(key: string, label: string, fallback: boolean) {
  const store = preference(key, fallback, (raw) =>
    raw === 'true' ? true : raw === 'false' ? false : fallback,
  );
  return Object.assign(store, { type: 'toggle' as const, label });
}
