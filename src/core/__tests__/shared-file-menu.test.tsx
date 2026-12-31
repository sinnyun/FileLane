import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_COMMANDS } from '@shared/protocol';
import type { CanvasItem } from '@shared/domain';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import {
  createInitialWorkspaceState,
  saveBrowserWorkspaceState,
} from '../browser-workspace/logic/store';
import { FileOperationsScope } from '../file-tools/FileOperations';
import { FrontendKernel } from '../kernel/kernel';
import { ContextMenu } from '../shell/ContextMenu';
import { fileRequest } from '../shell/canvasFileRequest';

const folder: CanvasItem = {
  id: 'owner',
  kind: 'folder',
  title: 'Docs',
  sourcePath: 'C:/work/Docs',
  archiveSource: null,
  mimeType: null,
  position: { x: 0, y: 0 },
  size: { width: 300, height: 200 },
  rotation: 0,
  zIndex: 1,
  parentGroupId: null,
  displayUrl: null,
  loadedLod: 'lod0',
  metadata: {},
};
const file: CanvasItem = {
  ...folder,
  id: 'file',
  kind: 'file',
  title: 'draft.txt',
  sourcePath: 'C:/work/Docs/draft.txt',
};
let kernel: FrontendKernel;
afterEach(async () => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  await kernel?.dispose();
});
async function boot() {
  kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  kernel.state.commitGraph({ upserts: [folder, file] });
}
function open(id: string, shiftKey = false) {
  act(() =>
    kernel.ui.openContextMenu({
      x: 12,
      y: 34,
      screenX: 100,
      screenY: 200,
      targetIds: [id],
      shiftKey,
    }),
  );
}
function quick(name: string) {
  return within(screen.getByTestId('browser-context-menu')).getByRole('button', { name });
}

it('shares disk commands across canvas nodes and embedded folder cards without plugins', async () => {
  await boot();
  const tools = vi.fn().mockResolvedValue({ changed: true, text: 'draft_v001.txt' });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS, tools);
  render(<ContextMenu kernel={kernel} />);
  const openFolder = (items: CanvasItem[]) => act(() => kernel.ui.openContextMenu({
    x: 0, y: 0, targetKind: 'node', targetIds: [],
    folderTarget: {
      ownerId: folder.id, path: folder.sourcePath!, epoch: kernel.state.getDocumentEpoch(), items,
    },
  }));
  open(file.id);
  const commands = () => Array.from(document.querySelectorAll('[data-file-action]'),
    button => button.getAttribute('data-file-action'));
  const nodeCommands = commands();
  expect(nodeCommands).toContain('branch');
  openFolder([{ ...file, id: 'ephemeral' }]);
  expect(commands()).toEqual(nodeCommands);
  expect(screen.getByRole('menuitem', { name: /压缩为 ZIP/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: '复制创建分支' }));
  await waitFor(() => expect(tools).toHaveBeenCalledWith({ op: 'branchFile', paths: [file.sourcePath] }));
  openFolder([{ ...file, metadata: { locked: true } }]);
  expect(commands()).not.toContain('branch');
  openFolder([]);
  expect(screen.getByRole('menuitem', { name: '新建文件' })).toBeInTheDocument();
  expect(commands()).not.toContain('branch');
});

