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
      className="fixed inset-0 z-1000 flex items-center justify-center bg-background/60 backdrop-blur-sm"
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
        }}
        className="flex w-[min(520px,92vw)] flex-col gap-3 rounded-lg border border-border bg-card p-4.5 text-card-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-base font-semibold">Import Folder</h2>
          <button
            type="button"
            onClick={closeModal}
            className="cursor-pointer rounded border border-border bg-transparent px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Close
          </button>
        </div>

        {!isTauri && (
          <div className="rounded-md border border-amber-400/40 bg-amber-400/10 px-2.5 py-2 text-xs leading-relaxed text-foreground">
            Running in browser (web) mode. Real filesystem scanning requires the Tauri desktop app;
            you can still set the workspace path here or use <strong>Add Folder</strong> /{' '}
            <strong>Add Node</strong> in the toolbar.
          </div>
        )}

        <label className="flex flex-col gap-1.5 text-[13px]">
          <span className="text-muted-foreground">Directory path</span>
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
            className="rounded-md border border-input bg-popover px-2.5 py-2 text-[13px] text-foreground outline-none focus:border-primary"
          />
        </label>

        <div className="text-xs text-muted-foreground">
          Status:{' '}
          {isScanning ? `Scanning... (${indexedCount.toLocaleString()} indexed)` : `${indexedCount.toLocaleString()} indexed`}
        </div>

        {statusMessage && <div className="text-xs text-primary">{statusMessage}</div>}
        {error && <div className="text-xs text-destructive">{error}</div>}

        <div className="flex justify-end gap-2">
          {isScanning && (
            <button
              type="button"
              onClick={() => {
                void cancelScan();
              }}
              className="cursor-pointer rounded-md border border-destructive/45 bg-destructive/15 px-3.5 py-1.5 text-[13px] text-destructive"
            >
              Cancel Scan
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void startScan();
            }}
            className="cursor-pointer rounded-md border-0 bg-primary px-3.5 py-1.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            Start Scan
          </button>
        </div>
      </div>
    </div>
  );
}
