import { confirmDelete, confirmMove, warnExtension } from '../services/filePreferences';
import { getFileExtension, getPathLeaf } from '../file-browser/logic/format';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { IPC_COMMANDS, type DiskChange } from '@shared/protocol';
import type { FileBrowserClipboardState, FileBrowserItem } from '../file-browser';
import type { FrontendKernel } from '../kernel/kernel';
import { openSystemQuickLook } from '../services/quickLook';
import { getParentPath } from '../shell/projectStore';
import { DiskUndoStack } from './diskUndo';
import { syncDisk } from './sync';
import { useTransfer } from './useTransfer';

type NameRequest = {
  parentPath: string;
  name: string;
  item?: FileBrowserItem;
  kind?: 'folder' | 'file';
};

export function useOperations(kernel: FrontendKernel) {
  const [dialog, setDialog] = useState<NameRequest | null>(null);
  const createFolder = useCallback(
    (parentPath: string) => setDialog({ parentPath, name: '新建文件夹', kind: 'folder' }),
    [],
  );
  const createFile = useCallback(
    (parentPath: string) => setDialog({ parentPath, name: '新建文本文档.txt', kind: 'file' }),
    [],
  );
  const rename = useCallback(
    (item: FileBrowserItem) => setDialog({ parentPath: item.path, name: item.name, item }),
    [],
  );
  const [clipboard, setClipboard] = useState<FileBrowserClipboardState | null>(null);
  const [systemClipboardHasFiles, setSystemClipboardHasFiles] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const undoStackRef = useRef(new DiskUndoStack());
  const [undoMeta, setUndoMeta] = useState<{ canUndo: boolean; label: string }>({
    canUndo: false,
    label: '',
  });
  const syncUndoMeta = useCallback(() => {
    const top = undoStackRef.current.peek();
    setUndoMeta({ canUndo: Boolean(top), label: top?.label ?? '' });
  }, []);
  const pushUndo = useCallback(
    (entry: Parameters<DiskUndoStack['push']>[0]) => {
      undoStackRef.current.push(entry);
      syncUndoMeta();
    },
    [syncUndoMeta],
  );
  // Sync Windows system clipboard availability on mount and window focus (for Explorer -> FileLane paste)
  useEffect(() => {
    let alive = true;
    const syncClipboard = () => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES, {})
        .then((res) => {
          if (alive) setSystemClipboardHasFiles(Boolean(res.supported && res.hasFiles));
        })
        .catch(() => {
          if (alive) setSystemClipboardHasFiles(false);
        });
    };
    syncClipboard();
    window.addEventListener('focus', syncClipboard);
    return () => {
      alive = false;
      window.removeEventListener('focus', syncClipboard);
    };
  }, [kernel.bridge]);

  const bumpRefresh = useCallback(() => setRefreshTick((t) => t + 1), []);

  const handleQuickLook = useCallback(
    (item: FileBrowserItem) => {
      // This shared file-operation action represents the system QuickLook
      // command, never the separate built-in image/text/archive preview.
      if (item.isDir || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(item.path)) return;
      void openSystemQuickLook(kernel.ctx,item.path);
    },
    [kernel.ctx],
  );

  const handleOpenItem = useCallback(
    (item: FileBrowserItem) => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: item.path })
        .then((res) => {
          if (!res.opened) throw new Error('打开文件失败');
        })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '打开文件失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui],
  );

  const handleRevealPath = useCallback(
    (path: string) => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_REVEAL_ENTRY, { path })
        .then((res) => {
          if (!res.revealed) throw new Error('定位失败');
        })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '定位失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui],
  );

  const handleRenameItem = useCallback(
    async (item: FileBrowserItem, newName: string) => {
      if (
        !item.isDir &&
        warnExtension.value &&
        getFileExtension(item.name) !== getFileExtension(newName) &&
        !window.confirm('更改扩展名可能导致文件无法正常打开。仍要重命名为「' + newName + '」吗？')
      )
        return;
      try {
        const renamed = await kernel.bridge.invoke(IPC_COMMANDS.FS_RENAME_ENTRY, {
          sourcePath: item.path,
          newName,
        });
        if (!renamed.renamed || !renamed.newPath) throw new Error('重命名失败');
        pushUndo({
          kind: 'rename',
          label: `重命名「${item.name}」→「${newName}」`,
          from: item.path,
          to: renamed.newPath,
        });
        syncDisk(kernel.state, [{ from: item.path, to: renamed.newPath }]);
        kernel.ui.pushToast(`已重命名为「${newName}」`, 'success', 1400);
        bumpRefresh();
      } catch (err) {
        const detail = typeof err === 'string' ? err : err instanceof Error ? err.message : '';
        kernel.ui.pushToast(detail ? `重命名失败：${detail}` : '重命名失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui, kernel.state, bumpRefresh, pushUndo],
  );

  const handleDeleteItems = useCallback(
    (items: readonly FileBrowserItem[], permanent = false, onDeleted?: () => void) => {
      if (items.length === 0) return;
      if (
        (permanent || confirmDelete.value) &&
        !window.confirm(
          !permanent
            ? '确定将选中的 ' + items.length + ' 项移入回收站吗？'
            : `确定要永久删除选中的 ${items.length} 项吗？此操作无法撤销。`,
        )
      ) {
        return;
      }
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_DELETE_ENTRY, {
          paths: items.map((it) => it.path),
          permanent,
        })
        .then((result) => {
          if (!result.deleted) throw new Error('删除失败');
          syncDisk(
            kernel.state,
            result.paths.map((from) => ({ from, to: '' })),
          );
          kernel.ui.pushToast(
            permanent ? `已永久删除 ${items.length} 项` : `已将 ${items.length} 项移至回收站`,
            'success',
            1600,
          );
          onDeleted?.();
          bumpRefresh();
        })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '删除失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui, kernel.state, bumpRefresh],
  );

  const writeClipboard = useCallback(
    (items: readonly FileBrowserItem[], mode: 'copy' | 'cut') => {
      if (!items.length) return;
      const paths = items.map((item) => item.path);
      setClipboard({ paths, mode });
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { paths, mode })
        .then((result) => {
          if (result.supported && result.ok) setSystemClipboardHasFiles(true);
        })
        .catch(() => {}); // In-app clipboard remains available without a native clipboard.
      kernel.ui.pushToast(
        `已${mode === 'copy' ? '复制' : '剪切'} ${paths.length} 项`,
        'info',
        1200,
      );
    },
    [kernel],
  );
  const handleCopyItems = useCallback(
    (items: readonly FileBrowserItem[]) => writeClipboard(items, 'copy'),
    [writeClipboard],
  );
  const handleCutItems = useCallback(
    (items: readonly FileBrowserItem[]) => writeClipboard(items, 'cut'),
    [writeClipboard],
  );
  const onMoveCompleted = useCallback(
    (changes: DiskChange[]) => {
      if (changes.length > 0) {
        pushUndo({
          kind: 'move',
          label: `移动 ${changes.length} 项`,
          changes,
        });
      }
    },
    [pushUndo],
  );
  const { startTransfer, transferPanel } = useTransfer(
    kernel,
    bumpRefresh,
    setClipboard,
    setSystemClipboardHasFiles,
    onMoveCompleted,
  );
  const handleTransferPaths = useCallback(
    async (
      sourcePaths: readonly string[],
      targetDir: string,
      mode: 'copy' | 'move',
      clearSystemClipboard = false,
    ) => {
      if (sourcePaths.length === 0 || !targetDir) return;
      if (
        mode === 'move' &&
        confirmMove.value &&
        !window.confirm('确定将 ' + sourcePaths.length + ' 项移动到「' + targetDir + '」吗？')
      )
        return;
      if (kernel.bridge.isTauri?.() && /Win/i.test(navigator.platform)) {
        await startTransfer(sourcePaths, targetDir, mode, clearSystemClipboard);
        return;
      }
      const command = mode === 'copy' ? IPC_COMMANDS.FS_COPY_ENTRY : IPC_COMMANDS.FS_MOVE_ENTRY;
      const changes: DiskChange[] = [];
      let ok = 0;
      let failMsg: string | null = null;
      for (const sourcePath of sourcePaths) {
        try {
          const result = await kernel.bridge.invoke(command, { sourcePath, targetDir });
          if ('moved' in result) {
            if (!result.moved || result.simulated) throw new Error('未移动磁盘文件');
            changes.push({ from: sourcePath, to: result.newPath });
          }
          ok += 1;
        } catch (err) {
          failMsg = err instanceof Error ? err.message : '操作失败';
        }
      }
      if (ok > 0) {
        if (mode === 'move' && changes.length > 0) {
          pushUndo({ kind: 'move', label: `移动 ${changes.length} 项`, changes });
        }
        syncDisk(kernel.state, changes, [targetDir]);
        kernel.ui.pushToast(`${mode === 'copy' ? '已复制' : '已移动'} ${ok} 项`, 'success', 1600);
        if (mode === 'move') {
          setClipboard(null);
          if (clearSystemClipboard) {
            setSystemClipboardHasFiles(false);
            void kernel.bridge
              .invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { paths: [], mode: 'copy' })
              .catch(() => {});
          }
        }
        bumpRefresh();
      }
      if (failMsg) {
        kernel.ui.pushToast(failMsg, 'error');
      }
    },
    [kernel.bridge, kernel.ui, kernel.state, bumpRefresh, startTransfer, pushUndo],
  );

  const handlePaste = useCallback(
    (targetDir: string) => {
      if (!targetDir) return;
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_CLIPBOARD_GET, {})
        .catch(() => null)
        .then(async (sys) => {
          if (sys?.supported) {
            if (!sys.paths.length || !sys.mode) {
              setClipboard(null);
              setSystemClipboardHasFiles(false);
              // Fallback: paste clipboard plain text directly into a new file.
              try {
                const text = await navigator.clipboard?.readText?.();
                if (text && text.trim().length > 0 && kernel.bridge.isTauri?.()) {
                  await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS, {
                    op: 'createFile',
                    target: targetDir,
                    query: '剪贴板文本.txt',
                    replace: text,
                    mode: 'autoUnique',
                  });
                  bumpRefresh();
                  kernel.ui.pushToast('已将剪贴板文本保存为文件', 'success', 1400);
                }
              } catch {
                // Ignore clipboard permission errors.
              }
              return;
            }
            return handleTransferPaths(
              sys.paths,
              targetDir,
              sys.mode === 'cut' ? 'move' : 'copy',
              sys.mode === 'cut',
            );
          }
          if (clipboard?.paths.length) {
            return handleTransferPaths(
              clipboard.paths,
              targetDir,
              clipboard.mode === 'cut' ? 'move' : 'copy',
            );
          }
        });
    },
    [kernel.bridge, kernel.ui, clipboard, handleTransferPaths, bumpRefresh],
  );

  const handleZipItems = useCallback(
    async (items: readonly FileBrowserItem[]) => {
      if (items.length === 0) return;
      try {
        const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS, {
          op: 'zip',
          paths: items.map((it) => it.path),
        });
        if (res.changed) {
          bumpRefresh();
          kernel.ui.pushToast('已压缩为 ZIP', 'success', 1600);
        }
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '压缩失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui, bumpRefresh],
  );

  const handleUnzipItem = useCallback(
    async (item: FileBrowserItem) => {
      try {
        const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS, {
          op: 'unzip',
          paths: [item.path],
        });
        if (res.changed) {
          bumpRefresh();
          kernel.ui.pushToast('已解压到同名文件夹', 'success', 1600);
        }
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '解压失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui, bumpRefresh],
  );

  const handleOpenTerminal = useCallback(
    async (dirPath: string) => {
      if (!dirPath) return;
      try {
        await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS, {
          op: 'openTerminal',
          target: dirPath,
        });
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '打开终端失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui],
  );

  const handleGroupIntoFolder = useCallback(
    async (items: readonly FileBrowserItem[], parentPath: string) => {
      if (items.length === 0 || !parentPath) return;
      const folderName = window.prompt('输入新文件夹名称：', '新建文件夹')?.trim();
      if (!folderName) return;
      try {
        const created = await kernel.bridge.invoke(IPC_COMMANDS.FS_CREATE_DIR, {
          parentPath,
          name: folderName,
        });
        if (!created.created || !created.path) throw new Error('新建文件夹失败');
        await handleTransferPaths(
          items.map((it) => it.path),
          created.path,
          'move',
        );
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '打包进新文件夹失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui, handleTransferPaths],
  );

  const handleUnwrapFolder = useCallback(
    async (folderItem: FileBrowserItem) => {
      const parent = getParentPath(folderItem.path);
      if (!folderItem.isDir || !parent) return;
      try {
        const listing = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
          parentPath: folderItem.path,
          offset: 0,
          limit: 500,
          includeHidden: true,
        });
        if (listing.entries.length > 0) {
          await handleTransferPaths(
            listing.entries.map((e) => e.path),
            parent,
            'move',
          );
        }
        await kernel.bridge.invoke(IPC_COMMANDS.FS_DELETE_ENTRY, {
          paths: [folderItem.path],
          permanent: false,
        });
        bumpRefresh();
        kernel.ui.pushToast('已将内容提取至上一级', 'success', 1600);
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '提取失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui, handleTransferPaths, bumpRefresh],
  );

  const submit = async () => {
    if (!dialog) return;
    const name = dialog.name.trim();
    if (!name) return;
    setDialog(null);
    if (dialog.item) return handleRenameItem(dialog.item, name);
    if (dialog.kind === 'file') {
      try {
        const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS, {
          op: 'createFile',
          target: dialog.parentPath,
          query: name,
          replace: '',
        });
        if (!res.changed) throw new Error('新建文件失败');
        syncDisk(kernel.state, [], [dialog.parentPath]);
        kernel.ui.pushToast(`已创建文件「${name}」`, 'success', 1400);
        bumpRefresh();
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '创建文件失败', 'error');
      }
      return;
    }
    try {
      const result = await kernel.bridge.invoke(IPC_COMMANDS.FS_CREATE_DIR, {
        parentPath: dialog.parentPath,
        name,
      });
      if (!result.created) throw new Error('新建文件夹失败');
      if (result.path) {
        pushUndo({
          kind: 'createDir',
          label: `新建文件夹「${name}」`,
          path: result.path,
        });
      }
      syncDisk(kernel.state, [], [dialog.parentPath]);
      kernel.ui.pushToast(`已创建文件夹「${name}」`, 'success', 1400);
      bumpRefresh();
    } catch (err) {
      kernel.ui.pushToast(err instanceof Error ? err.message : '创建文件夹失败', 'error');
    }
  };
  const handleUndo = useCallback(async () => {
    const entry = undoStackRef.current.pop();
    syncUndoMeta();
    if (!entry) return;
    try {
      if (entry.kind === 'rename') {
        const oldName = getPathLeaf(entry.from);
        const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_RENAME_ENTRY, {
          sourcePath: entry.to,
          newName: oldName,
        });
        if (!res.renamed) throw new Error('无法恢复原文件名');
        syncDisk(kernel.state, [{ from: entry.to, to: res.newPath || entry.from }]);
      } else if (entry.kind === 'move') {
        const reverted: DiskChange[] = [];
        for (const change of [...entry.changes].reverse()) {
          const origParent = getParentPath(change.from);
          if (!origParent) continue;
          const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_MOVE_ENTRY, {
            sourcePath: change.to,
            targetDir: origParent,
          });
          if (!res.moved || res.simulated) throw new Error('无法移回原目录');
          reverted.push({ from: change.to, to: res.newPath || change.from });
        }
        if (reverted.length > 0) syncDisk(kernel.state, reverted);
      } else if (entry.kind === 'createDir') {
        const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_DELETE_ENTRY, {
          paths: [entry.path],
          permanent: false,
        });
        if (!res.deleted) throw new Error('无法移除新建的文件夹');
        syncDisk(kernel.state, [{ from: entry.path, to: '' }]);
      }
      bumpRefresh();
      kernel.ui.pushToast(`已撤销：${entry.label}`, 'info', 1800);
    } catch (err) {
      kernel.ui.pushToast(
        `撤销失败：${err instanceof Error ? err.message : String(err)}`,
        'error',
        2600,
      );
    }
  }, [kernel.bridge, kernel.state, kernel.ui, bumpRefresh, syncUndoMeta]);
  return {
    transferPanel,
    dialog,
    setDialog,
    submit,
    actions: {
      clipboard,
      systemClipboardHasFiles,
      refreshTick,
      bumpRefresh,
      canUndo: undoMeta.canUndo,
      undoLabel: undoMeta.label,
      handleUndo,
      handleQuickLook,
      handleOpenItem,
      handleRevealPath,
      handleRenameItem,
      handleDeleteItems,
      handleCopyItems,
      handleCutItems,
      handleTransferPaths,
      handlePaste,
      createFolder,
      createFile,
      handleZipItems,
      handleUnzipItem,
      handleOpenTerminal,
      handleGroupIntoFolder,
      handleUnwrapFolder,
      rename,
    },
  };
}

export const Operations = createContext<ReturnType<typeof useOperations>['actions'] | null>(null);
export function useFileOperations() {
  const operations = useContext(Operations);
  if (!operations) throw new Error('Missing FileOperationsScope');
  return operations;
}
