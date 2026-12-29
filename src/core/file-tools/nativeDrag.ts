import type { Context } from 'cordis';
import { isDiskEntry } from '@shared/diskEntry';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';

export function canDragToWindows(bridge?: BridgeService) {
  return Boolean(bridge?.isTauri() && /Win/i.test(navigator.platform));
}

// Use the window boundary, not a pane or the canvas bounds. Alt also works
// from a maximized window without needing to reach a second monitor.
export function wantsWindowsDrag(event: MouseEvent) {
  return (
    (event.buttons & 1) !== 0 &&
    (event.altKey ||
      event.clientX <= 0 ||
      event.clientY <= 0 ||
      event.clientX >= window.innerWidth - 1 ||
      event.clientY >= window.innerHeight - 1)
  );
}

export function dragPaths(ctx: Context, paths: string[]) {
  if (!paths.length || !canDragToWindows(ctx.bridge)) return;
  void ctx.bridge.invoke(IPC_COMMANDS.FS_DRAG, { paths }).catch((err) => {
    ctx.ui.pushToast(String(err), 'warning');
  });
}

export function dragCanvasFiles(ctx: Context, items: readonly CanvasItem[]) {
  const paths = items.filter(isDiskEntry).map((item) => item.sourcePath);
  if (paths.length !== items.length) {
    ctx.ui.pushToast('只能拖出本地文件和文件夹，请取消选择虚拟卡片或失效文件', 'warning');
    return;
  }
  dragPaths(ctx, paths);
}

// Pointer capture can deliver a click to the source after an internal drop.
// Never consume a separate click (even one made immediately after Escape).
export function suppressDragClick() {
  const clear = () => {
    window.removeEventListener('click', block, true);
    window.removeEventListener('pointerdown', clear, true);
    window.clearTimeout(timer);
  };
  const block = (event: MouseEvent) => {
    if (event.detail > 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    clear();
  };
  const timer = window.setTimeout(clear, 600);
  window.addEventListener('click', block, true);
  window.addEventListener('pointerdown', clear, true);
}
