import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { FolderGlyph } from './FileThumbFallback';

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

  const [resolvedUrls, setResolvedUrls] = useState<ReadonlyMap<string, string>>(() => {
    const map = new Map<string, string>();
    const cached = folderPath ? getCachedFolderPreviewEntries(folderPath, maxImages) : null;
    if (cached) {
      for (const entry of cached) {
        const url = getCachedFolderThumbUrl(entry);
        if (url) map.set(entry.id, url);
      }
    }
    return map;
  });

  const onEntriesRef = useRef(onEntriesDiscovered);
  const lastNotifiedKeyRef = useRef('');
  useEffect(() => {
    onEntriesRef.current = onEntriesDiscovered;
  }, [onEntriesDiscovered]);

  const notifyEntries = useCallback((path: string, found: readonly IndexedEntrySummary[]) => {
    const sig = `${path}::${found.map(getFolderThumbCacheKey).join('|')}`;
    if (lastNotifiedKeyRef.current === sig) return;
    lastNotifiedKeyRef.current = sig;
    onEntriesRef.current?.(found);
  }, []);

  // Subscribe once per Context to fs:items-changed invalidations.
  useEffect(() => {
    if (!canScan) return;
    return subscribeFolderPreviewInvalidation((keys) => {
      if (!keys.has(defaultNormalizePath(folderPath))) return;
      lastNotifiedKeyRef.current = "";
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

  // Resolve lod1 thumbnails via backend batch IPC when not externally managed.
  useEffect(() => {
    if (externalThumbMode || !visible || !resolvedBridge || activeEntries.length === 0) {
      return;
    }

    const pendingByRequestId = new Map<string, IndexedEntrySummary>();
    const batchItems: Array<{
      id: string;
      sourcePath: string;
      archiveSource: null;
      mtimeMs: number;
      targetLod: 'lod1';
    }> = [];

    for (const entry of activeEntries) {
      if (isSvgPreviewEntry(entry)) {
        continue;
      }
      if (getCachedFolderThumbUrl(entry)) {
        continue;
      }
      if (!ctx) continue;
      const reqId = `fbt-${entry.id}:${crypto.randomUUID()}`;
      pendingByRequestId.set(reqId, entry);
      batchItems.push({
        id: reqId,
        sourcePath: entry.path,
        archiveSource: null,
        mtimeMs: entry.mtimeMs,
        targetLod: 'lod1',
      });
    }

    if (batchItems.length === 0 || !ctx) return;

    let cancelled = false;
    const dispose = ctx.on('thumb:batch-ready', ({ items }) => {
      if (cancelled) return;
      const updates: Array<[string, string]> = [];
      for (const ready of items) {
        if (ready.lodLevel !== 'lod1') continue;
        const entry = pendingByRequestId.get(ready.id);
        if (!entry) continue;
        pendingByRequestId.delete(ready.id);
        const version = ready.cacheVersion ?? ready.mtimeMs ?? entry.mtimeMs;
        const url = ready.cachePath
          ? resolvedBridge.toAssetUrl(ready.cachePath, version || undefined)
          : (ready.assetUrl ?? '');
        if (url) {
          rememberFolderThumbUrl(entry, url);
          updates.push([entry.id, url]);
        }
      }
      if (updates.length > 0) {
        setResolvedUrls((prev) => {
          const next = new Map(prev);
          for (const [id, url] of updates) {
            next.set(id, url);
          }
          return next;
        });
      }
      if (pendingByRequestId.size === 0) {
        dispose();
      }
    });

    void resolvedBridge
      .invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, { items: batchItems })
      .catch(() => {
        dispose();
      });

    return () => {
      cancelled = true;
      dispose();
    };
  }, [activeEntries, ctx, externalThumbMode, resolvedBridge, visible]);

  const urls = useMemo(() => {
    if (externalThumbMode) {
      return externalUrls ?? [];
    }
    const list: string[] = [];
    for (const entry of activeEntries) {
      let url = resolvedUrls.get(entry.id) ?? getCachedFolderThumbUrl(entry);
      if (!url && isSvgPreviewEntry(entry) && resolvedBridge) {
        url = resolvedBridge.toAssetUrl(entry.path, entry.mtimeMs > 0 ? entry.mtimeMs : undefined);
      }
      if (url) list.push(url);
    }
    return list;
  }, [activeEntries, externalThumbMode, externalUrls, resolvedBridge, resolvedUrls]);

  const handleImageError = (badUrl: string) => {
    if (externalThumbMode) return;
    for (const entry of activeEntries) {
      if (getCachedFolderThumbUrl(entry) === badUrl || resolvedUrls.get(entry.id) === badUrl) {
        deleteCachedFolderThumbUrl(entry);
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
