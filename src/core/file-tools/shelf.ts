export interface ShelfItem {
  path: string;
  name: string;
  isDir: boolean;
  size?: number;
  mtimeMs?: number;
  source: 'browse' | 'project' | 'library' | 'archive';
}

const STORAGE_KEY = 'filelane.shelf.v1';

function normalizeKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function loadInitial(): ShelfItem[] {
  try {
    if (typeof sessionStorage === 'undefined') return [];
    const parsed = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (v): v is ShelfItem =>
          Boolean(v) && typeof v.path === 'string' && typeof v.name === 'string',
      );
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

let items: ShelfItem[] = loadInitial();
let shelfOpen = false;
const listeners = new Set<() => void>();

function notify() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    }
  } catch {
    // ignore storage errors
  }
  for (const listener of listeners) listener();
}

export function isShelfOpen(): boolean {
  return shelfOpen;
}

export function setShelfOpen(open: boolean): void {
  if (shelfOpen === open) return;
  shelfOpen = open;
  for (const listener of listeners) listener();
}

export function toggleShelfOpen(): void {
  setShelfOpen(!shelfOpen);
}

export function subscribeShelf(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getShelfItems(): readonly ShelfItem[] {
  return items;
}

export function addToShelf(entries: readonly ShelfItem[]): number {
  if (entries.length === 0) return 0;
  const seen = new Set(items.map((it) => normalizeKey(it.path)));
  const added: ShelfItem[] = [];
  for (const entry of entries) {
    const key = normalizeKey(entry.path);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    added.push(entry);
  }
  if (added.length === 0) return 0;
  items = [...items, ...added];
  notify();
  return added.length;
}

export function removeFromShelf(path: string): void {
  const key = normalizeKey(path);
  const next = items.filter((it) => normalizeKey(it.path) !== key);
  if (next.length === items.length) return;
  items = next;
  notify();
}

export function clearShelf(): void {
  if (items.length === 0) return;
  items = [];
  notify();
}
