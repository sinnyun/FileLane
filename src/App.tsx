import { workspaceIds, workspaceLabels, type WorkspaceId } from '@core/services/workspaceIds';
import { GlobalLayers, WorkspaceScope } from '@core/shell/WorkspaceScope';
import { useExternalDropHost } from '@core/file-tools/externalDrop';
import { FileOperationsScope } from '@core/file-tools/FileOperations';
import { FALLBACK_WORKSPACE_ID } from '@core/services/workspace.service';
import { createElement, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { AppShell, BrowserWorkspace, FrontendKernel } from '@core/index';
import type { BrowserFolderReferenceTarget } from '@core/shell/folderReference';
import { projectTree, projectSidebar, showDevMetrics } from '@core/shell/projectSettings';
import { PluginManagerModal } from '@core/shell/PluginManagerModal';
import { PuzzleIcon } from '@shared/icons';
import { TitleBar } from '@core/shell/TitleBar';
import { StudioWorkspace } from '@core/shell/StudioWorkspace';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';

function createBootedKernel(): FrontendKernel {
  const kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
    kernel.registerPlugin(plugin);
  }
  return kernel;
}

function pluginSettings(kernel: FrontendKernel) {
  return function PluginSettings() {
    return <PluginManagerModal kernel={kernel} open embedded onClose={() => {}} />;
  };
}

