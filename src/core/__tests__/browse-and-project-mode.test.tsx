import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Viewport } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { FrontendKernel } from '../kernel';
import { AppShell } from '../shell/AppShell';
import { BrowseAddressBar } from '../shell/BrowseAddressBar';
import { ProjectHomeView } from '../shell/ProjectHomeView';
import { ProjectManagerModal } from '../shell/ProjectManagerModal';
import {
  BROWSE_NODE_ID,
  PROJECTS_STORAGE_KEY,
  createBrowseWorkspaceDocument,
  createProjectRootDocument,
  getParentPath,
  joinProjectWorkspaceFile,
  makeProjectRecord,
  sortProjects,
  splitPathBreadcrumbs,
} from '../shell/projectStore';

const VIEWPORT: Viewport = {
  x: 0,
  y: 0,
  zoom: 1,
  width: 1280,
  height: 720,
  bounds: { minX: 0, minY: 0, maxX: 1280, maxY: 720 },
};

describe('projectStore helpers', () => {
  it('handles parent paths and breadcrumbs for Windows and POSIX paths', () => {
    expect(getParentPath('C:\\Users\\Demo\\Docs')).toBe('C:\\Users\\Demo');
    expect(getParentPath('C:\\Users')).toBe('C:\\');
    expect(getParentPath('C:\\')).toBeNull();
    expect(getParentPath('/a/b/c')).toBe('/a/b');
    expect(getParentPath('/a')).toBe('/');
    expect(getParentPath('/')).toBeNull();

    expect(splitPathBreadcrumbs('C:\\Users\\Demo')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'Demo', path: 'C:\\Users\\Demo' },
    ]);
    expect(splitPathBreadcrumbs('/projects/demo')).toEqual([
      { label: '/', path: '/' },
      { label: 'projects', path: '/projects' },
      { label: 'demo', path: '/projects/demo' },
    ]);
  });

  it('builds 1:1 browse docs and per-project workspace paths', () => {
    const docA = createBrowseWorkspaceDocument('D:\\Photos', VIEWPORT);
    const docB = createBrowseWorkspaceDocument('D:\\Videos', VIEWPORT);
    expect(docA.items).toHaveLength(1);
    expect(docB.items).toHaveLength(1);
    expect(docA.items[0]!.id).toBe(BROWSE_NODE_ID);
    expect(docB.items[0]!.id).toBe(BROWSE_NODE_ID);
    expect(docA.items[0]!.metadata.browseModeView).toBe(true);

    expect(joinProjectWorkspaceFile('D:\\Work\\App')).toBe('D:\\Work\\App\\.filelane\\project.json');
    expect(joinProjectWorkspaceFile('/home/user/app')).toBe('/home/user/app/.filelane/project.json');

    const proj = makeProjectRecord('D:\\Work\\App', 'My App');
    const projDoc = createProjectRootDocument(proj, VIEWPORT);
    expect(projDoc.name).toBe('My App');
    expect(projDoc.items[0]!.metadata.isProjectRoot).toBe(true);
  });

  it('sorts pinned projects before recent projects', () => {
    const p1 = { ...makeProjectRecord('D:\\A', 'A'), lastOpenedAt: '2026-12-01T00:00:00Z', pinned: false };
    const p2 = { ...makeProjectRecord('D:\\B', 'B'), lastOpenedAt: '2026-11-01T00:00:00Z', pinned: true };
    const p3 = { ...makeProjectRecord('D:\\C', 'C'), lastOpenedAt: '2026-12-10T00:00:00Z', pinned: false };
    expect(sortProjects([p1, p2, p3]).map((p) => p.name)).toEqual(['B', 'C', 'A']);
  });
});

