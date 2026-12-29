import { FileOperationsScope } from '@core/file-tools/FileOperations';
import { FALLBACK_WORKSPACE_ID } from '@core/services/workspace.service';
import { createElement, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { AppShell, BrowserWorkspace, FrontendKernel } from '@core/index';
import type { BrowserFolderReferenceTarget } from '@core/shell/folderReference';
import { projectTree, projectSidebar } from '@core/shell/projectSettings';
import { PluginManagerModal } from '@core/shell/PluginManagerModal';
import { TitleBar } from '@core/shell/TitleBar';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';

type ActiveWorkspace = 'browse' | 'project' | 'library';

function createBootedKernel(): FrontendKernel {
  const kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
    kernel.registerPlugin(plugin);
  }
  return kernel;
}

function pluginSettings(kernel:FrontendKernel) {
  return function PluginSettings() {
    return <PluginManagerModal kernel={kernel} open embedded onClose={()=>{}} />;
  };
}

export function App() {
  const [kernel] = useState<FrontendKernel>(createBootedKernel);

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
          {
            type: 'select',
            label: '工作区引擎',
            value: kernel.workspace.getActiveId(),
            options: [
              { id: FALLBACK_WORKSPACE_ID, label: '备用列表' },
              ...kernel.workspace.listEngines()
                .filter(engine => !engine.standalone && engine.id !== FALLBACK_WORKSPACE_ID)
                .map(({ id, label }) => ({ id, label })),
            ],
            change: id => kernel.workspace.switchTo(id),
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
        title: '插件管理',
        order: 90,
        component: pluginSettings(kernel),
      }),
    [kernel],
  );

  const LibraryWorkspace = useSyncExternalStore(
    (cb) => kernel.workspace.subscribe(cb),
    () => kernel.workspace.listEngines().find((e) => e.id === 'workspace-library')?.component,
  );
  const [activeWorkspace, setActiveWorkspace] = useState<ActiveWorkspace>('browse');
  const [folderReferenceTarget,setFolderReferenceTarget]=useState<BrowserFolderReferenceTarget|null>(null);
  const [visited, setVisited] = useState({ project: false, library: false });
  const [browseRequest, setBrowseRequest] = useState<{ path: string; nonce: number; newTab?: boolean } | null>(null);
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

  const switchWorkspace = useCallback((next: ActiveWorkspace) => {
    setActiveWorkspace(next);
    if (next === 'project') {
      setVisited((prev) => (prev.project ? prev : { ...prev, project: true }));
    } else if (next === 'library') {
      setVisited((prev) => (prev.library ? prev : { ...prev, library: true }));
    }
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

  const activeTitle =
    activeWorkspace === 'browse' ? '浏览' : activeWorkspace === 'project' ? '项目' : '项目库';

  return (
    <FileOperationsScope kernel={kernel}>
      <div className="fl-main-window">
        <TitleBar
          kernel={kernel}
          active={activeTitle}
          onChange={(name) => {
            switchWorkspace(name === '浏览' ? 'browse' : name === '项目' ? 'project' : 'library');
          }}
        />
        <div hidden={activeWorkspace !== 'browse'} style={{ minHeight: 0, height: '100%' }}>
          <BrowserWorkspace
            kernel={kernel}
            externalPathRequest={browseRequest}
            onPromoteToProject={handlePromoteToProject}
            folderReferenceTarget={folderReferenceTarget}
          />
        </div>
        {visited.project && (
          <div hidden={activeWorkspace !== 'project'} style={{ minHeight: 0, height: '100%' }}>
            <AppShell
              kernel={kernel}
              defaultProjectHome
              hideTitleBar
              pendingProjectPath={pendingProjectPath}
              onOpenBrowsePath={handleOpenInBrowse}
              onFolderReferenceTarget={setFolderReferenceTarget}
            />
          </div>
        )}
        {visited.library && (
          <div hidden={activeWorkspace !== 'library'} style={{ minHeight: 0 }}>
            {LibraryWorkspace ? (
              createElement(LibraryWorkspace, { ctx: kernel.ctx })
            ) : (
              <p>请在插件管理中启用项目库。</p>
            )}
          </div>
        )}
      </div>
    </FileOperationsScope>
  );
}

export default App;
