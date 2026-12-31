import type { Context } from 'cordis';
import { createElement } from 'react';
import type { ExtensionRecord } from '@shared/extensionHost';
import { fileExtensionOf, normalizedFileExtension, type FileMediaPreviewProps } from '@core/services/assetMedia.service';
import { FileIcon } from '@shared/icons';
import { capabilityExtensions } from './capabilities';
import { ExtensionPreview } from '../components/ExtensionPreview';

export function mediaChild(record: ExtensionRecord) {
  const id = record.manifest.id;
  const version = record.manifest.version;
  const thumbnailExtensions = capabilityExtensions(record, 'thumbnail');
  const previewExtensions = capabilityExtensions(record, 'preview');
  return {
    name: 'extension-host:' + id,
    inject: ['assetMedia', 'bridge'],
    apply(ctx: Context) {
      const preview = (props: FileMediaPreviewProps) => createElement(ExtensionPreview, {
        ...props,
        key: JSON.stringify([id, version, props.path, props.revision, props.maxSize]),
        providerKey: id + '@' + version,
        bridge: ctx.bridge,
      });
      ctx.effect(() => ctx.assetMedia.registerFileMedia({
        id, version, thumbnailExtensions, previewExtensions, preview,
      }));

      if (!previewExtensions.length) return;
      ctx.effect(() => ctx.assetMedia.registerAssetViewer({
        id: 'extension-host:' + id,
        priority: 100,
        slots: ['lightbox', 'inspector'],
        match: entry => Boolean(entry.sourcePath) && !entry.paletteColors?.length &&
          (!entry.diskIdentity?.status || entry.diskIdentity.status === 'online') &&
          ctx.assetMedia.resolveFilePreview(normalizedFileExtension(entry.fileMeta?.ext || fileExtensionOf(entry.sourcePath!)))?.id === id,
        component: ({ entry, slot, fallback }) => preview({
          path: entry.sourcePath!,
          revision: entry.updatedAt,
          title: entry.title,
          maxSize: slot === 'lightbox' ? 1024 : 512,
          className: slot === 'inspector' ? 'fl-bw-preview-thumb' : undefined,
          fallback: fallback ?? createElement(FileIcon, { size: 48 }),
        }),
      }));
    },
  };
}
