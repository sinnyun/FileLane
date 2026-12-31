import { exportSettings, prepareImport } from '@plugins/ui-settings/logic/backup';
import { toolbar, extensions, fileSections, shortcuts } from '../services/filePreferences';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, it, expect } from 'vitest';
import {
  createInitialWorkspaceState,
  loadBrowserWorkspaceState,
  saveBrowserWorkspaceState,
  addTabToPane,
} from '../browser-workspace/logic/store';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  newTabFolders,
  fullPath,
  restoreTabs,
  tabSettings,
  defaultView,
} from '../browser-workspace/logic/tabSettings';
import { FrontendKernel } from '../kernel';
import { TitleBar } from '../shell/TitleBar';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
afterEach(cleanup);

it('keeps an explicit engine selection across startup and ignores standalone registrations', async () => {
  const kernels: FrontendKernel[] = [];
  const start = () => {
    const kernel = new FrontendKernel();
    kernels.push(kernel);
    return kernel.workspace;
  };
  const canvas = { id: 'canvas', label: 'Canvas', component: () => null };
  try {
    const first = start();
    first.registerWorkspace(canvas.id, canvas);
    first.switchTo('fallback');
    const second = start();
    const unregister = second.registerWorkspace(canvas.id, canvas);
    expect(second.getActiveId()).toBe('fallback');
    second.switchTo(canvas.id);
    unregister();
    const third = start();
    third.registerWorkspace('other', { ...canvas, id: 'other' });
    third.registerWorkspace('library', { ...canvas, id: 'library', standalone: true });
    expect(third.getActiveId()).toBe('other');
    third.registerWorkspace(canvas.id, canvas);
    expect(third.getActiveId()).toBe(canvas.id);
  } finally {
    localStorage.clear();
    await Promise.all(kernels.map(kernel => kernel.dispose()));
  }
});

