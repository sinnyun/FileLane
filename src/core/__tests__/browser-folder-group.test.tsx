import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import {
  createInitialWorkspaceState,
  saveBrowserWorkspaceState,
} from '../browser-workspace/logic/store';
import { FrontendKernel } from '../kernel/kernel';

it('shows nested entries under folder headers in the browser pane', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  const state = createInitialWorkspaceState('D:\\Work');
  state.layoutMode = 'single';
  saveBrowserWorkspaceState(state);
  const makeEntry = (path: string, kind: IndexedEntrySummary['kind']): IndexedEntrySummary => ({
    id: path,
    path,
    name: path.split('\\').at(-1)!,
    kind,
    size: 0,
    mtimeMs: 0,
    mimeType: null,
  });
  const entries: Record<string, IndexedEntrySummary[]> = {
    'D:\\Work': [makeEntry('D:\\Work\\Docs', 'folder')],
    'D:\\Work\\Docs': [makeEntry('D:\\Work\\Docs\\readme.txt', 'file')],
  };
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, async ({ parentPath }) => {
    const children = entries[parentPath] ?? [];
    return {
      parentPath,
      entries: children,
      totalCount: children.length,
      directFolderCount: 0,
      directFileCount: 0,
      totalRecursiveCount: children.length,
    };
  });
  try {
    render(<BrowserWorkspace kernel={kernel} />);
    const pane = await screen.findByTestId('bw-pane-left');
    fireEvent.change(within(pane).getByLabelText('分组'), { target: { value: 'folder' } });
    expect(await within(pane).findByText('readme.txt')).toBeInTheDocument();
    expect(within(pane).getByRole('button', { name: /Docs · 1/ })).toBeInTheDocument();
    fireEvent.change(within(pane).getByLabelText('分组'), { target: { value: 'none' } });
    expect(within(pane).queryByText('readme.txt')).not.toBeInTheDocument();
  } finally {
    cleanup();
    localStorage.clear();
    await kernel.dispose();
  }
});
