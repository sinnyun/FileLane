import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { observeVisibleThumb, requestVisibleThumb } from '../logic/visibleThumbBatch';
import type { BridgeService } from '../../services/bridge.service';
import { FileThumbFallback } from './FileThumbFallback';
import { FolderThumb } from './FolderThumb';
import { useLiveThumbRevision } from '../logic/liveThumbRevision';
import { mediaCategoryOf } from '../logic/media-formats';
import type { FileBrowserItem } from '../types';
import { fileExtensionOf } from '../../services/assetMedia.service';

export interface FileBrowserThumbProps {
  ctx?: Context;
  bridge?: BridgeService;
  item?: Pick<
    FileBrowserItem,
    | 'isDir'
    | 'name'
    | 'path'
    | 'ext'
    | 'category'
    | 'mtimeMs'
    | 'offline'
    | 'thumbPath'
    | 'cachedThumbUrls'
    | 'blob'
  > & Partial<Pick<FileBrowserItem, 'size'>>;
  className?: string;
  /** Use compact single-image preview for small list/detail rows. */
  compact?: boolean;
}

const noMediaSubscription = () => () => {};
const noMediaVersion = () => 0;

const THUMB_CATEGORIES = new Set(['image', 'video', 'design', 'document']);

export { FolderGlyph } from './FileThumbFallback';

// Keep a bounded set of loaded resources across view unmounts. Never retain
// React-owned DOM nodes or temporary object URLs from the web file picker.
const recentThumbs = new Map<string, HTMLImageElement>();

export function forgetRecentThumbs() {
  recentThumbs.clear();
}

function rememberThumb(key: string, url: string) {
  if (!key || url.startsWith('blob:')) return;
  const image = recentThumbs.get(key) ?? new Image();
  recentThumbs.delete(key);
  if (image.getAttribute('src') !== url) image.src = url;
  recentThumbs.set(key, image);
  if (recentThumbs.size > 256) recentThumbs.delete(recentThumbs.keys().next().value!);
}

export function FileBrowserThumb(props: FileBrowserThumbProps) {
  const { item, ctx } = props;
  const media = ctx?.assetMedia;
  useSyncExternalStore(media?.subscribe ?? noMediaSubscription, media?.getFileMediaVersion ?? noMediaVersion);
  const providerKey = item && !item.isDir && !item.offline && !item.blob && item.path
    ? media?.thumbnailProviderKey(item.ext || fileExtensionOf(item.path)) ?? '' : '';
  const liveRevision = useLiveThumbRevision(props.ctx, item && !item.isDir && !item.offline && !item.blob ? item.path : undefined);
  const identity = JSON.stringify([
    item?.path,
    item?.thumbPath,
    item?.mtimeMs,
    item?.size,
    liveRevision,
    item?.offline,
    item?.cachedThumbUrls,
    providerKey,
  ]);
  const cacheKey = item?.path && !item.blob ? identity : '';
  return <ResolvedThumb key={identity} {...props} cacheKey={cacheKey} liveRevision={liveRevision} providerKey={providerKey} />;
}

type ResolvedProps = FileBrowserThumbProps & { cacheKey: string; liveRevision?: number; providerKey?: string };

