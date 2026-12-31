import { useSyncExternalStore } from 'react';
import { CubeIcon } from '@shared/icons';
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
  const provider=media.resolveInteractiveFilePreview(ext);
  if(!provider)return null;
  return <button type="button" role="menuitem" className="fl-cm-item" data-file-action="interactive-preview"
    onClick={()=>{
      const latest=media.resolveInteractiveFilePreview(ext);
      if(!latest?.openInteractivePreview)return;
      onClose();
      latest.openInteractivePreview({path:item.path,title:item.name,revision:item.previewRevision??item.mtimeMs});
    }}>
    <span className="fl-cm-item-main"><span className="fl-cm-icon-slot"><CubeIcon size={14}/></span>
      <span className="fl-cm-label">查看 3D 模型</span></span>
  </button>;
}
