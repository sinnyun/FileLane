import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { AppShell, BrowserWorkspace, FrontendKernel } from '@core/index';
import { projectTree, projectSidebar } from '@core/shell/projectSettings';
import { PluginManagerModal } from '@core/shell/PluginManagerModal';
import { TitleBar } from '@core/shell/TitleBar';
import { LibraryWorkspace } from '@plugins/workspace-library';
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

  useEffect(
    () =>
      kernel.ui.registerSettings({
        id: 'project-layout',
        title: '项目布局',
        order: 25,
        fields: [projectTree, projectSidebar],
      }),
    [kernel],
  );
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

  const libraryEnabled = useSyncExternalStore(
    (cb) => kernel.workspace.subscribe(cb),
    () => kernel.workspace.listEngines().some((e) => e.id === 'workspace-library'),
  );
  const [activeWorkspace, setActiveWorkspace] = useState<ActiveWorkspace>('browse');
  const [visited, setVisited] = useState({ project: false, library: false });
  const [browseRequest, setBrowseRequest] = useState<{ path: string; nonce: number } | null>(null);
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
    (path?: string) => {
      if (path) {
        setBrowseRequest({ path, nonce: Date.now() });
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
          />
        </div>
      )}
      {visited.library && (
        <div hidden={activeWorkspace !== 'library'} style={{ minHeight: 0 }}>
          {libraryEnabled ? (
            <LibraryWorkspace ctx={kernel.ctx} />
          ) : (
            <p>请在插件管理中启用项目库。</p>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
