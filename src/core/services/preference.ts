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
    reset: () => change(fallback),
    refresh() {
      try {
        const raw = localStorage.getItem(key);
        const next = raw === null ? fallback : parse(raw);
        if (Object.is(next, value)) return;
        value = next;
        listeners.forEach((cb) => cb());
      } catch {
        /* Keep the in-memory preference if storage is unavailable. */
      }
    },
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

export function choice<const T extends string>(
  key: string,
  label: string,
  fallback: NoInfer<T>,
  labels: Record<T, string>,
) {
  const options = (Object.keys(labels) as T[]).map((id) => ({ id, label: labels[id] }));
  const parse = (raw: string) => options.find((o) => o.id === raw)?.id ?? fallback;
  const store = preference<T>(key, fallback, parse);
  return {
    type: 'select' as const,
    label,
    options,
    get value() {
      return store.value;
    },
    useValue: store.useValue,
    subscribe: store.subscribe,
    change: (id: string) => store.change(parse(id)),
    reset: store.reset,
  };
}