function ResolvedThumb({ cacheKey, liveRevision, ctx, bridge, item, className, compact, providerKey }: ResolvedProps) {
  const [warm, setWarm] = useState(() => recentThumbs.get(cacheKey)?.getAttribute('src'));
  const candidates = liveRevision && ctx && !item?.offline ? [] : item?.cachedThumbUrls ?? [];
  const resolvedBridge = bridge ?? ctx?.bridge;
  if (warm) {
    return (
      <div className={className ? `fl-fb-thumb ${className}` : 'fl-fb-thumb'}>
        <img draggable={false}
          alt=""
          src={warm}
          onLoad={() => rememberThumb(cacheKey, warm)}
          onError={() => {
            recentThumbs.delete(cacheKey);
            setWarm(null);
          }}
        />
      </div>
    );
  }
  const props = { cacheKey, ctx, item, className, compact, providerKey };
  if (candidates.length && resolvedBridge) {
    return <CachedThumb {...props} candidates={candidates} bridge={resolvedBridge} />;
  }
  if (item?.isDir && !item.offline && item.path && resolvedBridge) {
    return (
      <div className={className ? `fl-fb-thumb ${className}` : 'fl-fb-thumb'}>
        <FolderThumb
          folderPath={item.path}
          ctx={ctx}
          bridge={resolvedBridge}
          compact={compact}
          size={compact ? 20 : undefined}
        />
      </div>
    );
  }
  return <LazyThumb {...props} bridge={resolvedBridge} />;
}
function CachedThumb({
  cacheKey,
  candidates,
  bridge,
  ctx,
  item,
  className,
  providerKey,
}: {
  cacheKey: string;
  candidates: readonly string[];
  providerKey?: string;
  bridge: BridgeService;
  ctx?: Context;
  item?: FileBrowserThumbProps['item'];
  className?: string;
  /** Use compact single-image preview for small list/detail rows. */
  compact?: boolean;
}) {
  const [idx, setIdx] = useState(0);
  if (idx >= candidates.length) {
    return (
      <LazyThumb cacheKey={cacheKey} ctx={ctx} bridge={bridge} item={item} className={className} providerKey={providerKey} />
    );
  }
  const url = candidates[idx]!;
  return (
    <div className={className ? `fl-fb-thumb ${className}` : 'fl-fb-thumb'}>
      <img draggable={false}
        loading="lazy"
        alt=""
        src={url}
        onLoad={() => rememberThumb(cacheKey, url)}
        onError={() => setIdx((n) => n + 1)}
      />
    </div>
  );
}

function LazyThumb({ cacheKey, ctx, bridge, item, className, providerKey }: ResolvedProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState('');
  const path = item?.thumbPath || item?.path;
  const category = item?.category && item.category !== 'folder'
    ? item.category : mediaCategoryOf(path || item?.name || '');
  const unavailable = !item || item.isDir || item.offline;
  const blob = item?.blob;
  const mtimeMs = item?.mtimeMs ?? 0;

  // Cordis exposes a fresh proxy per getter; key the effect by its stable transport instead.
  const transport = bridge?.directoryWatchSession ?? bridge;
  const currentBridge = useRef(bridge);
  currentBridge.current = bridge;

  useEffect(() => {
    const bridge = currentBridge.current;
    if (unavailable) return;
    if (!THUMB_CATEGORIES.has(category) && !providerKey) {
      return;
    }

    let cleanup = () => {};
    const load = () => {
      if (blob) {
        if (category !== 'image') {
          return;
        }
        const url = URL.createObjectURL(blob);
        setSrc(url);
        cleanup = () => URL.revokeObjectURL(url);
        return;
      }
      if (!ctx || !bridge) {
        return;
      }
      const sourcePath = path;
      if (!sourcePath) {
        return;
      }
      cleanup = requestVisibleThumb(ctx, bridge, cacheKey, sourcePath, mtimeMs, ready => {
        const version = ready.cacheVersion ?? ready.mtimeMs ?? mtimeMs;
        setSrc(ready.cachePath ? bridge.toAssetUrl(ready.cachePath, version || undefined) : ready.assetUrl ?? '');
      });
    };

    if (!ref.current) return;
    const unobserve = observeVisibleThumb(ref.current, load);
    return () => { unobserve(); cleanup(); };
  }, [ctx, transport, unavailable, category, blob, path, mtimeMs, cacheKey, providerKey]);

  return (
    <div className={className ? `fl-fb-thumb ${className}` : 'fl-fb-thumb'} ref={ref}>
      {src ? (
        <img draggable={false}
          src={src}
          onLoad={() => rememberThumb(cacheKey, src)}
          alt=""
          onError={() => setSrc('')}
        />
      ) : (
        <FileThumbFallback isDir={!item || item.isDir} name={item?.name || item?.path}
          ext={item?.ext} offline={item?.offline} />
      )}
    </div>
  );
}
