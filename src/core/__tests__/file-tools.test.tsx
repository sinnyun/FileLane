import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CanvasItem } from '@shared/domain';
import { diskPatches } from '../file-tools/sync';
import { FileTools } from '../file-tools/FileTools';
import type { StateService } from '../services/state.service';
import type { BridgeService } from '../services/bridge.service';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function folder() {
  return {
    id: 'f',
    kind: 'folder',
    sourcePath: 'C:/art',
    title: 'art',
    metadata: { workingFiles: JSON.stringify([{ path: 'C:/art/a.png', id: 'a', name: 'a.png' }]) },
  } as unknown as CanvasItem;
}
it('rewrites working entries simultaneously, removes moved entries, preserves renamed descendants', () => {
  const f = folder();
  const items = new Map([[f.id, f]]);
  const patch = (changes: { from: string; to: string }[]) =>
    diskPatches(items, changes).patches![0]!;
  const swap = patch([
    { from: 'C:/art/a.png', to: 'C:/art/b.png' },
    { from: 'C:/art/b.png', to: 'C:/art/a.png' },
  ]);
  expect(JSON.parse(String(swap.metadata!.workingFiles))[0].path).toBe('C:/art/b.png');
  expect(patch([{ from: 'C:/art/a.png', to: 'C:/else/a.png' }]).metadata!.workingFiles).toBe('[]');
  const renamed = patch([{ from: 'C:/art', to: 'C:/design' }]);
  expect(renamed.sourcePath).toBe('C:/design');
  expect(JSON.parse(String(renamed.metadata!.workingFiles))[0].path).toBe('C:/design/a.png');
});
it('requires a fresh preview after changing a rename rule', async () => {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
  const proto = HTMLDialogElement.prototype;
  if (!proto.showModal)
    Object.defineProperty(proto, 'showModal', { value: vi.fn(), configurable: true });
  if (!proto.close) Object.defineProperty(proto, 'close', { value: vi.fn(), configurable: true });
  const invoke = vi
    .fn()
    .mockResolvedValue({ paths: ['C:/test/b.txt'], rows: [{ label: 'a.txt', value: 'b.txt' }] });
  render(
    <FileTools
      state={{} as StateService}
      bridge={{ invoke, isTauri: () => true } as unknown as BridgeService}
      paths={['C:/test/a.txt']}
      className="test"
    />,
  );
  const trigger = screen.getByRole('button', {name:'文件工具'});
  expect(trigger.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(trigger);
  const toolButtons = document.querySelectorAll('.fl-tools nav button');
  expect(toolButtons).toHaveLength(14);
  for (const button of toolButtons) expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(screen.getByText('批量改名'));
  fireEvent.click(screen.getByText('预览变更'));
  expect(await screen.findByText('确认执行 1 项')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('查询或模板'), { target: { value: 'other' } });
  expect(screen.queryByText('确认执行 1 项')).toBeNull();
  expect(invoke.mock.calls[0][1].op).toBe('rename');
});
