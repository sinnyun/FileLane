import { useEffect, useState } from 'react';
import { convertFileSrc, invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS, IPC_EVENTS, type IpcEventMap, type IpcPushEnvelope } from '@shared/protocol';
import './AppShell.css';

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function resolvePreviewUrl(item: CanvasItem): string | null {
  const candidate = item.displayUrl ?? item.sourcePath;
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

    let unlisten: (() => void) | undefined;
    if (isTauriRuntime()) {
      void listen<IpcPushEnvelope>('ipc:push', (event) => {
        const envelope = event.payload;
        if (envelope?.event === IPC_EVENTS.QUICKLOOK_TARGET_CHANGED) {
          const payload = envelope.payload as IpcEventMap['quicklook:target-changed'];
          setTarget(payload.item);
        }
      }).then((fn) => {
        unlisten = fn;
      });
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  const previewUrl = target ? resolvePreviewUrl(target) : null;
  const isImage = target?.kind === 'image' || target?.mimeType?.startsWith('image/');

  return (
    <div className="fl-quicklook" data-testid="quicklook-window">
      <header className="fl-quicklook-header">
        <span className="fl-quicklook-title">{target ? target.title : 'QuickLook'}</span>
        <span className="fl-fallback-meta">Press Esc to close</span>
      </header>

      <main className="fl-quicklook-stage">
        {!target ? (
          <div className="fl-plugin-desc">Select an item on the canvas to preview.</div>
        ) : isImage && previewUrl ? (
          <img src={previewUrl} alt={target.title} className="fl-quicklook-image" />
        ) : (
          <div className="fl-fallback-empty">
            <strong>{target.title}</strong>
            <span>{target.mimeType ?? target.kind}</span>
          </div>
        )}
      </main>

      {target && (
        <footer className="fl-quicklook-meta">
          <span className="fl-quicklook-meta-key">Type</span>
          <span>{target.mimeType ?? target.kind}</span>
          <span className="fl-quicklook-meta-key">Path</span>
          <span>{target.sourcePath ?? target.archiveSource?.archivePath ?? '—'}</span>
          <span className="fl-quicklook-meta-key">LOD</span>
          <span>{target.loadedLod}</span>
          <span className="fl-quicklook-meta-key">Position</span>
          <span>
            ({Math.round(target.position.x)}, {Math.round(target.position.y)})
          </span>
        </footer>
      )}
    </div>
  );
}