describe('BrowseAddressBar', () => {
  afterEach(() => {
    cleanup();
  });

  it('navigates breadcrumbs, back/up buttons, and promotes to project', () => {
    const onGoBack = vi.fn();
    const onGoUp = vi.fn();
    const onNavigatePath = vi.fn();
    const onPromoteToProject = vi.fn();

    render(
      <BrowseAddressBar
        mode="browse"
        currentPath={'D:\\Work\\Design'}
        canGoBack={true}
        canGoForward={false}
        onGoBack={onGoBack}
        onGoForward={vi.fn()}
        onGoUp={onGoUp}
        onRefresh={vi.fn()}
        onNavigatePath={onNavigatePath}
        onPromoteToProject={onPromoteToProject}
        activeProject={null}
        projectSaveState="idle"
        onOpenProjectManager={vi.fn()}
        onSaveProject={vi.fn()}
        onBrowseProjectRoot={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByLabelText('返回上一页'));
    expect(onGoBack).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('上级文件夹'));
    expect(onGoUp).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Work'));
    expect(onNavigatePath).toHaveBeenCalledWith('D:\\Work');

    fireEvent.click(screen.getByText('设为项目'));
    expect(onPromoteToProject).toHaveBeenCalledWith('D:\\Work\\Design');
  });

  it('renders project status bar in project mode', () => {
    const project = makeProjectRecord('D:\\Work\\Brand', '品牌项目');
    const onSaveProject = vi.fn();
    const onBrowseProjectRoot = vi.fn();

    render(
      <BrowseAddressBar
        mode="project"
        currentPath={null}
        canGoBack={false}
        canGoForward={false}
        onGoBack={vi.fn()}
        onGoForward={vi.fn()}
        onGoUp={vi.fn()}
        onRefresh={vi.fn()}
        onNavigatePath={vi.fn()}
        onPromoteToProject={vi.fn()}
        activeProject={project}
        projectSaveState="saved"
        onOpenProjectManager={vi.fn()}
        onSaveProject={onSaveProject}
        onBrowseProjectRoot={onBrowseProjectRoot}
      />,
    );

    expect(screen.getByText('品牌项目')).toBeInTheDocument();
    expect(screen.getByText('已保存至项目')).toBeInTheDocument();
    fireEvent.click(screen.getByText('保存'));
    expect(onSaveProject).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('浏览'));
    expect(onBrowseProjectRoot).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectManagerModal', () => {
  afterEach(() => {
    cleanup();
  });

  it('supports opening, renaming, pinning, and promoting current folder', () => {
    const project = makeProjectRecord('D:\\Work\\Alpha', 'Alpha');
    const onOpenProject = vi.fn();
    const onRenameProject = vi.fn();
    const onTogglePinProject = vi.fn();
    const onPromoteCurrentBrowse = vi.fn();

    render(
      <ProjectManagerModal
        open={true}
        projects={[project]}
        activeProjectId={null}
        currentBrowsePath={'D:\\Work\\Beta'}
        onClose={vi.fn()}
        onOpenProject={onOpenProject}
        onCreateFromPicker={vi.fn()}
        onPromoteCurrentBrowse={onPromoteCurrentBrowse}
        onRenameProject={onRenameProject}
        onTogglePinProject={onTogglePinProject}
        onRemoveProject={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText('将当前浏览目录设为项目'));
    expect(onPromoteCurrentBrowse).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('置顶项目'));
    expect(onTogglePinProject).toHaveBeenCalledWith(project.id);

    fireEvent.click(screen.getByLabelText('重命名 Alpha'));
    const input = screen.getByDisplayValue('Alpha');
    fireEvent.change(input, { target: { value: 'Alpha v2' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRenameProject).toHaveBeenCalledWith(project.id, 'Alpha v2');

    fireEvent.click(screen.getByText('打开'));
    expect(onOpenProject).toHaveBeenCalledWith(project.id);
  });
});

describe('ProjectHomeView', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders project cards and opens a project on click', () => {
    const projA = makeProjectRecord('D:\\Projects\\Brand', '品牌设计');
    const projB = makeProjectRecord('D:\\Projects\\Video', '视频包装');
    const onOpenProject = vi.fn();
    const onCreateFromPicker = vi.fn();

    render(
      <ProjectHomeView
        projects={[projA, projB]}
        openProjectIds={new Set([projA.id])}
        currentBrowsePath={'D:\\Temp'}
        onOpenProject={onOpenProject}
        onCreateFromPicker={onCreateFromPicker}
        onPromoteCurrentBrowse={vi.fn()}
        onRenameProject={vi.fn()}
        onTogglePinProject={vi.fn()}
        onRemoveProject={vi.fn()}
      />,
    );

    expect(screen.getByText('项目主页')).toBeInTheDocument();
    expect(screen.getByText('品牌设计')).toBeInTheDocument();
    expect(screen.getByText('已打开')).toBeInTheDocument();

    fireEvent.click(screen.getByText('视频包装'));
    expect(onOpenProject).toHaveBeenCalledWith(projB.id);

    fireEvent.click(screen.getByText('新建 / 打开项目'));
    expect(onCreateFromPicker).toHaveBeenCalledTimes(1);
  });

  it('generates distinct deterministic IDs for Chinese/Unicode project paths on the same drive', () => {
    const a = makeProjectRecord('D:\\桌面文件夹\\测试');
    const b = makeProjectRecord('D:\\桌面文件夹\\新项目');
    const aAgain = makeProjectRecord('d:/桌面文件夹/测试/');
    expect(a.id).not.toBe(b.id);
    expect(a.id).toBe(aAgain.id);
  });

  it('adds multiple Chinese projects on the same drive and switches between them in AppShell', async () => {
    localStorage.removeItem(PROJECTS_STORAGE_KEY);
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const pickedPaths = ['D:\\桌面文件夹\\测试', 'D:\\桌面文件夹\\新项目'];
    let pickIndex = 0;
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_PICK_DIRECTORY, async () => ({
      path: pickedPaths[pickIndex++] ?? null,
    }));

    try {
      render(<AppShell kernel={kernel} />);

      // Switch to Project Mode (shows Project Home).
      fireEvent.click(screen.getByRole('button', { name: /项目模式/ }));
      expect(await screen.findByTestId('project-home-view')).toBeInTheDocument();

      // Add first Chinese project on D:.
      fireEvent.click(screen.getByRole('button', { name: /新建 \/ 打开项目/ }));
      await waitFor(() => {
        expect(kernel.state.getState().rootPath).toBe('D:\\桌面文件夹\\测试');
      });

      // Return to Project Home and add second Chinese project on D:.
      fireEvent.click(screen.getByRole('tab', { name: /项目主页/ }));
      expect(await screen.findByTestId('project-home-view')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /新建 \/ 打开项目/ }));
      await waitFor(() => {
        expect(kernel.state.getState().rootPath).toBe('D:\\桌面文件夹\\新项目');
      });

      // Both projects exist and have their own tabs.
      expect(screen.getByRole('button', { name: '项目 (2)' })).toBeInTheDocument();
      const tabA = screen.getByRole('tab', { name: /测试/ });
      const tabB = screen.getByRole('tab', { name: /新项目/ });
      expect(tabB).toHaveAttribute('aria-selected', 'true');

      // Switch back to first project tab.
      fireEvent.click(tabA);
      await waitFor(() => {
        expect(kernel.state.getState().rootPath).toBe('D:\\桌面文件夹\\测试');
      });
      expect(tabA).toHaveAttribute('aria-selected', 'true');

      // Switch back to second project tab.
      fireEvent.click(tabB);
      await waitFor(() => {
        expect(kernel.state.getState().rootPath).toBe('D:\\桌面文件夹\\新项目');
      });
      expect(tabB).toHaveAttribute('aria-selected', 'true');
    } finally {
      cleanup();
      await kernel.dispose();
      localStorage.removeItem(PROJECTS_STORAGE_KEY);
    }
  });
});