export function App() {
  const [kernel] = useState<FrontendKernel>(createBootedKernel);
  useExternalDropHost(kernel);

  useEffect(() => {
    let unregister: (() => void) | undefined;
    function updateLayoutSettings() {
      unregister?.();
      unregister = kernel.ui.registerSettings({
        id: 'project-layout',
        title: '项目布局',
        order: 25,
        fields: [
          projectTree,
          projectSidebar,
          showDevMetrics,
          {
            type: 'select',
            label: '工作区引擎',
            value: kernel.workspace.getActiveId(),
            options: [
              { id: FALLBACK_WORKSPACE_ID, label: '备用列表' },
              ...kernel.workspace
                .listEngines()
                .filter((engine) => !engine.standalone && engine.id !== FALLBACK_WORKSPACE_ID)
                .map(({ id, label }) => ({ id, label })),
            ],
            change: (id) => kernel.workspace.switchTo(id),
          },
        ],
      });
    }
    updateLayoutSettings();
    const unsubscribe = kernel.workspace.subscribe(updateLayoutSettings);
    return () => {
      unsubscribe();
      unregister?.();
    };
  }, [kernel]);
  useEffect(
    () =>
      kernel.ui.registerSettings({
        id: 'plugins',
        title: '内置与独立扩展',
        icon: PuzzleIcon,
        order: 90,
        keywords: ['插件管理', '功能扩展', '仓库', 'GitHub', 'ZIP', '安装', '启用', '更新', '卸载', '检查器', '后台任务', '文件工具', '缩略图'],
        component: pluginSettings(kernel),
      }),
    [kernel],
  );

  const LibraryWorkspace = useSyncExternalStore(
    (cb) => kernel.workspace.subscribe(cb),
    () => kernel.workspace.listEngines().find((e) => e.id === 'workspace-library')?.component,
  );
  const ArchiveWorkspace = useSyncExternalStore(
    (cb) => kernel.workspace.subscribe(cb),
    () => kernel.workspace.listEngines().find((e) => e.id === 'feature-public-archive')?.component,
  );
  const [browserSearchHost, setBrowserSearchHost] = useState<HTMLDivElement | null>(null);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('browse');
  const [folderReferenceTarget, setFolderReferenceTarget] =
    useState<BrowserFolderReferenceTarget | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<WorkspaceId>>(() => new Set(['browse']));
  const [browseRequest, setBrowseRequest] = useState<{
    path: string;
    nonce: number;
    newTab?: boolean;
  } | null>(null);
  const [pendingProjectPath, setPendingProjectPath] = useState<{
    path: string;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    void kernel.boot({ loadConfig: true });
    return () => {
      void kernel.dispose();
    };
  }, [kernel]);

  const switchWorkspace = useCallback((next: WorkspaceId) => {
    setActiveWorkspace(next);
    setVisited((prev) => (prev.has(next) ? prev : new Set([...prev, next])));
  }, []);

  const handleOpenInBrowse = useCallback(
    (path?: string, newTab = false) => {
      if (path) {
        setBrowseRequest({ path, newTab, nonce: Date.now() });
      }
      switchWorkspace('browse');
    },
    [switchWorkspace],
  );

  const handlePromoteToProject = useCallback(
    (path: string) => {
      setPendingProjectPath({ path, nonce: Date.now() });
      switchWorkspace('project');
    },
    [switchWorkspace],
  );

  useEffect(() => {
    const offBrowse = kernel.ctx.on('nav:open-browse', ({ path, newTab }) => {
      handleOpenInBrowse(path, Boolean(newTab));
    });
    const offProject = kernel.ctx.on('nav:open-project', ({ path }) => {
      handlePromoteToProject(path);
    });
    const disposers = [
      kernel.ui.registerCommand({
        id: 'workspace.switch-browse',
        label: '切换到浏览工作空间',
        matches: (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '1',
        execute: () => switchWorkspace('browse'),
      }),
      kernel.ui.registerCommand({
        id: 'workspace.switch-project',
        label: '切换到项目工作空间',
        matches: (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '2',
        execute: () => switchWorkspace('project'),
      }),
      kernel.ui.registerCommand({
        id: 'workspace.switch-library',
        label: '切换到项目库工作空间',
        matches: (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '3',
        execute: () => switchWorkspace('library'),
      }),
      kernel.ui.registerCommand({
        id: 'workspace.switch-archive',
        label: '切换到资产库工作空间',
        matches: (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '4',
        execute: () => switchWorkspace('archive'),
      }),
      kernel.ui.registerCommand({
        id: 'workspace.switch-studio',
        label: '切换到工作室工作空间',
        matches: (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '5',
        execute: () => switchWorkspace('studio'),
      }),
    ];
    return () => {
      offBrowse();
      offProject();
      for (const dispose of disposers) dispose();
    };
  }, [kernel, handleOpenInBrowse, handlePromoteToProject, switchWorkspace]);

  const views: Record<WorkspaceId, React.ReactNode> = {
    browse: (
      <BrowserWorkspace
        kernel={kernel}
        searchHost={activeWorkspace === 'browse' ? browserSearchHost : null}
        externalPathRequest={browseRequest}
        onPromoteToProject={handlePromoteToProject}
        folderReferenceTarget={folderReferenceTarget}
      />
    ),
    project: (
      <AppShell
        kernel={kernel}
        defaultProjectHome
        hideTitleBar
        embedded
        pendingProjectPath={pendingProjectPath}
        onOpenBrowsePath={handleOpenInBrowse}
        onFolderReferenceTarget={setFolderReferenceTarget}
      />
    ),
    library: LibraryWorkspace ? (
      createElement(LibraryWorkspace, { ctx: kernel.ctx, searchHost: activeWorkspace === 'library' ? browserSearchHost : null })
    ) : (
      <p>请在插件管理中启用项目库。</p>
    ),
    archive: ArchiveWorkspace ? (
      createElement(ArchiveWorkspace, { ctx: kernel.ctx, searchHost: activeWorkspace === 'archive' ? browserSearchHost : null })
    ) : (
      <p>请在插件管理中启用资产库。</p>
    ),
    studio: <StudioWorkspace kernel={kernel} onOpenProject={() => switchWorkspace('project')} />,
  };
  return (
    <FileOperationsScope kernel={kernel} showFloatingShelfTrigger={activeWorkspace !== 'browse'}>
      <div className="fl-main-window">
        <TitleBar
          kernel={kernel}
          searchHostRef={setBrowserSearchHost}
          active={workspaceLabels[activeWorkspace]}
          onChange={(name) => {
            const id = workspaceIds.find((key) => workspaceLabels[key] === name);
            if (id) switchWorkspace(id);
          }}
        />
        {workspaceIds.map(
          (id) =>
            visited.has(id) && (
              <WorkspaceScope
                key={id}
                kernel={kernel}
                workspace={id}
                active={id === activeWorkspace}
              >
                {views[id]}
              </WorkspaceScope>
            ),
        )}
      </div>
      <GlobalLayers kernel={kernel} />
    </FileOperationsScope>
  );
}
export default App;
