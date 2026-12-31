import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import {
  createInitialWorkspaceState,
  saveBrowserWorkspaceState,
} from '../browser-workspace/logic/store';
import { dispatchFileDrop } from '../file-tools/externalDrop';
import { FrontendKernel } from '../kernel/kernel';

it('waits for a choice before transferring a dropped file to the exact browser directory', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  const root = 'D:/dest';
  const sourcePath = 'C:/source/logo.pdf';
  const newPath = root + '/logo.pdf';
  const state = createInitialWorkspaceState(root);
  state.layoutMode = 'single';
  saveBrowserWorkspaceState(state);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const copy = vi.fn(() => ({ newPath }));
  const move = vi.fn(() => ({ oldPath: sourcePath, newPath, moved: true, simulated: false }));
  kernel.bridge.setMockHandler('fs:copy-entry', copy);
  kernel.bridge.setMockHandler('fs:move-entry', move);
  kernel.bridge.setMockHandler('fs:list-children', ({ parentPath }) => ({
    parentPath,
    entries: [],
    totalCount: 0,
    directFolderCount: 0,
    directFileCount: 0,
    totalRecursiveCount: 0,
  }));
  try {
    render(<BrowserWorkspace kernel={kernel} />);
    const pane = await screen.findByTestId('bw-pane-left');
    const drop = async (label: string) => {
      const element = pane.querySelector<HTMLElement>('.fl-fb-scroll[data-drop-dir]')!;
      expect(element.dataset.dropDir).toBe(root);
      act(() => {
        expect(
          dispatchFileDrop([sourcePath], { kind: 'dir', path: root, element }, { x: 0, y: 0 }),
        ).toBe(true);
      });
      expect(screen.getByRole('dialog', { name: '选择文件操作' })).toHaveTextContent(root);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: label }));
      });
    };
    await drop('取消');
    expect(copy).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    await drop('复制到此处');
    expect(copy).toHaveBeenCalledExactlyOnceWith({ sourcePath, targetDir: root });
    expect(move).not.toHaveBeenCalled();
    await drop('移动到此处');
    expect(move).toHaveBeenCalledExactlyOnceWith({ sourcePath, targetDir: root });
  } finally {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
    await kernel.dispose();
  }
});
