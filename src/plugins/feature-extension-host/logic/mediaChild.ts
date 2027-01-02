import type { Context } from 'cordis';
import { createElement } from 'react';
import type { ExtensionRecord } from '@shared/extensionHost';
import { fileExtensionOf, normalizedFileExtension, type FileMediaPreviewProps } from '@core/services/assetMedia.service';
import { FileIcon } from '@shared/icons';
import type { InteractivePreviewRunner } from './interactivePreview';
import type { ExtensionToolRunner } from './toolRunner';
import { capabilityDescriptors, capabilityExtensions } from './capabilities';
import { ExtensionPreview } from '../components/ExtensionPreview';
import { MeshExtensionPreview } from '../components/MeshExtensionPreview';

export function mediaChild(record: ExtensionRecord, runner: ExtensionToolRunner, previewRunner: InteractivePreviewRunner) {
  const id = record.manifest.id;
  const version = record.manifest.version;
  const thumbnailExtensions = capabilityExtensions(record, 'thumbnail');
  const previewExtensions = capabilityExtensions(record, 'preview');
  const protocol = record.manifest.worker.protocolVersion ?? 1;
  const interactivePreviewExtensions = (protocol === 3 || protocol === 4)
    ? record.manifest.capabilities.filter(c => c.kind === 'preview' && c.previewMode === 'mesh')
      .flatMap(c => c.extensions ?? []).map(normalizedFileExtension).filter(Boolean) : [];
  return {
    name: 'extension-host:' + id,
    inject: ['assetMedia', 'bridge', 'ui', 'floatingPanels'],
    apply(ctx: Context) {
      let active = true;
      ctx.effect(() => () => { active = false; runner.cancelOwner(id); previewRunner.cancelOwner(id); });
      for (const capability of capabilityDescriptors(record, 'tool')) {
        ctx.effect(() => ctx.ui.registerFileTool({
          id: id + ':' + capability.capabilityId, label: capability.label, extensionName: record.manifest.name,
          extensions: capability.extensions,
          run: targets => { if (active) runner.run(id, capability.capabilityId, capability.label, record.manifest.name, targets); },
        }));
      }
      for (const capability of capabilityDescriptors(record, 'inspector')) {
        ctx.effect(() => ctx.assetMedia.registerFileInspector({
          id: id + ':' + capability.capabilityId, extensionId: id, capabilityId: capability.capabilityId,
          version, label: capability.label, extensions: capability.extensions,
        }));
      }

      const preview = (props: FileMediaPreviewProps) => {
        const sharedProps = {
          ...props,
          key: JSON.stringify([id, version, props.path, props.revision, props.maxSize]),
          providerKey: id + '@' + version,
        };
        return interactivePreviewExtensions.includes(fileExtensionOf(props.path))
          ? createElement(MeshExtensionPreview, { ...sharedProps, ctx, owner:id, version, runner:previewRunner })
          : createElement(ExtensionPreview, { ...sharedProps, bridge: ctx.bridge });
      };
      if (thumbnailExtensions.length || previewExtensions.length) ctx.effect(() => ctx.assetMedia.registerFileMedia({
        id, version, thumbnailExtensions, previewExtensions, interactivePreviewExtensions, preview,
        openInteractivePreview: interactivePreviewExtensions.length ? target => { if(active)previewRunner.open(id,version,target); }:undefined,
        openFilePreview: previewExtensions.length ? target => { if (active) previewRunner.open(id,version,target); } : undefined,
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
