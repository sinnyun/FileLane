import type { FrontendKernel } from '../kernel/kernel';
import type { FileBrowserItem } from '../file-browser';

export function copyFilePaths(
  kernel: FrontendKernel,
  items: readonly FileBrowserItem[],
  quoted: boolean,
  fallbackPath?: string,
) {
  const paths = items.length > 0 ? items.map((it) => it.path) : fallbackPath ? [fallbackPath] : [];
  if (paths.length === 0) return;
  const text = paths.map((p) => (quoted ? `"${p}"` : p)).join('\n');
  if (!navigator.clipboard?.writeText) {
    kernel.ui.pushToast(`路径：${text}`, 'info', 2200);
    return;
  }
  void navigator.clipboard
    .writeText(text)
    .then(() => {
      kernel.ui.pushToast(quoted ? '已带引号复制路径' : '已复制路径', 'info', 1200);
    })
    .catch(() => {
      kernel.ui.pushToast('剪贴板不可用，无法复制路径', 'warning', 2000);
    });
}
