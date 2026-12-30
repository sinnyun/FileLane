import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserPreviewPanel, type BrowserPreviewPanelProps } from '../browser-workspace/components/BrowserPreviewPanel';
import { FileBrowserView, type FileBrowserItem } from '../file-browser';
import { FrontendKernel } from '../kernel/kernel';
import { addToShelf, clearShelf, getShelfItems, setShelfOpen, toggleShelfOpen } from '../file-tools/shelf';
import { FileOperationsScope } from '../file-tools/FileOperations';

const directory = 'D:/Panel-test';
const file: FileBrowserItem = { id: 'a', name: 'report.pdf', path: directory + '/report.pdf', category: 'document', ext: 'pdf', size: 128, mtimeMs: 1, isDir: false };
const folder: FileBrowserItem = { id: 'b', name: 'Assets', path: directory + '/Assets', category: 'folder', ext: '', size: 0, mtimeMs: 1, isDir: true };
afterEach(() => { cleanup(); clearShelf(); setShelfOpen(false); localStorage.clear(); });

function props(): BrowserPreviewPanelProps {
  const kernel = new FrontendKernel();
  return {
    ctx: kernel.ctx, bridge: kernel.bridge, currentPath: directory, selectedItems: [file],
    folderSummary: { folders: 1, files: 1, totalBytes: 128 }, isDualMode: true,
    onQuickLook: vi.fn(), onOpenItem: vi.fn(), onRevealPath: vi.fn(), onCopyPath: vi.fn(),
    onRenameItem: vi.fn(), onDeleteItems: vi.fn(), onCopyItems: vi.fn(), onCutItems: vi.fn(),
    onTransferToOpposite: vi.fn(), onPromoteToProject: vi.fn(),
  };
}

