import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { searchLimit } from '../services/filePreferences';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_COMMANDS } from '@shared/protocol';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import {
  createInitialWorkspaceState,
  navigatePaneTab,
  saveBrowserWorkspaceState,
} from '../browser-workspace/logic/store';
import { FrontendKernel } from '../kernel/kernel';
import { makeProjectRecord, saveProjects } from '../shell/projectStore';

const leftPath = 'D:/Left';
const rightPath = 'D:/Right';
let kernel: FrontendKernel;
let titleSlot: HTMLDivElement;
afterEach(async () => {
  cleanup();
  searchLimit.reset();
  titleSlot?.remove();
  localStorage.clear();
  await kernel?.dispose();
});

async function mount() {
  kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  const ws = navigatePaneTab(createInitialWorkspaceState(leftPath), 'right', rightPath);
  saveBrowserWorkspaceState({
    ...ws,
    layoutMode: 'dual',
    activePane: 'left',
    previewOpen: false,
    sidebarOpen: false,
  });
  saveProjects([makeProjectRecord(leftPath, 'Left project')]);
  const entry = (root: string, name: string) => ({
    id: root + '/' + name,
    path: root + '/' + name,
    name,
    kind: 'file' as const,
    size: 0,
    mtimeMs: 0,
    mimeType: null,
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, ({ parentPath }) => ({
    parentPath,
    entries: ['a.txt', 'b.txt'].map((name) => entry(parentPath, name)),
    totalCount: 2,
    directFolderCount: 0,
    directFileCount: 2,
    totalRecursiveCount: 2,
  }));
  const recursive = vi.fn(async () => ({
    entries: [entry(leftPath + '/child', 'nested.txt')],
    hasMore: false,
    fallback: false,
    elapsedMs: 0,
  }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WINDOWS_SEARCH, recursive);
  const onProject = vi.fn();
  const host = (titleSlot = document.createElement('div'));
  document.body.append(host);
  const ui = render(
    <BrowserWorkspace kernel={kernel} searchHost={host} onPromoteToProject={onProject} />,
  );
  return { ...ui, host, recursive, onProject };
}

it('hosts one search at the title slot, following independent pane queries and keyboard focus', async () => {
  const { host } = await mount();
  const left = screen.getByTestId('bw-pane-left'),
    right = screen.getByTestId('bw-pane-right');
  await within(left).findByText('b.txt');
  await within(right).findByText('a.txt');
  const search = () => within(host).getByRole('searchbox');
  expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  fireEvent.change(search(), { target: { value: 'a.txt' } });
  expect(within(left).queryByText('b.txt')).toBeNull();
  expect(within(right).getByText('b.txt')).toBeVisible();
  fireEvent.mouseDown(right);
  expect(search()).toHaveAccessibleName('搜索右窗格');
  expect(search()).toHaveValue('');
  fireEvent.change(search(), { target: { value: 'b.txt' } });
  expect(within(right).queryByText('a.txt')).toBeNull();
  fireEvent.mouseDown(left);
  expect(search()).toHaveValue('a.txt');
  fireEvent.click(within(left).getByRole('button', { name: '新建标签页' }));
  expect(search()).toHaveValue('');
  fireEvent.change(search(), { target: { value: 'b.txt' } });
  fireEvent.click(within(left).getAllByRole('tab')[0]);
  expect(search()).toHaveValue('a.txt');
  fireEvent.keyDown(left, { key: 'f', ctrlKey: true });
  expect(search()).toHaveFocus();
  fireEvent.keyDown(search(), { key: 'l', ctrlKey: true });
  expect(left.querySelector('.fl-fb-addr-input')).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'f', ctrlKey: true });
  expect(search()).toHaveFocus();
  fireEvent.keyDown(search(), { key: 'Escape' });
  expect(search()).toHaveValue('');
  expect(within(left).getByText('b.txt')).toBeVisible();
});

