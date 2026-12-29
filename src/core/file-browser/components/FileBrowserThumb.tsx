import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../../services/bridge.service';
import { FileThumbFallback } from './FileThumbFallback';
import { FolderThumb } from './FolderThumb';
import { mediaCategoryOf } from '../logic/media-formats';
import type { FileBrowserItem } from '../types';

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
  >;
  className?: string;
  /** Use compact single-image preview for small list/detail rows. */
  compact?: boolean;
}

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
  const { item } = props;
  const identity = JSON.stringify([
    item?.path,
    item?.thumbPath,
    item?.mtimeMs,
    item?.offline,
    item?.cachedThumbUrls,
  ]);
  const cacheKey = item?.path && !item.blob ? identity : '';
  return <ResolvedThumb key={identity} {...props} cacheKey={cacheKey} />;
}

type ResolvedProps = FileBrowserThumbProps & { cacheKey: string };

function ResolvedThumb({ cacheKey, ctx, bridge, item, className, compact }: ResolvedProps) {
  const [warm, setWarm] = useState(() => recentThumbs.get(cacheKey)?.getAttribute('src'));
  const candidates = item?.cachedThumbUrls ?? [];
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
  const props = { cacheKey, ctx, item, className, compact };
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
}: {
  cacheKey: string;
  candidates: readonly string[];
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
      <LazyThumb cacheKey={cacheKey} ctx={ctx} bridge={bridge} item={item} className={className} />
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

function LazyThumb({ cacheKey, ctx, bridge, item, className }: ResolvedProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState('');

  useEffect(() => {
    if (!item || item.isDir || item.offline) {
      return;
    }
    const category =
      item.category && item.category !== 'folder'
        ? item.category
        : mediaCategoryOf(item.path || item.name);
    if (!THUMB_CATEGORIES.has(category)) {
      return;
    }

    let cleanup = () => {};
    const load = () => {
      if (item.blob) {
        if (category !== 'image') {
          return;
        }
        const url = URL.createObjectURL(item.blob);
        setSrc(url);
        cleanup = () => URL.revokeObjectURL(url);
        return;
      }
      if (!ctx || !bridge) {
        return;
      }
      const sourcePath = item.thumbPath || item.path;
      if (!sourcePath) {
        return;
      }
      const id = `fb-${crypto.randomUUID()}`;
      const dispose = ctx.on('thumb:batch-ready', ({ items }) => {
        const ready = items.find((entry) => entry.id === id && entry.lodLevel === 'lod1');
        if (ready) {
          const version = ready.mtimeMs ?? item.mtimeMs;
          setSrc(
            ready.cachePath
              ? bridge.toAssetUrl(ready.cachePath, version && version > 0 ? version : undefined)
              : (ready.assetUrl ?? ''),
          );
          dispose();
        }
      });
      cleanup = () => {
        dispose();
      };
      void bridge
        .invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
          items: [
            {
              id,
              sourcePath,
              archiveSource: null,
              mtimeMs: item.mtimeMs,
              targetLod: 'lod1',
            },
          ],
        })
        .catch(() => dispose());
    };

    if (typeof IntersectionObserver === 'undefined') {
      load();
      return () => cleanup();
    }

    const node = ref.current;
    if (!node) {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cleanup();
    };
  }, [ctx, bridge, item]);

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
