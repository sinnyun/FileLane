import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import { QuickPeekPopover } from '../workspace-reactflow/components/QuickPeekPopover';
import { indexedEntryToPreviewItem } from '../workspace-reactflow/components/nodes/helpers';

const entry = (path: string, kind: IndexedEntrySummary['kind']): IndexedEntrySummary => ({
  id: path,
  path,
  name: path.split('/').at(-1)!,
  kind,
  size: 0,
  mtimeMs: 0,
  mimeType: null,
});
const page = (path: string, entries: IndexedEntrySummary[]) => ({
  parentPath: path,
  entries,
  totalCount: entries.length,
  directFolderCount: 0,
  directFileCount: 0,
  totalRecursiveCount: entries.length,
});

it('T05 retries a failed folder, retaining the path and selection across docking', async () => {
  const root = indexedEntryToPreviewItem(entry('C:/fixture', 'folder'), null) as CanvasItem;
  const list = vi
    .fn()
    .mockRejectedValueOnce(new Error('access temporarily unavailable'))
    .mockResolvedValueOnce(page('C:/fixture', [entry('C:/fixture/sub', 'folder')]))
    .mockResolvedValueOnce(page('C:/fixture/sub', [entry('C:/fixture/sub/file.txt', 'file')]));
  const open = vi.fn();
  function Panel() {
    const [docked, setDocked] = useState(false);
    return (
      <QuickPeekPopover
        item={{ ...root, metadata: { ...root.metadata, lazyDirectory: true } }}
        mode="folder"
        docked={docked}
        onDockChange={setDocked}
        anchorX={0}
        anchorY={0}
        childrenItems={[]}
        listFolderChildren={list}
        onClose={vi.fn()}
        onModeChange={vi.fn()}
        onSelectVersion={vi.fn()}
        onPinRef={vi.fn()}
        onOpenLightbox={open}
      />
    );
  }
  render(<Panel />);
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  fireEvent.click(await screen.findByText('sub'));
  fireEvent.click(await screen.findByText('file.txt'));
  expect(open).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('button', { name: '固定到右侧' }));
  expect(screen.getByRole('button', { name: '浮窗' })).toBeInTheDocument();
  expect(screen.getByText('file.txt')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '浮窗' }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  expect(list.mock.calls.map((call) => call[0])).toEqual([
    'C:/fixture',
    'C:/fixture',
    'C:/fixture/sub',
  ]);
});
