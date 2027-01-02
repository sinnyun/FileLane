import { useSyncExternalStore } from 'react';
import { CubeIcon, EyeIcon } from '@shared/icons';
import type { FileBrowserItem } from '../file-browser';
import { fileExtensionOf, type AssetMediaService } from '../services/assetMedia.service';
import { isLocalExtensionPath } from './fileExtensionActions';

/** Shared file-menu entry; no plugin/package or format-specific checks here. */
export function InteractiveFilePreviewAction({ media,item,onClose }: {
  media:AssetMediaService;
  item:FileBrowserItem;
  onClose:()=>void;
}) {
  useSyncExternalStore(media.subscribe,media.getFileMediaVersion);
  if(item.isDir||item.offline||item.blob||!isLocalExtensionPath(item.path))return null;
  const ext=fileExtensionOf(item.path);
  const provider=media.resolveFilePreview(ext);
  const interactive=media.resolveInteractiveFilePreview(ext) === provider && !!provider;
  const open = interactive ? provider?.openInteractivePreview : provider?.openFilePreview;
  if(!provider || !open)return null;
  return <button type="button" role="menuitem" className="fl-cm-item"
    data-file-action={interactive ? "interactive-preview" : "extension-preview"}
    title={provider.id + '@' + provider.version}
    onClick={()=>{
      // Never silently switch to another provider or version after the menu opened.
      if(media.resolveFilePreview(ext) !== provider)return;
      onClose();
      open({path:item.path,title:item.name,revision:item.previewRevision??item.mtimeMs});
    }}>
    <span className="fl-cm-item-main"><span className="fl-cm-icon-slot">{interactive ? <CubeIcon size={14}/> : <EyeIcon size={14}/>}</span>
      <span className="fl-cm-label">{interactive ? '查看 3D 模型' : '扩展预览'}</span></span>
  </button>;
}
