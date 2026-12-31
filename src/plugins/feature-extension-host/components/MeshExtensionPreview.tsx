import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import type { FileMediaPreviewProps } from '@core/services/assetMedia.service';
import { FloatingPanel } from '@core/floating-panel';
import { IPC_COMMANDS } from '@shared/protocol';
import { EyeIcon, TriangleAlertIcon } from '@shared/icons';
import { ExtensionPreview } from './ExtensionPreview';
import { MaterialViewport } from './MaterialViewport';
import { ModelViewport } from './ModelViewport';
import { defaultModelCamera, modelAssetUrl, readModelMesh, type ModelMesh } from '../logic/modelMesh';
import './modelPreview.css';

type Props = FileMediaPreviewProps & { providerKey: string; ctx: Context };
type LoadState = { kind: 'loading' } | { kind: 'ready'; mesh: ModelMesh } | { kind: 'error' };

/** Host-owned interactive mesh viewer; renderer never loads the original untrusted model or scripts. */
export function MeshExtensionPreview({ ctx, ...props }: Props) {
  const bridge = ctx.bridge;
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [expanded, setExpanded] = useState(false);
  const [material,setMaterial] = useState(false);
  const camera = useRef(defaultModelCamera());
  const compact = !!props.className;
  useEffect(() => {
    const requestId = crypto.randomUUID();
    const abort = new AbortController();
    let pending = false;
    // StrictMode intentionally mounts/unmounts effects once in dev; defer until the
    // preview survives that cycle so selection opens at most one live request.
    const start = window.setTimeout(() => {
      pending = true;
      void bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_LOAD_MODEL, { path: props.path, requestId })
        .then(async result => {
          pending = false;
          if (abort.signal.aborted) return;
          const url = result.path && modelAssetUrl(result.path);
          if (!url) throw Error('模型缓存不可用');
          const mesh = await readModelMesh(url, abort.signal);
          if (!abort.signal.aborted) setState({ kind: 'ready', mesh });
        }).catch(() => {
          pending = false;
          if (!abort.signal.aborted) setState({ kind: 'error' });
        });
    }, 0);
    return () => {
      window.clearTimeout(start);
      abort.abort();
      if (pending) void bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, { requestId }).catch(() => {});
    };
  }, [props.path, props.revision, props.providerKey, bridge.directoryWatchSession]);
  const failed = () => { setExpanded(false); setState({ kind: 'error' }); };

  if (state.kind !== 'ready') return <div className={'fl-model-placeholder' + (compact ? ' is-compact' : '')}>
    {state.kind === 'loading' ? props.fallback : <ExtensionPreview {...props} bridge={bridge} />}
    <span role="status" className="fl-model-placeholder-label">{state.kind === 'loading' ? <EyeIcon size={13} /> : <TriangleAlertIcon size={13} />}
      {state.kind === 'loading' ? '正在读取 3D 模型…' : '交互模型不可用，显示静态预览'}
    </span>
  </div>;
  const show = (small: boolean) => material ? <MaterialViewport {...props} bridge={bridge} compact={small}
    onInteractive={()=>setMaterial(false)} onExpand={small?()=>setExpanded(true):undefined} /> :
    <ModelViewport mesh={state.mesh} title={props.title} compact={small} camera={camera}
      onMaterial={()=>setMaterial(true)} onExpand={small?()=>setExpanded(true):undefined} onError={failed} />;
  if (expanded) return <>
    <div className="fl-model-placeholder is-compact">{props.fallback}</div>
    <FloatingPanel ctx={ctx} panelId="extension-model-preview" ariaLabel="3D 模型预览" mode="native-modal"
      header={props.title} onClose={() => setExpanded(false)} initialSize={{ width: 850, height: 640 }}
      className="fl-extension-model-panel">
      {show(false)}
    </FloatingPanel>
  </>;
  return show(compact);
}