it('keeps project, sort, view and recursive actions beside the right copy-path control', async () => {
  const { host, recursive, onProject } = await mount();
  const left = screen.getByTestId('bw-pane-left'),
    right = screen.getByTestId('bw-pane-right');
  const address = within(left).getByTestId('fb-address-bar');
  const copy = within(address).getByRole('button', { name: '复制路径' });
  const project = within(address).getByRole('button', { name: '在项目画布中打开' });
  expect(copy.nextElementSibling?.firstElementChild).toBe(project);
  expect(within(right).queryByRole('button', { name: '在项目画布中打开' })).toBeNull();
  expect(left.querySelector(':scope .fl-fb-root > .fl-fb-toolbar')).toBeNull();
  expect(address.querySelector('summary[aria-label^="排序，"] svg')).not.toBeNull();
  expect(address.querySelector('summary[aria-label^="分组，"] svg')).not.toBeNull();
  expect(address.querySelector('summary[aria-label^="视图模式"] svg')).not.toBeNull();
  fireEvent.click(project);
  expect(onProject).toHaveBeenCalledWith(leftPath);
  fireEvent.click(within(address).getByRole('button', { name: '当前层' }));
  fireEvent.change(within(host).getByRole('searchbox'), { target: { value: 'nested' } });
  await waitFor(() =>
    expect(recursive).toHaveBeenCalledWith(
      expect.objectContaining({ rootPath: leftPath, query: 'nested', limit: 100 }),
    ),
  );
  expect(await within(left).findByText('nested.txt')).toBeVisible();
  act(() => searchLimit.change('250'));
  await waitFor(() => expect(recursive).toHaveBeenLastCalledWith(
    expect.objectContaining({ rootPath: leftPath, query: 'nested', limit: 250 }),
  ));
  const hidden = kernel.ui.getSnapshot().settings.find(s => s.id === 'browser')?.fields
    ?.find(f => f.label === '显示隐藏文件');
  if (hidden?.type !== 'toggle') throw new Error('missing visibility setting');
  act(() => hidden.change(true));
  await waitFor(() => expect(recursive).toHaveBeenLastCalledWith(
    expect.objectContaining({ rootPath: leftPath, query: 'nested', limit: 250, includeHidden: true }),
  ));
  expect(within(right).getByRole('button', { name: '当前层' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

it('Miller filters only the active column, and switching layout restores the pane query', async () => {
  const { host } = await mount();
  fireEvent.change(within(host).getByRole('searchbox'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: '分栏列' }));
  const search = within(host).getByRole('searchbox', { name: '搜索当前列' });
  const miller = screen.getByTestId('bw-miller-columns');
  expect(miller.querySelector('input[type="search"]')).toBeNull();
  const last = miller.querySelector('.fl-bw-column.is-active') as HTMLElement;
  await within(last).findByText('b.txt');
  fireEvent.change(search, { target: { value: 'a.txt' } });
  expect(within(last).getByText('a.txt')).toBeVisible();
  expect(within(last).queryByText('b.txt')).toBeNull();
  const ancestor = miller.querySelector('.fl-bw-column:not(.is-active)') as HTMLElement;
  expect(await within(ancestor).findByText('b.txt')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '双栏' }));
  expect(within(host).getByRole('searchbox')).toHaveValue('b');
});

it('keeps both independent address rows mounted while the active pane changes selection-specific commands', async () => {
  await mount();
  const left = screen.getByTestId('bw-pane-left');
  const right = screen.getByTestId('bw-pane-right');
  const toolbar = screen.getByTestId('browser-workspace').querySelector('.fl-bw-commandbar')!;
  const leftAddress = within(left).getByTestId('fb-address-bar');
  const rightAddress = within(right).getByTestId('fb-address-bar');
  expect(toolbar.querySelector(':scope > .fl-bw-main-command-group')).not.toBeNull();
  expect(toolbar.querySelector(':scope > .fl-toolbar-trailing .fl-bw-end-actions')).not.toBeNull();
  const rightFile = await within(right).findByText('a.txt');
  fireEvent.mouseDown(rightFile);
  fireEvent.click(rightFile);
  expect(screen.getByRole('group', { name: '编辑文件' })).toBeVisible();
  const leftSort = leftAddress.querySelector('summary[aria-label^="排序，"]')!;
  fireEvent.mouseDown(leftSort);
  expect(screen.queryByRole('group', { name: '编辑文件' })).toBeNull();
  expect(within(left).getByTestId('fb-address-bar')).toBe(leftAddress);
  expect(within(right).getByTestId('fb-address-bar')).toBe(rightAddress);
  fireEvent.click(leftSort);
  expect(leftSort.parentElement).toHaveAttribute('open');
});
