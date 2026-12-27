import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../../services/bridge.service';
import { mediaCategoryOf, normalizeMediaExtension } from '../logic/media-formats';
import type { FileBrowserItem } from '../types';

export interface FileBrowserThumbProps {
  ctx?: Context;
  bridge?: BridgeService;
  item?: Pick<
    FileBrowserItem,
    'isDir' | 'name' | 'path' | 'ext' | 'category' | 'mtimeMs' | 'offline' | 'thumbPath' | 'cachedThumbUrls' | 'blob'
  >;
  className?: string;
}

const THUMB_CATEGORIES = new Set(['image', 'video', 'design', 'document']);

export function FolderGlyph({ size = 44 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={Math.round(size * 0.78)}
      viewBox="0 0 66 52"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 10Q3 4 9 4H25L32 11H56Q62 11 62 17V42Q62 48 56 48H9Q3 48 3 42Z"
        fill="var(--fl-accent)"
        opacity=".4"
      />
      <rect x="8" y="15" width="48" height="22" rx="3" fill="var(--fl-text)" opacity=".6" />
      <path
        d="M3 21Q3 18 7 18H60Q64 18 63 23L60 43Q59 48 54 48H9Q4 48 4 43Z"
        fill="var(--fl-accent)"
      />
    </svg>
  );
}

export function FileBrowserThumb({ ctx, bridge, item, className }: FileBrowserThumbProps) {
  const candidates = item?.cachedThumbUrls ?? [];
  const resolvedBridge = bridge ?? ctx?.bridge;

  if (candidates.length > 0 && resolvedBridge) {
    return (
      <CachedThumb
        key={`${item?.path ?? ''}:${candidates[0]}`}
        candidates={candidates}
        bridge={resolvedBridge}
        ctx={ctx}
        item={item}
        className={className}
      />
    );
  }

  return (
    <LazyThumb
      key={`${item?.path ?? ''}:${item?.mtimeMs ?? 0}`}
      ctx={ctx}
      bridge={resolvedBridge}
      item={item}
      className={className}
    />
  );
}

function CachedThumb({
  candidates,
  bridge,
  ctx,
  item,
  className,
}: {
  candidates: readonly string[];
  bridge: BridgeService;
  ctx?: Context;
  item?: FileBrowserThumbProps['item'];
  className?: string;
}) {
  const [idx, setIdx] = useState(0);
  if (idx >= candidates.length) {
    return <LazyThumb ctx={ctx} bridge={bridge} item={item} className={className} />;
  }
  const url = candidates[idx]!;
  return (
    <div className={className ? `fl-fb-thumb ${className}` : 'fl-fb-thumb'}>
      <img loading="lazy" alt="" src={url} onError={() => setIdx((n) => n + 1)} />
    </div>
  );
}

function LazyThumb({ ctx, bridge, item, className }: FileBrowserThumbProps) {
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
        const ready = items.find((entry) => entry.id === id);
        if (ready) {
          setSrc(ready.cachePath ? bridge.toAssetUrl(ready.cachePath) : (ready.assetUrl ?? ''));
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

  const extLabel =
    item?.ext?.toUpperCase() ||
    normalizeMediaExtension(item?.name || item?.path).slice(1).toUpperCase() ||
    'FILE';

  return (
    <div className={className ? `fl-fb-thumb ${className}` : 'fl-fb-thumb'} ref={ref}>
      {src ? (
        <img src={src} alt="" onError={() => setSrc('')} />
      ) : !item || item.isDir ? (
        <FolderGlyph />
      ) : item.offline ? (
        <span>已归档</span>
      ) : (
        <span>{extLabel}</span>
      )}
    </div>
  );
}
