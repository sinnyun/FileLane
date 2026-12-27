import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppShell, FrontendKernel } from '@core/index';

import { LibraryWorkspace } from '@plugins/workspace-library';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';

function createBootedKernel(): FrontendKernel {
  const kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
    kernel.registerPlugin(plugin);
  }
  return kernel;
}

export function App() {
  const [kernel] = useState<FrontendKernel>(createBootedKernel);

  const libraryEnabled = useSyncExternalStore(
    (cb) => kernel.workspace.subscribe(cb),
    () => kernel.workspace.listEngines().some((e) => e.id === 'workspace-library'),
  );
  const [visited, setVisited] = useState(false);
  const [library, setLibrary] = useState(false);
  useEffect(() => {
    void kernel.boot({ loadConfig: true });
    return () => {
      void kernel.dispose();
    };
  }, [kernel]);

  return (
    <div className="fl-main-window">
      <AppShell
        kernel={kernel}
        library={library}
        onLibrary={(open) => {
          setLibrary(open);
          if (open) setVisited(true);
        }}
      />
      {visited && (
        <div hidden={!library} style={{ minHeight: 0 }}>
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