it('updates expanded navigation folders and breadcrumbs, and sends single-pane navigation to the visible tab', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    const ws = createInitialWorkspaceState('D:/Work/Docs');
    saveBrowserWorkspaceState({ ...ws, activePane: 'right' });
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES, () => ({
      drives: [{ name: 'D:', path: 'D:/', kind: 'local' as const, label: 'Data', removable: false }],
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, ({ parentPath, includeHidden }) => {
      const names = parentPath.endsWith('Docs') ? [] : includeHidden ? ['.git', 'Public'] : ['Public'];
      return {
        parentPath, totalCount: names.length, directFolderCount: names.length,
        directFileCount: 0, totalRecursiveCount: names.length,
        entries: names.map(name => ({
          id: parentPath + name, name, path: parentPath.replace(/\/$/, '') + '/' + name,
          kind: 'folder' as const, size: 0, mtimeMs: 0, mimeType: null,
        })),
      };
    });
    render(<BrowserWorkspace kernel={kernel} />);
    const change = (label: string, value: string | boolean) => {
      const field = kernel.ui.getSnapshot().settings.find(s => s.id === 'browser')?.fields?.find(f => f.label === label);
      act(() => {
        if (field?.type === 'select' && typeof value === 'string') field.change(value);
        else if (field?.type === 'toggle' && typeof value === 'boolean') field.change(value);
        else throw new Error(label);
      });
    };
    change('浏览布局', 'single');
    fireEvent.click(await screen.findByRole('button', { name: '展开 D:' }));
    await screen.findByRole('button', { name: '展开 Public' });
    change('显示隐藏文件', true);
    await screen.findByRole('button', { name: '展开 .git' });
    const pane = within(screen.getByTestId('bw-pane-left'));
    fireEvent.click(pane.getByRole('button', { name: '展开 Work 子文件夹' }));
    expect(await pane.findByText('.git')).toBeVisible();
    change('显示隐藏文件', false);
    await screen.findByRole('button', { name: '展开 Public' });
    expect(screen.queryByRole('button', { name: '展开 .git' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Public' }));
    expect(pane.getByRole('tab', { selected: true })).toHaveTextContent('Public');
  } finally {
    cleanup();
    localStorage.clear();
    await kernel.dispose();
  }
});

it('collects live plugin settings beside the title before opening workspaces', async () => {
  const proto = HTMLDialogElement.prototype;
  if (!proto.showModal)
    proto.showModal = function () {
      this.open = true;
    };
  if (!proto.close)
    proto.close = function () {
      this.open = false;
    };
  const kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) kernel.registerPlugin(plugin);
  await kernel.boot({ loadConfig: false });
  try {
    render(
      <>
        <TitleBar kernel={kernel} />
        <BrowserWorkspace kernel={kernel} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    const dialog = screen.getByRole('dialog', { name: '设置' });
    const panel = within(dialog);
    const card = (id: string) =>
      within(dialog.querySelector<HTMLElement>(`[data-section-id="${id}"]`)!);
    const choose = (name: string) => fireEvent.click(panel.getByRole('button', { name }));
    const tab = (name: string) => fireEvent.click(panel.getByRole('tab', { name }));
    const resetCard = (id: string, confirm: boolean) => {
      fireEvent.click(card(id).getByRole('button', { name: '恢复默认值' }));
      fireEvent.click(card(id).getByRole('button', { name: confirm ? '确认恢复' : '取消' }));
    };
    expect(panel.getByTestId('theme-settings-panel')).toBeTruthy();
    expect(panel.getByRole('tab', { name: '界面与启动' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    tab('文件与浏览');
    const hidden = panel.getByLabelText('显示隐藏文件') as HTMLInputElement;
    const initial = hidden.checked;
    fireEvent.click(hidden);
    expect(hidden.checked).toBe(!initial);
    const search = (value: string) =>
      fireEvent.change(panel.getByRole('searchbox'), { target: { value } });
    search('瀑布流');
    expect(card('browser-tabs').getByLabelText('默认视图')).toBeTruthy();
    expect(panel.queryByLabelText('标签显示完整路径')).toBeNull();
    fireEvent.change(panel.getByLabelText('默认视图'), { target: { value: 'masonry' } });
    expect(createInitialWorkspaceState().panes.left.tabs[0]?.viewMode).toBe('masonry');
    search('不存在的配置');
    expect(panel.getByText('未找到匹配的设置')).toBeTruthy();
    choose('清除搜索');
    resetCard('browser-tabs', false);
    expect(defaultView.value).toBe('masonry');
    resetCard('browser-tabs', true);
    expect(defaultView.value).toBe('details');
    expect((panel.getByLabelText('显示隐藏文件') as HTMLInputElement).checked).toBe(!initial);
    const bar = document.querySelector('.fl-bw-commandbar')!;
    expect(bar.textContent).toContain('新建文件夹');
    fireEvent.click(card('file-bar').getByLabelText('新建文件夹'));
    expect(bar.textContent).not.toContain('新建文件夹');
    expect(within(bar as HTMLElement).getByRole('button', { name: '新建文件' })).toBeVisible();
    expect(within(bar as HTMLElement).getByRole('button', { name: '撤销磁盘操作' })).toBeVisible();
    resetCard('file-bar', true);
    expect(toolbar.create.value).toBe(true);
    expect(bar.textContent).toContain('新建文件夹');
    const sections = kernel.ui.getSnapshot().settings;
    const backup = JSON.stringify(exportSettings(sections));
    expect(backup).toContain('ui-theme');
    expect(backup).not.toContain('recents');
    expect(prepareImport(backup, sections).names).toContain('外观');

    tab('项目与画布');
    fireEvent.change(panel.getByLabelText('交互预设'), { target: { value: 'mindmap' } });
    expect(localStorage.getItem('filelane.canvas.profile')).toBe('mindmap');
    expect((panel.getByLabelText('智能布线') as HTMLInputElement).checked).toBe(false);
    fireEvent.change(panel.getByLabelText('缩略图大小', { exact: false }), {
      target: { value: '255' },
    });
    expect(localStorage.getItem('filelane.library.zoom')).toBe('255');

    tab('界面与启动');
    expect(panel.getByTestId('theme-settings-panel')).toBeTruthy();
    await act(async () => {
      await kernel.disablePlugin('ui-theme');
    });
    expect(panel.queryByTestId('theme-settings-panel')).toBeNull();
    expect(dialog.querySelector('[data-section-id="ui-theme"]')).toBeNull();
    choose('关闭设置');
    expect(screen.queryByRole('dialog', { name: '设置' })).toBeNull();
  } finally {
    cleanup();
    await kernel.dispose();
  }
});

it('applies defaults only to new tabs and preserves favorites and recents without session restore', () => {
  try {
    const original = createInitialWorkspaceState('D:/Work');
    original.favorites = [{ path: 'D:/Work', label: 'Work', groupId: null }];
    defaultView.change('grid');
    const next = addTabToPane(original, 'left', 'D:/Other');
    saveBrowserWorkspaceState(next);
    expect(loadBrowserWorkspaceState().panes.left.tabs.map((t) => t.viewMode)).toEqual([
      'details',
      'grid',
    ]);
    restoreTabs.change(false);
    const fresh = loadBrowserWorkspaceState();
    expect(fresh.panes.left.tabs).toHaveLength(1);
    expect(fresh.panes.right.tabs[0]?.path).toBe('');
    expect(fresh.favorites).toEqual(original.favorites);
    expect(fresh.recents).toEqual(original.recents);
  } finally {
    tabSettings.reset?.();
    localStorage.clear();
  }
});

it('opens a folder in a separate tab with the full path when enabled', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  try {
    const state = createInitialWorkspaceState('D:/Work');
    state.layoutMode = 'single';
    saveBrowserWorkspaceState(state);
    const folder = 'D:/Work/Docs';
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, async ({ parentPath }) => {
      const entries =
        parentPath === folder
          ? []
          : [
              {
                id: folder,
                name: 'Docs',
                path: folder,
                kind: 'folder' as const,
                size: 0,
                mtimeMs: 0,
                mimeType: null,
              },
            ];
      return {
        parentPath,
        entries,
        totalCount: entries.length,
        directFolderCount: entries.length,
        directFileCount: 0,
        totalRecursiveCount: entries.length,
      };
    });
    newTabFolders.change(true);
    fullPath.change(true);
    render(<BrowserWorkspace kernel={kernel} />);
    const pane = within(await screen.findByTestId('bw-pane-left'));
    fireEvent.doubleClick(await pane.findByText('Docs'));
    expect(pane.getAllByRole('tab')).toHaveLength(2);
    expect(pane.getByRole('tab', { selected: true })).toHaveTextContent(folder);
    expect(pane.getByRole('tab', { selected: false })).toHaveTextContent('D:/Work');
  } finally {
    cleanup();
    tabSettings.reset?.();
    localStorage.clear();
    await kernel.dispose();
  }
});

it('validates the entire settings backup before changing any preference', () => {
  const snapshot = exportSettings(fileSections);
  const raw = JSON.stringify(snapshot);
  try {
    extensions.change(false);
    shortcuts.refresh.change('off');
    snapshot.data['file-search'] = { 搜索结果上限: '999999' };
    expect(() => prepareImport(JSON.stringify(snapshot), fileSections)).toThrow();
    expect(extensions.value).toBe(false);
    expect(shortcuts.refresh.value).toBe('off');
    expect(() =>
      prepareImport(JSON.stringify({ ...snapshot, version: 20 }), fileSections),
    ).toThrow();
    const pending = prepareImport(raw, fileSections);
    expect(extensions.value).toBe(false);
    pending.apply();
    expect(extensions.value).toBe(true);
    expect(shortcuts.refresh.value).toBe('F5');
  } finally {
    extensions.reset();
    shortcuts.refresh.reset();
  }
});
