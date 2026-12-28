import type { FrontendKernel } from '../../kernel/kernel';
import { IPC_COMMANDS, type ShellMenuTargetKind } from '@shared/protocol';
/**
 * Convert DOM MouseEvent screen coordinates (CSS logical pixels) to physical screen pixels
 * as expected by Win32 `TrackPopupMenuEx` / `ptInvoke` on DPI-scaled displays.
 */
export function toPhysicalScreenPos(event: {
  screenX: number;
  screenY: number;
  clientX: number;
  clientY: number;
}): { screenX: number; screenY: number } {
  const dpr =
    typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const hasScreen =
    Number.isFinite(event.screenX) &&
    Number.isFinite(event.screenY) &&
    (event.screenX !== 0 || event.screenY !== 0);
  const rawX = hasScreen ? event.screenX : event.clientX;
  const rawY = hasScreen ? event.screenY : event.clientY;
  return {
    screenX: Math.round(rawX * dpr),
    screenY: Math.round(rawY * dpr),
  };
}
/**
 * Shared helper for Shift+right-click (or explicit "打开系统经典菜单") to open
 * the classic Win32 `TrackPopupMenuEx` menu directly.
 */
export async function openClassicNativeMenu(
  kernel: FrontendKernel,
  req: {
    targetKind: ShellMenuTargetKind;
    paths: string[];
    dir?: string | null;
    screenX: number;
    screenY: number;
    extended?: boolean;
  },
  callbacks: {
    onRename?: () => void;
    onOpenLocation?: (path: string) => void;
    onRefresh?: () => void;
    onCreateFolder?: () => void;
    onNewFileCreated?: (path: string) => void;
  },
): Promise<boolean> {
  try {
    const res = await kernel.bridge.invoke(IPC_COMMANDS.SHELL_SHOW_NATIVE_MENU, {
      targetKind: req.targetKind,
      paths: req.paths,
      dir: req.dir ?? null,
      screenX: Math.round(req.screenX),
      screenY: Math.round(req.screenY),
      extended: req.extended ?? true,
    });
    if (!res.supported) {
      return false;
    }
    if (res.outcome === 'rename') {
      callbacks.onRename?.();
    } else if (res.outcome === 'openLocation' && res.path) {
      callbacks.onOpenLocation?.(res.path);
    } else if (res.outcome === 'newFolder') {
      callbacks.onCreateFolder?.();
    } else if (res.outcome === 'newFile' && res.path) {
      if (callbacks.onNewFileCreated) {
        callbacks.onNewFileCreated(res.path);
      } else {
        callbacks.onRefresh?.();
      }
    } else if (res.outcome === 'invoked' || res.outcome === 'newFile') {
      callbacks.onRefresh?.();
    }
    return true;
  } catch (err) {
    kernel.ui.pushToast(err instanceof Error ? err.message : '打开系统菜单失败', 'error');
    return false;
  }
}
