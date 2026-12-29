import { EyeIcon, XIcon } from '@shared/icons';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { getWebHostBridgeController } from '../logic/controller';

export interface WebQuickLookModalProps {
  ctx: Context;
}

/**
 * In-page QuickLook overlay used in pure browser mode (replaces the native
 * Tauri QuickLook window so pressing Space works identically on the web).
 */
export function WebQuickLookModal({ ctx }: WebQuickLookModalProps) {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const controller = getWebHostBridgeController(ctx);
      return controller ? controller.subscribe(onStoreChange) : () => {};
    },
    [ctx],
  );

  const item = useSyncExternalStore(
    subscribe,
    () => getWebHostBridgeController(ctx)?.getState().quickLookItem ?? null,
    () => null,
  );
  const previewUrl = useSyncExternalStore(
    subscribe,
    () => getWebHostBridgeController(ctx)?.getState().quickLookPreviewUrl ?? null,
    () => null,
  );

  const close = useCallback(() => {
    getWebHostBridgeController(ctx)?.closeQuickLook();
  }, [ctx]);

  useEffect(() => {
    if (!item) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, close]);

  if (!item) {
    return null;
  }

  const isImage = item.kind === 'image' || Boolean(item.mimeType?.startsWith('image/'));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="网页快速预览"
      data-testid="web-quicklook-modal"
      className="fixed inset-0 z-1100 flex items-center justify-center bg-background/70 p-6 backdrop-blur-sm"
      onClick={close}
    >
      <div
        className="flex max-h-[84vh] w-[min(760px,92vw)] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl"
        style={{ animation: 'fl-pop-in 240ms var(--ux-spring)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <EyeIcon size={15} aria-hidden="true" /><span className="truncate text-sm font-semibold">{item.title}</span>
            <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
              网页预览
            </span>
          </div>
          <button type="button" className="fl-btn !h-7 !px-2" onClick={close} aria-label="关闭预览">
            <XIcon size={14} />
            Esc
          </button>
        </div>

        <div className="flex min-h-[260px] flex-1 items-center justify-center overflow-auto bg-background/40 p-6">
          {isImage && previewUrl ? (
            <img
              src={previewUrl}
              alt={item.title}
              className="max-h-[58vh] max-w-full rounded-md object-contain shadow-lg"
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-center">
              <strong className="text-base">{item.title}</strong>
              <span className="text-xs text-muted-foreground">{item.mimeType ?? item.kind}</span>
              {!isImage ? null : (
                <span className="text-[11px] text-muted-foreground">
                  模拟节点暂无真实图像内容；点击顶栏「选本地目录」可预览本地图片。
                </span>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-border bg-popover/60 px-4 py-2.5 font-mono text-[11px]">
          <span className="text-muted-foreground">类型</span>
          <span>{item.mimeType ?? item.kind}</span>
          <span className="text-muted-foreground">路径</span>
          <span className="truncate">{item.sourcePath ?? item.archiveSource?.archivePath ?? '—'}</span>
          <span className="text-muted-foreground">LOD</span>
          <span>{item.loadedLod}</span>
          <span className="text-muted-foreground">位置</span>
          <span>
            ({Math.round(item.position.x)}, {Math.round(item.position.y)})
          </span>
        </div>
      </div>
    </div>
  );
}
