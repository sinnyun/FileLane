import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileBrowserView, type FileBrowserItem } from '../file-browser';
import { FrontendKernel } from '../kernel/kernel';
import { useOperations } from '../file-tools/useFileOperations';
import { IPC_COMMANDS } from '@shared/protocol';

afterEach(cleanup);
const file: FileBrowserItem = { id: 'D:\\demo\\素材.txt', path: 'D:\\demo\\素材.txt', name: '素材.txt',
  isDir: false, ext: 'txt', size: 27, mtimeMs: 12345, category: 'document' };

function startRename() {
  const row = screen.getByText(file.name).closest('[data-item-id]')!;
  fireEvent.click(row);
  fireEvent.keyDown(row, { key: 'F2' });
  return screen.getByDisplayValue(file.name) as HTMLInputElement;
}

it.each(['grid', 'details'] as const)('keeps the draft and caret in %s when a live directory snapshot arrives', async viewMode => {
  const rename = vi.fn();
  const view = render(<FileBrowserView viewMode={viewMode} items={[file]} onRenameItem={rename} />);
  const input = startRename();
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(input.selectionEnd).toBe(2);
  fireEvent.change(input, {target: {value: '素材定稿.txt'}});
  input.setSelectionRange(4, 4);
  view.rerender(<FileBrowserView viewMode={viewMode} items={[{...file, mtimeMs: 12346}]} onRenameItem={rename} />);
  await new Promise(resolve => setTimeout(resolve, 15));
  expect([input.selectionStart,input.selectionEnd]).toEqual([4,4]);
  expect(input.value).toBe('素材定稿.txt');
  fireEvent.keyDown(input, {key: 'Enter'});
  expect(rename).toHaveBeenCalledTimes(1);
  expect(rename).toHaveBeenCalledWith(expect.objectContaining({path:file.path}), '素材定稿.txt');
});

it('does not submit a Chinese IME candidate as the completed filename', async () => {
  const rename = vi.fn();
  render(<FileBrowserView items={[file]} onRenameItem={rename} />);
  const input = startRename();
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.compositionStart(input);
  fireEvent.change(input, {target: {value:'sucai.txt'}});
  fireEvent.keyDown(input, {key:'Enter',isComposing:true,keyCode:229});
  expect(rename).not.toHaveBeenCalled();
  expect(input).toBeInTheDocument();
  fireEvent.compositionEnd(input);
  fireEvent.change(input, {target:{value:'素材终版.txt'}});
  fireEvent.keyDown(input,{key:'Enter'});
  expect(rename.mock.calls.map(call=>call[1])).toEqual(['素材终版.txt']);
});

it('Escape cancels the edit; subsequent blur must not submit the old draft', async () => {
  const rename = vi.fn();
  render(<FileBrowserView items={[file]} onRenameItem={rename} />);
  const input = startRename();
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input,{target:{value:'不写入.txt'}});
  fireEvent.keyDown(input,{key:'Escape'});
  fireEvent.blur(input);
  expect(rename).not.toHaveBeenCalled();
});

it('shows the native filename denial and does not refresh or add an undo operation on error', async () => {
  const kernel = new FrontendKernel();
  const native = vi.fn().mockRejectedValue('目标已存在，未覆盖');
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_RENAME_ENTRY, native);
  const toast = vi.spyOn(kernel.ui, 'pushToast');
  const hook = renderHook(() => useOperations(kernel));
  try {
    await hook.result.current.actions.handleRenameItem(file, '已存在.txt');
    expect(native).toHaveBeenCalledWith({sourcePath:file.path, newName:'已存在.txt'});
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('目标已存在，未覆盖'),'error');
    expect(hook.result.current.actions.refreshTick).toBe(0);
    expect(hook.result.current.actions.canUndo).toBe(false);
  } finally {
    hook.unmount();
    await kernel.dispose();
  }
});
