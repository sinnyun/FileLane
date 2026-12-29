import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';

export function isSystemQuickLookItem(item: CanvasItem | undefined | null): item is CanvasItem & { sourcePath: string } {
  return Boolean(item && (item.kind === 'file' || item.kind === 'image' || item.kind === 'archive') &&
    !item.archiveSource && typeof item.sourcePath === 'string' &&
    /^(?:[A-Za-z]:[\\/]|\\\\[^\\]|\/)/.test(item.sourcePath) &&
    !/[|\r\n\0]/.test(item.sourcePath));
}

/** System QuickLook only. No implicit fallback to the built-in viewer. */
export async function openSystemQuickLook(ctx: Context, path: string): Promise<boolean> {
  try {
    const result = await ctx.bridge.invoke(IPC_COMMANDS.HOST_SYSTEM_QUICKLOOK, { path });
    if (!result.sent) throw new Error('未收到系统 QuickLook 服务回执');
    return true;
  } catch (error) {
    ctx.ui.pushToast('无法使用系统 QuickLook：' + String(error), 'error', 4200);
    return false;
  }
}

export function openQuickLook(ctx: Context, item: CanvasItem) {
  return ctx.bridge.invoke('host:open-quicklook', { item }).catch((error: unknown) => {
    ctx.ui.pushToast('无法打开预览：' + String(error), 'error', 2400);
  });
}
