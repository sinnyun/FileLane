import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { getPhotoWallController } from '../logic/controller';

const DEFAULT_SAMPLE_PATH = '/mock/photos';

export function FolderImportModal({ ctx }: { ctx: Context }) {
  const subscribeController = useCallback(
    (onStoreChange: () => void) => {
      const activeController = getPhotoWallController(ctx);
      return activeController ? activeController.subscribe(onStoreChange) : () => {};
    },
    [ctx],
  );
  const open = useSyncExternalStore(
    subscribeController,
    () => getPhotoWallController(ctx)?.isImportOpen() ?? false,
    () => false,
  );
  const [folderPath, setFolderPath] = useState(
    () => ctx.canvasState.getState().rootPath ?? DEFAULT_SAMPLE_PATH,
  );
  const [isScanning, setIsScanning] = useState(() => ctx.canvasState.getState().isScanning);
  const [activeTaskId, setActiveTaskId] = useState(() => ctx.canvasState.getState().activeScanTaskId);
  const [indexedCount, setIndexedCount] = useState(() => ctx.canvasState.getState().indexedTotalCount);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isTauri = ctx.bridge.isTauri();

  useEffect(() => {
    const syncState = () => {
      const state = ctx.canvasState.getState();
      setIsScanning(state.isScanning);
      setActiveTaskId(state.activeScanTaskId);
      setIndexedCount(state.indexedTotalCount);
    };
    syncState();
    return ctx.canvasState.subscribe(syncState);
  }, [ctx]);

  useEffect(() => {
    if (!open) {
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  const closeModal = useCallback(() => {
    getPhotoWallController(ctx)?.setImportOpen(false);
  }, [ctx]);

  const startScan = useCallback(async () => {
    const trimmed = folderPath.trim();
    if (!trimmed) {
      setError('Please enter a directory path.');
      return;
    }
    setError(null);
    setStatusMessage('Starting directory scan...');
    try {
      const response = await ctx.bridge.invoke('fs:scan-directory', {
        rootPath: trimmed,
      });
      const workspaceName = trimmed.split(/[\\/]/).filter(Boolean).pop() || 'PhotoWall';
      ctx.canvasState.setWorkspaceMeta(workspaceName, response.rootPath);
      if (isTauri) {
        ctx.canvasState.setScanState(response.taskId, true);
        setStatusMessage(`Scanning ${response.rootPath} (task ${response.taskId})`);
      } else {
        ctx.canvasState.setScanState(null, false);
        setStatusMessage(
          `Web mode: local directory scanning is unavailable without the Tauri desktop host. Workspace root set to "${response.rootPath}". Use "Add Folder" or "Add Node" to create items manually.`,
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start directory scan.');
      setStatusMessage(null);
    }
  }, [ctx, folderPath, isTauri]);

  const cancelScan = useCallback(async () => {
    if (!activeTaskId) {
      return;
    }
    try {
      await ctx.bridge.invoke('fs:cancel-scan', { taskId: activeTaskId });
      ctx.canvasState.setScanState(null, false);
      setStatusMessage('Scan cancelled.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to cancel scan.');
    }
  }, [activeTaskId, ctx]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Import Folder"
      onClick={closeModal}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(15, 23, 42, 0.5)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
        }}
        style={{
          width: 'min(520px, 92vw)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: 18,
          borderRadius: 12,
          border: '1px solid rgba(148, 163, 184, 0.25)',
          backgroundColor: '#0f172a',
          color: '#f8fafc',
          boxShadow: '0 24px 48px rgba(0, 0, 0, 0.45)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Import Folder</h2>
          <button
            type="button"
            onClick={closeModal}
            style={{
              border: '1px solid rgba(148, 163, 184, 0.3)',
              background: 'transparent',
              color: '#cbd5e1',
              borderRadius: 6,
              padding: '2px 8px',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Close
          </button>
        </div>

        {!isTauri && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid rgba(251, 191, 36, 0.35)',
              backgroundColor: 'rgba(251, 191, 36, 0.08)',
              color: '#fde68a',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            Running in browser (web) mode. Real filesystem scanning requires the Tauri desktop app;
            you can still set the workspace path here or use <strong>Add Folder</strong> /{' '}
            <strong>Add Node</strong> in the toolbar.
          </div>
        )}

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
          <span style={{ color: '#94a3b8' }}>Directory path</span>
          <input
            ref={inputRef}
            type="text"
            value={folderPath}
            onChange={(e) => {
              setFolderPath(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeModal();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                void startScan();
              }
            }}
            placeholder="e.g. D:\\Photos or /Users/name/Pictures"
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#1e293b',
              color: '#f8fafc',
              fontSize: 13,
              outline: 'none',
            }}
          />
        </label>

        <div style={{ fontSize: 12, color: '#94a3b8' }}>
          Status:{' '}
          {isScanning ? `Scanning... (${indexedCount.toLocaleString()} indexed)` : `${indexedCount.toLocaleString()} indexed`}
        </div>

        {statusMessage && <div style={{ fontSize: 12, color: '#93c5fd' }}>{statusMessage}</div>}
        {error && <div style={{ fontSize: 12, color: '#fca5a5' }}>{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {isScanning && (
            <button
              type="button"
              onClick={() => {
                void cancelScan();
              }}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: '1px solid rgba(248, 113, 113, 0.45)',
                background: 'rgba(239, 68, 68, 0.15)',
                color: '#fecaca',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Cancel Scan
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void startScan();
            }}
            style={{
              padding: '7px 14px',
              borderRadius: 8,
              border: 'none',
              backgroundColor: '#2563eb',
              color: '#ffffff',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Start Scan
          </button>
        </div>
      </div>
    </div>
  );
}
