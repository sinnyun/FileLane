import { FolderIcon } from '@shared/icons';
import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import {
  getFolderContainerApi,
  getFolderContainerRevision,
  subscribeFolderContainer,
} from '../logic/service';

export interface FolderContainerOverlayProps {
  ctx: Context;
}

/**
 * Canvas overlay listing collapsed containers (with hidden counts) and
 * offering one-click expand. Hiding/proxying itself is done by the workspace
 * renderer reading the `folderContainer` service.
 */
export function FolderContainerOverlay({ ctx }: FolderContainerOverlayProps) {
  const revision = useSyncExternalStore(
    (onStoreChange) => subscribeFolderContainer(ctx, onStoreChange),
    () => getFolderContainerRevision(ctx),
    () => 0,
  );

  const api = getFolderContainerApi(ctx);
  const collapsed: Array<{ id: string; title: string; hiddenCount: number }> = [];
  if (api) {
    const items = ctx.canvasState.getState().items;
    for (const entry of api.getCollapsedInfo().values()) {
      const item = items.get(entry.id);
      if (item?.kind === 'folder') {
        continue;
      }
      collapsed.push({
        id: entry.id,
        title: item?.title ?? entry.id,
        hiddenCount: entry.hiddenCount,
      });
    }
  }

  if (collapsed.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="folder-container-overlay"
      data-revision={revision}
      className="pointer-events-auto absolute top-3 left-3 z-24 flex select-none flex-col gap-1.5 rounded-md border border-emerald-500/40 bg-card/95 px-2.5 py-2 font-mono text-[11px] text-foreground shadow-lg backdrop-blur-sm"
    >
      <span className="font-bold text-emerald-400">已折叠容器</span>
      {collapsed.map((entry) => (
        <button
          key={entry.id}
          type="button"
          title={`展开 ${entry.title}`}
          onClick={() => {
            getFolderContainerApi(ctx)?.setCollapsed(entry.id, false);
          }}
          className="flex cursor-pointer items-center justify-between gap-2.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-left text-[11px] text-foreground transition-colors hover:bg-emerald-500/20"
        >
          <span className="inline-flex items-center gap-1"><FolderIcon size={13} aria-hidden="true" />{entry.title}</span>
          <span className="text-emerald-400">已隐藏 {entry.hiddenCount} 项 · 展开</span>
        </button>
      ))}
    </div>
  );
}
