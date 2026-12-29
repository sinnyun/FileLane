import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { autoplay } from '../services/filePreferences';
import { useEffect, useState } from 'react';
import { convertFileSrc, invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS, IPC_EVENTS, type IpcEventMap, type IpcPushEnvelope } from '@shared/protocol';
import './AppShell.css';
import './AppShellPanels.css';

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function needsNativePreview(item: CanvasItem): boolean {
  return (
    item.metadata.nativePreview === true ||
    item.mimeType === 'application/x-filelane-design' ||
    item.mimeType === 'image/vnd.adobe.photoshop'
  );
}

function resolvePreviewUrl(item: CanvasItem): string | null {
  const candidate = item.displayUrl ?? (needsNativePreview(item) ? null : item.sourcePath);
  if (!candidate) {
    return null;
  }
  if (
    candidate.startsWith('http://') ||
    candidate.startsWith('https://') ||
    candidate.startsWith('data:') ||
    candidate.startsWith('blob:') ||
    candidate.startsWith('asset://')
  ) {
    return candidate;
  }
  if (isTauriRuntime()) {
    return convertFileSrc(candidate);
  }
  return candidate;
}

export function QuickLookWindow() {
  const [waiting, setWaiting] = useState(false);
  const [target, setTarget] = useState<CanvasItem | null>(null);

  useEffect(() => {
    const closeQuickLook = () => {
      if (isTauriRuntime()) {
        void tauriInvoke('ipc_invoke', {
          command: IPC_COMMANDS.HOST_CLOSE_QUICKLOOK,
          payload: {},
        });
      } else if (typeof window !== 'undefined') {
        window.close();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeQuickLook();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    let disposed = false;
    let receivedTarget = false;
    let requestId: string | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    const show = (item: CanvasItem | null) => {
      clearTimeout(timeout);
      autoplay.refresh();
      setTarget(item);
      setWaiting(false);
      requestId = null;
      if (
        !item?.sourcePath ||
        !needsNativePreview(item) ||
        (item.displayUrl && item.loadedLod === 'original')
      )
        return;
      const id = `quicklook-${crypto.randomUUID()}`;
      requestId = id;
      setWaiting(true);
      const stopWaiting = () => {
        if (!disposed && requestId === id) setWaiting(false);
      };
      timeout = setTimeout(stopWaiting, 8000);
      void tauriInvoke('ipc_invoke', {
        command: IPC_COMMANDS.THUMB_REQUEST_BATCH,
        payload: {
          items: [
            {
              id,
              sourcePath: item.sourcePath,
              archiveSource: null,
              mtimeMs: item.metadata.mtimeMs ?? 0,
              targetLod: 'original',
            },
          ],
        },
      }).catch(stopWaiting);
    };
    if (isTauriRuntime()) {
      void listen<IpcPushEnvelope>('ipc:push', ({ payload: envelope }) => {
        if (disposed) return;
        if (envelope.event === IPC_EVENTS.QUICKLOOK_TARGET_CHANGED) {
          receivedTarget = true;
          show((envelope.payload as IpcEventMap['quicklook:target-changed']).item);
        } else if (requestId && envelope.event === IPC_EVENTS.THUMB_BATCH_READY) {
          const batch = envelope.payload as IpcEventMap['thumb:batch-ready'];
          const ready = batch.items.find((entry) => entry.id === requestId);
          if (!ready?.cachePath) return;
          requestId = null;
          clearTimeout(timeout);
          setWaiting(false);
          setTarget(
            (prev) =>
              prev && {
                ...prev,
                displayUrl: convertFileSrc(ready.cachePath),
                loadedLod: ready.lodLevel,
              },
          );
        }
      })
        .then(async (fn) => {
          if (disposed) return fn();
          unlisten = fn;
          if (receivedTarget) return;
          const snapshot = await tauriInvoke<IpcEventMap['quicklook:target-changed']>(
            'ipc_invoke',
            {
              command: IPC_COMMANDS.HOST_GET_QUICKLOOK,
              payload: {},
            },
          );
          if (!disposed && !receivedTarget) show(snapshot.item);
        })
        .catch((error: unknown) => console.warn('QuickLook initialization failed', error));
    }

    return () => {
      disposed = true;
      clearTimeout(timeout);
      window.removeEventListener('keydown', onKeyDown);
      unlisten?.();
    };
  }, []);

  const previewUrl = target ? resolvePreviewUrl(target) : null;
  const isImage =
    target &&
    (needsNativePreview(target) ||
      target.kind === 'image' ||
      target.mimeType?.startsWith('image/'));

  return (
    <div className="fl-quicklook" data-testid="quicklook-window">
      <header className="fl-quicklook-header">
        {target && (target.sourcePath || target.archiveSource) ?
          <MiddleEllipsis className="fl-quicklook-title" text={target.title} style={{flex:"1 1 0"}}/> :
          <span className="fl-quicklook-title">{target ? target.title : '快速预览'}</span>}
        <span className="fl-fallback-meta">按 Esc 关闭</span>
      </header>

      <main className="fl-quicklook-stage">
        {!target ? (
          <div className="fl-plugin-desc">请在画布上选择一个项目以预览。</div>
        ) : typeof target.metadata.textPreview === 'string' ? (
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              overflow: 'auto',
              width: '100%',
              height: '100%',
              padding: 16,
              userSelect: 'text',
            }}
          >
            {target.metadata.textPreview}
          </pre>
        ) : target.mimeType?.startsWith('video/') && previewUrl ? (
          <video autoPlay={autoplay.value} controls src={previewUrl} style={{ maxWidth: '100%', maxHeight: '100%' }} />
        ) : target.mimeType?.startsWith('audio/') && previewUrl ? (
          <audio autoPlay={autoplay.value} controls src={previewUrl} />
        ) : isImage && previewUrl ? (
          <img src={previewUrl} alt={target.title} className="fl-quicklook-image" />
        ) : (
          <div className="fl-fallback-empty">
            <strong style={{minWidth:0,maxWidth:"100%"}}>{target.sourcePath||target.archiveSource?<MiddleEllipsis text={target.title}/>:target.title}</strong>
            <span>
              {needsNativePreview(target)
                ? waiting
                  ? '正在读取设计预览…'
                  : '未能读取预览图'
                : (target.mimeType ?? target.kind)}
            </span>
          </div>
        )}
      </main>

      {target && (
        <footer className="fl-quicklook-meta">
          <span className="fl-quicklook-meta-key">类型</span>
          <span>
            {needsNativePreview(target)
              ? target.sourcePath?.split('.').pop()?.toUpperCase()
              : (target.mimeType ?? target.kind)}
          </span>
          <span className="fl-quicklook-meta-key">路径</span>
          <span>{target.sourcePath ?? target.archiveSource?.archivePath ?? '—'}</span>
          <span className="fl-quicklook-meta-key">LOD</span>
          <span>{target.loadedLod}</span>
          <span className="fl-quicklook-meta-key">位置</span>
          <span>
            ({Math.round(target.position.x)}, {Math.round(target.position.y)})
          </span>
        </footer>
      )}
    </div>
  );
}
