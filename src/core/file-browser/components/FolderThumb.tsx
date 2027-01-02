import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../../services/bridge.service';
import {
  deleteCachedFolderThumbUrl,
  getCachedFolderPreviewEntries,
  getCachedFolderThumbUrl,
  getFolderThumbCacheKey,
  isSvgPreviewEntry,
  loadFolderPreviewEntries,
  MAX_FOLDER_PREVIEW_IMAGES,
  rememberFolderThumbUrl,
  subscribeFolderPreviewInvalidation,
  type FolderChildrenFetcher,
} from '../logic/folderThumbPreview';
import { defaultNormalizePath } from '../logic/format';
import { fileExtensionOf } from '../../services/assetMedia.service';
import { requestVisibleThumb } from '../logic/visibleThumbBatch';
import { FolderGlyph } from './FileThumbFallback';

const noSubscription = () => () => {};

export interface FolderThumbCollageProps {
  urls: readonly string[];
  compact?: boolean;
  size?: number;
  className?: string;
  onImageError?: (url: string) => void;
}

/**
 * Pure presentation component for a folder's internal image thumbnail preview.
 * Renders the standard FolderGlyph when no images are available, a compact
 * tabbed single-cover preview for list/detail rows, or a 1–4 image mosaic
 * framed inside a folder-tab shell for cards and canvas tiles.
 */
