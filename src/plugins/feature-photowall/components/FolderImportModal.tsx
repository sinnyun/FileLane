import { FolderInputIcon, FolderOpenIcon, PlayIcon, XIcon } from '@shared/icons';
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
      const state = ctx.canvasState.getNonViewportState();
      setIsScanning(state.isScanning);
      setActiveTaskId(state.activeScanTaskId);
      setIndexedCount(state.indexedTotalCount);
    };
    syncState();
    return ctx.canvasState.subscribeNonViewport(syncState);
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
      setError('请输入目录路径。');
      return;
    }
    setError(null);
    setStatusMessage('正在启动目录扫描…');
    try {
      const response = await ctx.bridge.invoke('fs:scan-directory', {
        rootPath: trimmed,
      });
      const workspaceName = trimmed.split(/[\\/]/).filter(Boolean).pop() || '照片墙';
      ctx.canvasState.setWorkspaceMeta(workspaceName, response.rootPath);
      if (isTauri) {
        ctx.canvasState.setScanState(response.taskId, true);
        setStatusMessage(`正在扫描 ${response.rootPath}（任务 ${response.taskId}）`);
      } else {
        setStatusMessage(
          `已触发网页端目录流扫描：${response.rootPath}（任务 ${response.taskId}）。如需读取真实本地图片，可点击顶栏「选本地目录」。`,
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '启动目录扫描失败。');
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
      setStatusMessage('已取消扫描。');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '取消扫描失败。');
    }
  }, [activeTaskId, ctx]);

  const pickDirectory = useCallback(async () => {
    setError(null);
    try {
      const res = await ctx.bridge.invoke('host:pick-directory', {
        title: '选择要导入的文件夹',
      });
      if (res.path) {
        setFolderPath(res.path);
        if (isTauri) {
          setStatusMessage(`已选择目录：${res.path}，点击「开始扫描」即可导入。`);
        } else {
          setStatusMessage(`已通过浏览器挂载目录：${res.path}（已收纳入根文件夹容器）。`);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '打开系统文件夹选择器失败。');
    }
  }, [ctx, isTauri]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入文件夹"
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
          <h2 className="m-0 text-base font-semibold"><FolderInputIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />导入文件夹</h2>
          <button
            type="button"
            onClick={closeModal}
            className="cursor-pointer rounded border border-border bg-transparent px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            关闭
          </button>
        </div>

        {!isTauri && (
          <div className="rounded-md border border-amber-400/40 bg-amber-400/10 px-2.5 py-2 text-xs leading-relaxed text-foreground">
            当前运行于浏览器（网页）模式。已启用网页端桌面能力桥接：点击「开始扫描」可体验流式加载与搜索；如需读取真实本地文件夹与图片缩略图，请点击顶栏的{' '}
            <strong>选本地目录</strong>。
          </div>
        )}

        <label className="flex flex-col gap-1.5 text-[13px]">
          <span className="text-muted-foreground">目录路径</span>
          <div className="flex items-center gap-2">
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
              placeholder="例如：D:\\Photos 或 /Users/name/Pictures"
              className="flex-1 rounded-md border border-input bg-popover px-2.5 py-2 text-[13px] text-foreground outline-none focus:border-primary"
            />
            <button
              type="button"
              onClick={() => {
                void pickDirectory();
              }}
              className="fl-btn !h-[34px] shrink-0"
            ><FolderOpenIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              选择文件夹…
            </button>
          </div>
        </label>

        <div className="text-xs text-muted-foreground">
          状态：{' '}
          {isScanning ? `正在扫描…（已索引 ${indexedCount.toLocaleString()} 项）` : `已索引 ${indexedCount.toLocaleString()} 项`}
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
            ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              取消扫描
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void startScan();
            }}
            className="cursor-pointer rounded-md border-0 bg-primary px-3.5 py-1.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
          ><PlayIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            开始扫描
          </button>
        </div>
      </div>
    </div>
  );
}
