import type { Context } from 'cordis';
import { useState, useSyncExternalStore } from 'react';
import { syncDisk } from '@core/file-tools/sync';
import { CopyIcon, LinkIcon } from '@shared/icons';
import { getPathBaseName, loadProjects, normalizePathKey } from '@core/shell/projectStore';
import { addBrowserFolderReference } from '@core/shell/folderReference';
import type { FileBrowserItem } from '@core/file-browser';
import type { PublicArchiveEntry } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';

export function ArchiveProjectActions({
  ctx,
  items,
  run,
}: {
  ctx: Context;
  items: FileBrowserItem[];
  run: (action: () => Promise<unknown>) => void;
}) {
  const state = ctx.canvasState;
  const root = useSyncExternalStore(
    (cb) => state.subscribe(cb),
    () => state.getState().rootPath,
  );
  const [chosen, setChosen] = useState('');
  const projects = loadProjects().filter(
    (p) => !root || normalizePathKey(p.rootPath) !== normalizePathKey(root),
  );
  const other = projects.find((p) => p.rootPath === chosen);
  const target = other?.rootPath ?? root;
  const apply = (mode: 'reference' | 'copy') =>
    applyArchiveItems(ctx, items, mode, other?.rootPath);
  return (
    <div className="fl-pa-target">
      <select
        aria-label="目标项目"
        value={other?.rootPath ?? ''}
        title={target ?? '选择目标项目文件夹'}
        onChange={(e) => setChosen(e.target.value)}
      >
        <option value="">{root ? `当前项目 · ${getPathBaseName(root)}` : '选择项目文件夹…'}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.rootPath}>
            {p.name} · {p.rootPath}
          </option>
        ))}
      </select>
      <button
        className="fl-bw-btn"
        disabled={!items.length || !root || !!other}
        onClick={() => run(() => apply('reference'))}
      >
        <LinkIcon size={13} />
        引用到画布
      </button>
      {ctx.bridge.isTauri() && (
        <button
          className="fl-bw-btn fl-bw-btn-accent"
          disabled={!items.length || items.some((i) => !i.path)}
          onClick={() => run(() => apply('copy'))}
        >
          <CopyIcon size={13} />
          {other || !root ? '复制到文件夹' : '复制到项目'}
        </button>
      )}
    </div>
  );
}

export async function applyArchiveItems(
  ctx: Context,
  items: FileBrowserItem[],
  mode: 'reference' | 'copy',
  other?: string,
  projectRoot?: string,
) {
  const state = ctx.canvasState;
  const root = state.getState().rootPath;
  const target = other ?? root;
  const epoch = state.getDocumentEpoch();
  const current = () => epoch === state.getDocumentEpoch() && state.getState().rootPath === root;
  const library = ctx.publicArchive?.getStore().storageDir;
  const destination =
    target ||
    (await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, { title: '选择目标项目文件夹' }))
      .path;
  if (!destination) return;
  if (projectRoot && projectRoot !== root) throw new Error('当前项目已切换，未复制档案');
  const guardProject = !!projectRoot || (!other && !!root);
  let done = 0;
  try {
    for (const item of items) {
      if (ctx.publicArchive?.getStore().storageDir !== library)
        throw new Error(`资产库文件夹已切换，已停止添加（已完成 ${done} 项）`);
      if (guardProject && !current())
        throw new Error(`当前项目已切换，已停止添加（已完成 ${done} 项）`);
      if (!other && root && !item.isDir) {
        const result = await ctx.publicArchive!.addToCurrentProject(
          item.raw as PublicArchiveEntry,
          mode,
        );
        if (!result.ok) {
          // The service already reports a single-file failure. Never issue a
          // success toast for a partly completed multi-file copy.
          if (items.length > 1)
            throw new Error(`已完成 ${done}/${items.length} 项，已停止：${result.message}`);
          return;
        }
      } else {
        const path =
          mode === 'copy'
            ? (
                await ctx.bridge.invoke(IPC_COMMANDS.FS_COPY_ENTRY, {
                  sourcePath: item.path,
                  targetDir: destination,
                  targetRoot: projectRoot ?? destination,
                })
              ).newPath
            : item.path;
        if (mode === 'copy' && guardProject && !current())
          throw new Error(`已复制到 ${path}；项目已切换，未修改新画布`);
        if (!other && root) {
          const result = await addBrowserFolderReference(
            { ctx, state, bridge: ctx.bridge },
            { rootPath: root, name: getPathBaseName(root), id: root },
            path,
            current,
            mode === 'copy' ? 'local-copy' : 'reference',
          );
          if (result.status !== 'added' && result.status !== 'existing')
            throw new Error(result.message);
        }
      }
      done++;
    }
  } finally {
    // A multi-item export produces one folder rescan, even if a later item fails.
    if (done && other && mode === 'copy' && current()) syncDisk(state, [], [destination]);
  }
  if (done && (items.length > 1 || other || !root || items[0]?.isDir))
    ctx.ui.pushToast(`已添加 ${done} 项到 ${destination}`, 'success');
}
