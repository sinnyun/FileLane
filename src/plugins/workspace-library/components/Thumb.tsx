import { thumbnailPaths } from '../logic/archive';
import { useState, useRef, useEffect, useContext } from 'react';
import { Host } from './host';
import { IPC_COMMANDS } from '@shared/protocol';
import { mediaCategoryOf, normalizeMediaExtension } from '../logic/media-formats';
import { join, type Entry } from '../logic/model';

export function Thumb({ path, file, cover }: { path: string; file?: Entry; cover?: string }) {
  const candidates = thumbnailPaths(path, file, cover);
  if (candidates.length)
    return (
      <Cached
        key={path + candidates[0] + file?.relPath}
        path={path}
        candidates={candidates}
        file={file}
      />
    );
  return <Thumbnail key={path + file?.relPath + file?.mtimeMs} path={path} file={file} />;
}
function Thumbnail({ path, file }: { path: string; file?: Entry }) {
  const kernel = useContext(Host)!;
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (
      !file ||
      file.offline ||
      !['image', 'video', 'design', 'document'].includes(mediaCategoryOf(file.relPath))
    )
      return;
    let cleanup = () => {};
    const load = () => {
      if (file.blob) {
        if (mediaCategoryOf(file.relPath) !== 'image') return;
        const url = URL.createObjectURL(file.blob);
        setSrc(url);
        cleanup = () => URL.revokeObjectURL(url);
        return;
      }
      const sourcePath = join(path, file.relPath),
        id = 'library-' + crypto.randomUUID();
      const dispose = kernel.on('thumb:batch-ready', ({ items }) => {
        const ready = items.find((i) => i.id === id);
        if (ready) {
          setSrc(
            ready.cachePath ? kernel.bridge.toAssetUrl(ready.cachePath) : (ready.assetUrl ?? ''),
          );
          dispose();
        }
      });
      cleanup = () => {
        dispose();
      };
      void kernel.bridge
        .invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
          items: [
            { id, sourcePath, archiveSource: null, mtimeMs: file.mtimeMs, targetLod: 'lod1' },
          ],
        })
        .catch(() => dispose());
    };
    if (typeof IntersectionObserver === 'undefined') {
      load();
      return () => cleanup();
    }
    const observer = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      cleanup();
    };
  }, [kernel, file, path]);
  return (
    <div className="lib-thumb" ref={ref}>
      {src ? (
        <img src={src} alt="" onError={() => setSrc('')} />
      ) : (
        <span>
          {file ? (
            file.offline ? (
              '已归档'
            ) : (
              normalizeMediaExtension(file.relPath).slice(1).toUpperCase() || 'FILE'
            )
          ) : (
            <svg width="66" height="52" viewBox="0 0 66 52" fill="none" aria-hidden="true">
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
          )}
        </span>
      )}
    </div>
  );
}

function Cached({ path, candidates, file }: { path: string; candidates: string[]; file?: Entry }) {
  const kernel = useContext(Host)!;
  const [i, next] = useState(0);
  if (i >= candidates.length) return <Thumbnail path={path} file={file} />;
  return (
    <div className="lib-thumb">
      <img
        loading="lazy"
        alt=""
        src={kernel.bridge.toAssetUrl(join(path, candidates[i]))}
        onError={() => next(i + 1)}
      />
    </div>
  );
}
