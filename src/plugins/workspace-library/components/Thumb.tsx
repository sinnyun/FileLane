import { useContext } from 'react';
import { FileBrowserThumb } from '@core/file-browser';
import { thumbnailPaths } from '../logic/archive';
import { mediaCategoryOf, normalizeMediaExtension } from '../logic/media-formats';
import { join, type Entry } from '../logic/model';
import { Host } from './host';

export function Thumb({ path, file, cover }: { path: string; file?: Entry; cover?: string }) {
  const kernel = useContext(Host)!;
  const candidates = thumbnailPaths(path, file, cover);
  const cachedThumbUrls = candidates.map((rel) => kernel.bridge.toAssetUrl(join(path, rel)));

  if (!file) {
    return (
      <FileBrowserThumb
        ctx={kernel}
        bridge={kernel.bridge}
        className="lib-thumb"
        item={
          cachedThumbUrls.length > 0
            ? {
                isDir: false,
                name: 'cover',
                path,
                ext: '',
                category: 'image',
                mtimeMs: 0,
                cachedThumbUrls,
              }
            : undefined
        }
      />
    );
  }

  return (
    <FileBrowserThumb
      ctx={kernel}
      bridge={kernel.bridge}
      className="lib-thumb"
      item={{
        isDir: false,
        name: file.relPath,
        path: join(path, file.relPath),
        ext: normalizeMediaExtension(file.relPath).slice(1),
        category: mediaCategoryOf(file.relPath),
        mtimeMs: file.mtimeMs,
        offline: file.offline,
        cachedThumbUrls,
        blob: file.blob,
      }}
    />
  );
}
