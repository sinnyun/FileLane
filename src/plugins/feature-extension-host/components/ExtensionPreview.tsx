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

export function ExtensionPreview({ path, title, revision, maxSize, providerKey, bridge, fallback, className, onStatus }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    onStatus?.('loading');
    void bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_RENDER_PREVIEW, { path, maxSize })
      .then(result => {
        if (live && result.path && isLocalPreviewPng(result.path)) {
          setUrl(bridge.toAssetUrl(result.path, providerKey + ':' + revision));
        } else if (live) onStatus?.('error');
      }).catch(() => { if (live) onStatus?.('error'); });
    return () => { live = false; };
  }, [path, revision, maxSize, providerKey, bridge.directoryWatchSession]);
  if (!url || failed) return fallback;
  return <img src={url} alt={title} className={className} data-extension-preview={providerKey}
    draggable={false} onLoad={() => onStatus?.('ready')} onError={() => { setFailed(true); onStatus?.('error'); }} />;
}