describe('browse preview action footer', () => {
  it('keeps the single-file actions at the bottom, outside the independently scrollable preview', () => {
    const p = props();
    const ui = render(<BrowserPreviewPanel {...p} />);
    const panel = ui.getByRole('complementary', { name: '预览与属性' });
    const footer = within(panel).getByRole('group', { name: '文件操作' });
    expect(footer).toBe(panel.lastElementChild);
    expect(footer.previousElementSibling?.classList.contains('fl-bw-preview-body')).toBe(true);
    expect(footer.contains(ui.getByRole('button', { name: '复制路径' }))).toBe(false);
    const btn = (name: string) => within(footer).getByRole('button', { name });
    expect(within(footer).getAllByRole('button').map(b => b.textContent?.trim())).toEqual(
      ['快速预览', '默认打开', '系统定位', '重命名', '复制', '剪切', '加入收集篮', '复制到对侧', '移动到对侧', '删除'],
    );
    for (const name of ['快速预览','默认打开','系统定位','重命名','复制','剪切','加入收集篮','复制到对侧','移动到对侧','删除']) {
      expect(btn(name).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      fireEvent.click(btn(name));
    }
    expect(p.onQuickLook).toHaveBeenCalledWith(file);
    expect(p.onOpenItem).toHaveBeenCalledWith(file);
    expect(p.onRevealPath).toHaveBeenCalledWith(file.path);
    expect(p.onRenameItem).toHaveBeenCalledWith(file);
    expect(p.onCopyItems).toHaveBeenCalledWith([file]);
    expect(p.onCutItems).toHaveBeenCalledWith([file]);
    expect(getShelfItems().map(x => x.path)).toEqual([file.path]);
    expect(p.onTransferToOpposite).toHaveBeenCalledWith([file], 'copy');
    expect(p.onTransferToOpposite).toHaveBeenCalledWith([file], 'move');
    expect(p.onDeleteItems).toHaveBeenCalledWith([file]);
  });

  it('retains folder, multi-selection, current directory and empty states without orphan buttons', () => {
    const p = props();
    const ui = render(<BrowserPreviewPanel {...p} selectedItems={[folder]} />);
    const buttons = () => within(ui.getByRole('group', { name: '文件操作' }));
    fireEvent.click(buttons().getByRole('button', { name: '设为项目' }));
    expect(p.onPromoteToProject).toHaveBeenCalledWith(folder.path);
    expect(buttons().queryByRole('button', { name: '快速预览' })).toBeNull();

    ui.rerender(<BrowserPreviewPanel {...p} selectedItems={[file,folder]} isDualMode={false} />);
    expect(buttons().queryByRole('button', { name: '复制到对侧' })).toBeNull();
    fireEvent.click(buttons().getByRole('button', { name: '批量删除' }));
    expect(p.onDeleteItems).toHaveBeenCalledWith([file,folder]);

    ui.rerender(<BrowserPreviewPanel {...p} selectedItems={[]} matchedProject={{ rootPath: directory, name: 'Test' }} />);
    fireEvent.click(buttons().getByRole('button', { name: '在项目画布中打开' }));
    expect(p.onPromoteToProject).toHaveBeenCalledWith(directory);
    fireEvent.click(buttons().getByRole('button', { name: '在资源管理器中打开' }));
    expect(p.onRevealPath).toHaveBeenCalledWith(directory);

    ui.rerender(<BrowserPreviewPanel {...p} selectedItems={[]} currentPath="" />);
    expect(ui.queryByRole('group', { name: '文件操作' })).toBeNull();
  });
});

describe('browse group divider', () => {
  it.each(['grid', 'list', 'details', 'masonry', 'justified'] as const)('keeps %s group rules separate from the hit target and never splits ungrouped items', viewMode => {
    const items = [file,folder];
    const ui = render(<FileBrowserView items={items} viewMode={viewMode} groupBy="type" />);
    const rules = ui.container.querySelectorAll('.fl-fb-group-title-row');
    expect(rules).toHaveLength(2);
    const button = rules[0].querySelector('button')!;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(rules[0]);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(rules[1].querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
    ui.rerender(<FileBrowserView items={items} viewMode={viewMode} groupBy="none" />);
    expect(ui.container.querySelectorAll('.fl-fb-group-title-row')).toHaveLength(0);
  });
});

describe('shared shelf placement', () => {
  it('does not duplicate the browse shelf toolbar over preview actions, while other workspaces retain the floating trigger', () => {
    const kernel = new FrontendKernel();
    addToShelf([{ path: file.path, name: file.name, isDir: false, source: 'browse' }]);
    const layout = (browse: boolean) => (
      <FileOperationsScope kernel={kernel} showFloatingShelfTrigger={!browse}>
        <button type="button" onClick={toggleShelfOpen}>顶部收集篮</button>
      </FileOperationsScope>
    );
    const ui = render(layout(true));
    expect(ui.queryByRole('button', { name: '收集篮 · 1' })).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: '顶部收集篮' }));
    const drawer = ui.getByRole('dialog', { name: '临时文件收集篮' });
    expect(drawer.textContent).toContain(file.name);
    expect(drawer).toHaveAttribute('data-floating-panel-id','shelf');
    expect(drawer.querySelector('[data-floating-panel-resize=se]')).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭收集篮' }));
    expect(ui.queryByRole('dialog', { name: '临时文件收集篮' })).toBeNull();

    ui.rerender(layout(false));
    fireEvent.click(ui.getByRole('button', { name: '收集篮 · 1' }));
    expect(ui.getByRole('dialog', { name: '临时文件收集篮' })).toHaveAttribute('data-floating-panel-id','shelf');
    expect(getShelfItems()[0]?.path).toBe(file.path);
    ui.rerender(layout(true));
    expect(ui.queryByRole('button', { name: '收集篮 · 1' })).toBeNull();
    expect(ui.getByRole('dialog', { name: '临时文件收集篮' })).toHaveAttribute('data-floating-panel-id','shelf');
    fireEvent.click(ui.getByRole('button', { name: '关闭收集篮' }));
  });
});