it('shares clipboard, destination and refresh between a browser pane and canvas even with no feature plugins', async () => {
  await boot();
  const ws = createInitialWorkspaceState('C:/work');
  ws.layoutMode = 'single';
  saveBrowserWorkspaceState(ws);
  const list = vi.fn((parentPath: string) => {
    const entries = [
      {
        id: 'src',
        path: 'C:/work/src.txt',
        name: 'src.txt',
        kind: 'file' as const,
        size: 8,
        mtimeMs: 0,
        mimeType: null,
      },
    ];
    return {
      parentPath,
      entries,
      totalCount: 1,
      directFolderCount: 0,
      directFileCount: 1,
      totalRecursiveCount: 1,
    };
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, ({ parentPath }) => list(parentPath));
  const copy = vi.fn(() => ({ newPath: 'C:/work/Docs/src.txt' }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_COPY_ENTRY, copy);
  render(
    <FileOperationsScope kernel={kernel}>
      <BrowserWorkspace kernel={kernel} />
      <ContextMenu kernel={kernel} />
    </FileOperationsScope>,
  );
  const pane = await screen.findByTestId('bw-pane-left');
  fireEvent.contextMenu(await within(pane).findByText('src.txt'));
  const diskLabels = () => Array.from(
    screen.getByTestId('browser-context-menu').querySelectorAll('.fl-cm-label'),
    element => element.textContent,
  );
  const browserLabels = diskLabels();
  expect(browserLabels).toContain('复制创建分支');
  fireEvent.click(quick('复制'));
  const before = list.mock.calls.length;
  open(folder.id);
  expect(quick('粘贴')).toBeEnabled();
  fireEvent.click(quick('粘贴'));
  await waitFor(() =>
    expect(copy).toHaveBeenCalledWith({
      sourcePath: 'C:/work/src.txt',
      targetDir: folder.sourcePath,
    }),
  );
  await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  expect(kernel.state.getState().items.get(folder.id)?.metadata.scanRevision).toBe(1);
  open(file.id);
  expect(diskLabels()).toEqual(browserLabels);
  fireEvent.click(quick('复制'));
  fireEvent.contextMenu(await within(pane).findByText('src.txt'));
  fireEvent.click(quick('粘贴'));
  await waitFor(() =>
    expect(copy).toHaveBeenLastCalledWith({ sourcePath: file.sourcePath, targetDir: 'C:/work' }),
  );
});

it('renames the disk entry and every reference, preserves custom titles and deletes only the child', async () => {
  await boot();
  kernel.state.commitGraph({ upserts: [{ ...file, id: 'alias', title: '别名' }] });
  const next = 'C:/work/Docs/final.txt';
  const rename = vi.fn(() => ({ newPath: next, oldPath: file.sourcePath!, renamed: true }));
  const remove = vi.fn(() => ({ deleted: true, paths: [next], permanent: false }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_RENAME_ENTRY, rename);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_DELETE_ENTRY, remove);
  render(<ContextMenu kernel={kernel} />);
  open('alias');
  fireEvent.click(quick('重命名'));
  expect(screen.getByLabelText('名称')).toHaveValue('draft.txt');
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'final.txt' } });
  fireEvent.click(screen.getByRole('button', { name: '重命名' }));
  await waitFor(() => expect(kernel.state.getState().items.get(file.id)?.title).toBe('final.txt'));
  expect(rename).toHaveBeenCalledWith({ sourcePath: file.sourcePath, newName: 'final.txt' });
  expect(kernel.state.getState().items.get('alias')).toMatchObject({
    sourcePath: next,
    title: '别名',
  });
  act(() =>
    kernel.ui.openContextMenu({
      x: 0,
      y: 0,
      targetKind: 'node',
      targetIds: [],
      folderTarget: {
        ownerId: folder.id,
        path: folder.sourcePath!,
        epoch: kernel.state.getDocumentEpoch(),
        items: [{ ...file, id: 'ephemeral', sourcePath: next }],
      },
    }),
  );
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('menuitem', { name: /永久删除/ }));
  expect(remove).not.toHaveBeenCalled();
  act(() =>
    kernel.ui.openContextMenu({
      x: 0,
      y: 0,
      targetKind: 'node',
      targetIds: [],
      folderTarget: {
        ownerId: folder.id,
        path: folder.sourcePath!,
        epoch: kernel.state.getDocumentEpoch(),
        items: [{ ...file, id: 'ephemeral', sourcePath: next }],
      },
    }),
  );
  fireEvent.click(quick('删除'));
  await waitFor(() =>
    expect(kernel.state.getState().items.get(file.id)?.metadata.diskMissing).toBe(true),
  );
  expect(remove).toHaveBeenCalledWith({ paths: [next], permanent: false });
  expect(kernel.state.getState().items.get(folder.id)?.metadata.diskMissing).toBeUndefined();
});

it('passes actual screen coordinates to the classic shell menu, falls back and opens a browser tab', async () => {
  await boot();
  const classic = vi.fn(() => ({ supported: false, outcome: 'dismissed' as const }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_SHOW_NATIVE_MENU, classic);
  const browse = vi.fn();
  render(<ContextMenu kernel={kernel} onOpenBrowsePath={browse} />);
  open(folder.id, true);
  fireEvent.click(await screen.findByRole('menuitem', { name: '在新标签页打开' }));
  expect(classic).toHaveBeenCalledTimes(1);
  expect(classic).toHaveBeenCalledWith(
    expect.objectContaining({ paths: [folder.sourcePath], screenX: 100, screenY: 200 }),
  );
  expect(browse).toHaveBeenCalledWith(folder.sourcePath, true);
});

it('rejects non-disk or incomplete batches and avoids guessing a destination across folders', () => {
  function resolve(...items: CanvasItem[]) {
    return fileRequest({ x: 0, y: 0, targetIds: items.map((item) => item.id) }, items, 'C:/work');
  }
  for (const extra of [
    { kind: 'note' as const },
    { kind: 'group' as const },
    { sourcePath: null },
    { metadata: { diskMissing: true } },
    { archiveSource: { archivePath: 'C:/test.zip', entryPath: 'draft.txt' } },
  ]) {
    expect(resolve(file, { ...folder, ...extra })).toBeNull();
  }
  expect(resolve(folder, file)?.request.currentPath).toBe('');
  expect(
    resolve(file, { ...file, id: 'alias', sourcePath: 'c:/WORK/Docs/draft.txt' })?.request.items,
  ).toHaveLength(1);
  expect(resolve(file, { ...file, id: 'alias' })?.request.selectionCount).toBe(2);
  expect(resolve({ ...folder, sourcePath: 'C:/work' })?.protectTarget).toBe(true);
});

it('the folder background creates in the displayed directory and shortcuts use the actual menu target', async () => {
  await boot();
  const create = vi.fn(() => ({ created: true, path: 'C:/work/Docs/New' }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_CREATE_DIR, create);
  kernel.state.setSelection([folder.id], false);
  render(<ContextMenu kernel={kernel} />);
  act(() =>
    kernel.ui.openContextMenu({
      x: 0,
      y: 0,
      targetKind: 'node',
      targetIds: [],
      folderTarget: {
        ownerId: folder.id,
        path: folder.sourcePath!,
        epoch: kernel.state.getDocumentEpoch(),
        items: [],
      },
    }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: /新建文件夹/ }));
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'New' } });
  fireEvent.click(screen.getByRole('button', { name: '创建' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith({ parentPath: folder.sourcePath, name: 'New' }),
  );
  open(file.id);
  fireEvent.keyDown(window, { key: 'F2' });
  expect(screen.getByLabelText('名称')).toHaveValue('draft.txt');
  fireEvent.keyDown(screen.getByLabelText('名称'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});
