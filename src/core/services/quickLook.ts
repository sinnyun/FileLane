import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';

export function openQuickLook(ctx: Context, item: CanvasItem) {
  return ctx.bridge.invoke('host:open-quicklook', { item }).catch((error: unknown) => {
    ctx.ui.pushToast('无法打开预览：' + String(error), 'error', 2400);
  });
}
