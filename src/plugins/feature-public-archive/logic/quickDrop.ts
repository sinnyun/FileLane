import type { Context } from 'cordis';
import type { FileBrowserItem, FileBrowserViewProps } from '@core/file-browser';
import { normalizePathKey, getPathBaseName } from '@core/shell/projectStore';

export function quickDropTarget(
  ctx: Context,
  epoch: number,
  copy: (items: FileBrowserItem[], directory?: string, projectRoot?: string) => void,
): NonNullable<FileBrowserViewProps['resolveCopyTarget']> {
  const rootAtStart = ctx.canvasState.getState().rootPath;
  const libraryAtStart = ctx.publicArchive?.getStore().storageDir;
  return (target, items) => {
    if (
      !items.length ||
      target.closest('[data-drop-archive], [hidden]') ||
      items.some((item) => !item.path || item.offline)
    )
      return;
    const dir = target.closest<HTMLElement>('[data-drop-dir]');
    const folder = target.closest<HTMLElement>('[data-project-folder], [data-item-kind="folder"]');
    const canvas = target.closest<HTMLElement>('[data-drop-canvas]');
    const element = dir ?? folder ?? canvas;
    if (!element) return;
    const state = ctx.canvasState.getState();
    const path =
      dir?.dataset.dropDir ??
      folder?.dataset.projectFolder ??
      (folder ? state.items.get(folder.dataset.itemId ?? '')?.sourcePath : undefined);
    if ((dir || folder) && !path) return;
    const project = !!canvas || !!folder || !!target.closest('[data-workspace="project"]');
    if (project) {
      if (!state.rootPath) return;
      if (epoch !== ctx.canvasState.getDocumentEpoch() || rootAtStart !== state.rootPath) return;
      const root = normalizePathKey(state.rootPath);
      if (path && normalizePathKey(path) !== root && !normalizePathKey(path).startsWith(root + '/'))
        return;
    }
    if (
      path &&
      (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) ||
        /(?:^|[\\/])(?:\.{1,2}|\.filelane|\.lane)(?:[\\/]|$)/i.test(path))
    )
      return;
    return {
      element,
      label: path ? '复制到 ' + getPathBaseName(path) : '复制到项目并加入画布',
      copy: () => {
        if (ctx.publicArchive?.getStore().storageDir !== libraryAtStart) {
          ctx.ui.pushToast('资产库文件夹已切换，未复制旧资料', 'warning');
          return;
        }
        if (
          project &&
          (epoch !== ctx.canvasState.getDocumentEpoch() ||
            rootAtStart !== ctx.canvasState.getState().rootPath)
        ) {
          ctx.ui.pushToast('项目已切换，未复制档案', 'warning');
          return;
        }
        copy(items, path ?? undefined, project && rootAtStart ? rootAtStart : undefined);
      },
    };
  };
}
