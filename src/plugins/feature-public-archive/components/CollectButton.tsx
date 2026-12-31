import type { Context } from 'cordis';
import { useRef, useState } from 'react';
import { isDiskEntry } from '@shared/diskEntry';
import { FolderInputIcon } from '@shared/icons';
import type { WorkspaceId } from '@core/services/workspaceIds';

export async function collectPaths(ctx: Context, paths: string[], group = '', tag = '') {
  const service = ctx.publicArchive;
  if (!service || !paths.length) return;
  try {
    if (!service.getStore().storageDir && !(await service.selectDirectory())) return;
    const count = await service.importFiles([...new Set(paths)], group, tag ? [tag] : []);
    ctx.ui.pushToast(
      count ? `已加入资产库，共 ${count} 项` : '没有可导入的项目',
      count ? 'success' : 'warning',
    );
  } catch (error) {
    ctx.ui.pushToast(String(error), 'error');
  }
}

export function CollectButton({
  ctx,
  workspace,
  getSelectedPaths,
}: {
  ctx: Context;
  workspace: WorkspaceId;
  getSelectedPaths?: () => string[];
}) {
  const [busy, setBusy] = useState(false);
  const collecting = useRef(false);
  const collect = async () => {
    if (collecting.current) return;
    collecting.current = true;
    try {
      const state = ctx.canvasState.getState();
      const paths =
        (workspace === 'project'
          ? [...state.selection].flatMap((id) => {
              const item = state.items.get(id);
              if (item?.archiveSource) throw new Error('请先提取为本地文件，再加入资产库');
              if (!item || !isDiskEntry(item)) throw new Error('请选择真实存在的本地文件或文件夹');
              return [item.sourcePath];
            })
          : (getSelectedPaths?.() ?? []));
      if (!paths.length) {
        ctx.ui.pushToast('请先选择本地文件或文件夹', 'warning');
        return;
      }
      setBusy(true);
      await collectPaths(ctx, paths);
    } catch (error) {
      ctx.ui.pushToast(String(error), 'error');
    } finally {
      collecting.current = false;
      setBusy(false);
    }
  };
  if (!ctx.bridge.isTauri()) return null;
  return (
    <button
      type="button"
      data-drop-archive=""
      className="fl-btn"
      disabled={busy}
      onClick={() => void collect()}
      title="收录选中的文件，文件夹将作为一套资料保存"
    >
      <FolderInputIcon size={14} />
      {busy ? '正在收录…' : '加入资产库'}
    </button>
  );
}
