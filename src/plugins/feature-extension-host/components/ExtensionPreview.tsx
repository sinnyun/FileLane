import { useEffect, useState } from 'react';
import type { FileMediaPreviewProps } from '@core/services/assetMedia.service';
import type { BridgeService } from '@core/services/bridge.service';
import { IPC_COMMANDS } from '@shared/protocol';

type Props = FileMediaPreviewProps & { providerKey: string; bridge: BridgeService; onStatus?: (status: 'loading' | 'ready' | 'error') => void };

// The backend has already validated and converted its worker output to a local PNG.
// Refuse arbitrary URI/scheme/markup here as defense in depth.
export function isLocalPreviewPng(path: string) {
  return /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) && !path.startsWith('//') &&
    path.toLowerCase().endsWith('.png');
}

export function ExtensionPreview({ path, title, revision, maxSize, providerKey, bridge, fallback, className, onStatus, presentation }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    onStatus?.('loading');
    void bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_RENDER_PREVIEW, { path, maxSize })
      .then(result => {
        if (live && result.path && isLocalPreviewPng(result.path)) {
          setUrl(bridge.toAssetUrl(result.path, providerKey + ':' + revision));
        } else if (live) { setFailed(true); onStatus?.('error'); }
      }).catch(() => { if (live) { setFailed(true); onStatus?.('error'); } });
    return () => { live = false; };
  }, [path, revision, maxSize, providerKey, bridge.directoryWatchSession]);
  if (!url || failed) return presentation==='dialog' ? <div className="fl-extension-static-preview">
    {fallback}
    {failed ? <span role="alert">该扩展无法生成此文件的预览。原文件未改变，可使用原有打开或预览方式。</span>
      : <span role="status">正在生成预览…</span>}
  </div> : fallback;
  const img=<img src={url} alt={title} className={className} data-extension-preview={providerKey}
    draggable={false} onLoad={() => onStatus?.('ready')} onError={() => { setFailed(true); onStatus?.('error'); }} />;
  return presentation==='dialog' ? <div className="fl-extension-static-preview">{img}</div> : img;
}
