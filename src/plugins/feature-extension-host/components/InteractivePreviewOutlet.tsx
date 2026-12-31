import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { FileIcon } from '@shared/icons';
import { fileExtensionOf } from '@core/services/assetMedia.service';

/** Only opted-in interactive providers attach a preview to canvas file inspectors.
 * Existing media, source-file drag and QuickLook remain owned by their original components. */
export function InteractivePreviewOutlet({ ctx, path, title, revision }: {
  ctx: Context; path: string; title: string; revision: string | number;
}) {
  useSyncExternalStore(ctx.assetMedia.subscribe, ctx.assetMedia.getFileMediaVersion);
  const ext = fileExtensionOf(path);
  const provider = ctx.assetMedia.resolveFilePreview(ext);
  if (!provider?.interactivePreviewExtensions?.includes(ext)) return null;
  return <div aria-label="交互模型预览" className="fl-extension-interactive-inspector">
    {provider.preview({ path, title, revision, maxSize: 512, className: 'fl-bw-preview-thumb', fallback: <FileIcon size={48} /> })}
  </div>;
}
