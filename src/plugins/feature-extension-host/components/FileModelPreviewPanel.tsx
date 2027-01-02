import { useEffect,useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { CubeIcon, EyeIcon, FileIcon } from '@shared/icons';
import { FloatingPanel } from '@core/floating-panel';
import { fileExtensionOf } from '@core/services/assetMedia.service';
const noSubscribe=()=>()=>{};
const none=()=>null;

/** One global floating viewer, opened from any shared file action or inline preview. */
export function FileModelPreviewPanel({ctx}:{ctx:Context}) {
  const runner=ctx.extensionHost?.previewRunner;
  const request=useSyncExternalStore(runner?.subscribe??noSubscribe,runner?.getSnapshot??none);
  useSyncExternalStore(ctx.assetMedia.subscribe,ctx.assetMedia.getFileMediaVersion);
  const ext=request ? fileExtensionOf(request.target.path) : '';
  const provider=request&&ctx.assetMedia.resolveFilePreview(ext);
  const interactive=!!provider && ctx.assetMedia.resolveInteractiveFilePreview(ext)===provider;
  const valid=request && provider?.id===request.owner && provider.version===request.version;
  useEffect(()=>{if(request&&!valid)runner?.closeIf(request.key);},[request,valid,runner]);
  if(!runner||!request||!provider||!valid)return null;
  return <FloatingPanel ctx={ctx} panelId={interactive ? "extension-model-preview" : "extension-file-preview"}
    ariaLabel={interactive ? "3D 模型预览" : "扩展文件预览"} mode="native-modal"
    header={<span className="fl-extension-model-title">{interactive ? <CubeIcon size={17}/> : <EyeIcon size={17}/>}<MiddleEllipsis text={request.target.title}/></span>}
    onClose={runner.close} initialSize={{width:850,height:640}}
    className="fl-extension-model-panel">
    {provider.preview({...request.target, maxSize:1024, presentation:'dialog',fallback:<FileIcon size={56}/>})}
  </FloatingPanel>;
}