export function FolderThumbCollage({
  urls,
  compact = false,
  size,
  className,
  onImageError,
}: FolderThumbCollageProps) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const visibleUrls = useMemo(() => {
    const cap = compact ? 1 : MAX_FOLDER_PREVIEW_IMAGES;
    const out: string[] = [];
    for (const url of urls) {
      if (!url || failed.has(url)) continue;
      out.push(url);
      if (out.length >= cap) break;
    }
    return out;
  }, [compact, failed, urls]);

  if (visibleUrls.length === 0) {
    return <FolderGlyph size={size} />;
  }

  const rootClass = [
    'fl-fb-folder-preview',
    compact ? 'is-compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClass} aria-hidden="true">
      <div className="fl-fb-folder-shell">
        <span className="fl-fb-folder-tab" />
        <div className="fl-fb-folder-collage" data-count={visibleUrls.length}>
          {visibleUrls.map((url) => (
            <img
              key={url}
              src={url}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => {
                setFailed((prev) => {
                  const next = new Set(prev);
                  next.add(url);
                  return next;
                });
                onImageError?.(url);
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export interface FolderThumbProps {
  folderPath: string;
  ctx?: Context;
  bridge?: BridgeService;
  compact?: boolean;
  size?: number;
  className?: string;
  maxImages?: number;
  /** Optional custom directory listing function (e.g. canvas silent listing). */
  listChildren?: FolderChildrenFetcher;
  /** Optional callback notifying parent of discovered image entries (canvas mode). */
  onEntriesDiscovered?: (entries: readonly IndexedEntrySummary[]) => void;
  /** Optional externally managed thumbnail URLs matching discovered entries (canvas mode). */
  externalUrls?: readonly string[];
  /** Disable backend thumbnail fetching (used when external store manages it). */
  externalThumbMode?: boolean;
}

export function FolderThumb({
  folderPath,
  ctx,
  bridge,
  compact = false,
  size,
  className,
  maxImages = compact ? 1 : MAX_FOLDER_PREVIEW_IMAGES,
  listChildren,
  onEntriesDiscovered,
  externalUrls,
  externalThumbMode = false,
}: FolderThumbProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const [revision, setRevision] = useState(0);
  const resolvedBridge = bridge ?? ctx?.bridge;
  const canScan = Boolean(folderPath && (listChildren || resolvedBridge));

  const [entriesState, setEntriesState] = useState<{
    path: string;
    revision: number;
    entries: IndexedEntrySummary[];
  }>(() => ({
    path: folderPath,
    revision: 0,
    entries: folderPath ? getCachedFolderPreviewEntries(folderPath, maxImages) ?? [] : [],
  }));

  const [resolvedUrls, setResolvedUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const currentGeneration = useRef(0);
  const onEntriesRef = useRef(onEntriesDiscovered);
  const lastNotifiedKeyRef = useRef('');
  useEffect(() => {
    onEntriesRef.current = onEntriesDiscovered;
  }, [onEntriesDiscovered]);

  const notifyEntries = useCallback((path: string, found: readonly IndexedEntrySummary[]) => {
    const sig = `${path}::${found.map(e => getFolderThumbCacheKey(e)).join('|')}`;
    if (lastNotifiedKeyRef.current === sig) return;
    lastNotifiedKeyRef.current = sig;
    onEntriesRef.current?.(found);
  }, []);

  // Subscribe once per Context to fs:items-changed invalidations.
  useEffect(() => {
    if (!canScan) return;
    return subscribeFolderPreviewInvalidation((keys) => {
      if (!keys.has(defaultNormalizePath(folderPath))) return;
      lastNotifiedKeyRef.current = '';
      currentGeneration.current += 1;
      setResolvedUrls(new Map());
      setRevision((n) => n + 1);
    }, ctx);
  }, [canScan, ctx, folderPath]);

  // Lazy-activate when the folder card approaches the viewport.
  useEffect(() => {
    if (!canScan || visible) return;
    const node = hostRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          observer.disconnect();
          setVisible(true);
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canScan, visible]);

  // Discover representative image entries inside the folder (cached, bounded BFS).
  useEffect(() => {
    if (!visible || !canScan) return;
    const fetcher: FolderChildrenFetcher =
      listChildren ??
      ((parentPath, offset, limit) =>
        resolvedBridge!.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
          parentPath,
          offset,
          limit,
          includeHidden: false,
        }));

    let cancelled = false;
    void loadFolderPreviewEntries(folderPath, fetcher, maxImages).then((found) => {
      if (cancelled) return;
      setEntriesState({ path: folderPath, revision, entries: found });
      notifyEntries(folderPath, found);
    });
    return () => {
      cancelled = true;
    };
  }, [canScan, folderPath, listChildren, maxImages, notifyEntries, resolvedBridge, revision, visible]);

  const activeEntries = useMemo(
    () =>
      entriesState.path === folderPath && entriesState.revision === revision
        ? entriesState.entries
        : (getCachedFolderPreviewEntries(folderPath, maxImages) ?? []),
    [entriesState, folderPath, maxImages, revision],
  );

  // If cached entries are already available on mount/update in external mode, notify immediately.
  useEffect(() => {
    if (externalThumbMode && visible && activeEntries.length > 0) {
      notifyEntries(folderPath, activeEntries);
    }
  }, [activeEntries, externalThumbMode, folderPath, notifyEntries, visible]);

  const media = ctx?.assetMedia;
  const providerFor = (entry: IndexedEntrySummary) =>
    media?.thumbnailProviderKey(fileExtensionOf(entry.path)) ?? '';
  // Subscribe by the providers actually used by this collage, not a global version.
  const providerSnapshot = useSyncExternalStore(media?.subscribe ?? noSubscription, () =>
    externalThumbMode ? '[]' : JSON.stringify(activeEntries.map(providerFor)));
  const providers = useMemo<string[]>(() => JSON.parse(providerSnapshot), [providerSnapshot]);

  // Use the same batched native request/result listener as ordinary file cards.
  useEffect(() => {
    if (externalThumbMode || !visible || !resolvedBridge || !ctx) return;
    const stops: Array<() => void> = [];
    const generation = currentGeneration.current;
    activeEntries.forEach((entry, i) => {
      const provider = providers[i] ?? '';
      if ((!provider && isSvgPreviewEntry(entry)) || getCachedFolderThumbUrl(entry, provider)) return;
      const key = getFolderThumbCacheKey(entry, provider);
      const stop = requestVisibleThumb(ctx, resolvedBridge, 'mosaic:' + generation + ':' + key,
        entry.path, entry.mtimeMs, ready => {
          if (generation !== currentGeneration.current ||
            (ctx.assetMedia?.thumbnailProviderKey(fileExtensionOf(entry.path)) ?? '') !== provider) return;
          const version = ready.cacheVersion ?? ready.mtimeMs ?? entry.mtimeMs;
          const url = ready.cachePath ? resolvedBridge.toAssetUrl(ready.cachePath, version || undefined) : ready.assetUrl;
          if (!url) return;
          rememberFolderThumbUrl(entry, url, provider);
          setResolvedUrls(previous => new Map(previous).set(key, url));
        });
      stops.push(stop);
    });
    return () => stops.forEach(stop => stop());
  }, [activeEntries, ctx, externalThumbMode, providers, resolvedBridge, visible]);

  const urls = useMemo(() => {
    if (externalThumbMode) {
      return externalUrls ?? [];
    }
    const list: string[] = [];
    for (const [i, entry] of activeEntries.entries()) {
      const provider = providers[i] ?? '';
      let url = resolvedUrls.get(getFolderThumbCacheKey(entry, provider)) ?? getCachedFolderThumbUrl(entry, provider);
      if (!url && !provider && isSvgPreviewEntry(entry) && resolvedBridge) {
        url = resolvedBridge.toAssetUrl(entry.path, entry.mtimeMs > 0 ? entry.mtimeMs : undefined);
      }
      if (url) list.push(url);
    }
    return list;
  }, [activeEntries, externalThumbMode, externalUrls, providers, resolvedBridge, resolvedUrls]);

  const handleImageError = (badUrl: string) => {
    if (externalThumbMode) return;
    for (const [i, entry] of activeEntries.entries()) {
      const provider = providers[i] ?? '';
      const key = getFolderThumbCacheKey(entry, provider);
      if (getCachedFolderThumbUrl(entry, provider) === badUrl || resolvedUrls.get(key) === badUrl) {
        deleteCachedFolderThumbUrl(entry, provider);
        setResolvedUrls(previous => { const next = new Map(previous); next.delete(key); return next; });
      }
    }
  };

  return (
    <div
      ref={hostRef}
      className={urls.length > 0 ? 'fl-fb-folder-host has-preview' : 'fl-fb-folder-host'}
    >
      <FolderThumbCollage
        urls={urls}
        compact={compact}
        size={size}
        className={className}
        onImageError={handleImageError}
      />
    </div>
  );
}
