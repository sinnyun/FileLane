import { defaultNormalizePath, inNormalizedDirectory } from './format';

// Keep loaded URLs (never React DOM nodes or picker blob URLs) across view unmounts.
const recent = new Map<string, { image: HTMLImageElement; path: string }>();
export function forgetRecentThumbs() { recent.clear(); }
export function removeRecentThumb(key: string) { recent.delete(key); }
export function recentThumb(key: string) { return recent.get(key)?.image.getAttribute('src'); }
export function rememberThumb(key: string, path: string | undefined, url: string) {
  if (!key || !path || url.startsWith('blob:')) return;
  const previous = recent.get(key);
  const value = previous ?? { image: new Image(), path: defaultNormalizePath(path) };
  if (value.image.getAttribute('src') !== url) value.image.src = url;
  recent.delete(key);
  recent.set(key, value);
  if (recent.size > 256) recent.delete(recent.keys().next().value!);
}

/** Watch overflow has no per-file events: invalidate only warm files in that scope. */
export function forgetRecentThumbsIn(root: string): Set<string> {
  const paths = new Set<string>();
  for (const [key, value] of recent) {
    if (!inNormalizedDirectory(value.path, root)) continue;
    recent.delete(key);
    paths.add(value.path);
  }
  return paths;
}
