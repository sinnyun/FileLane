import { useEffect, useState } from 'react';
import { AppShell, FrontendKernel } from '@core/index';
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

  useEffect(() => {
    void kernel.boot({ loadConfig: true });
    return () => {
      void kernel.dispose();
    };
  }, [kernel]);

  return <AppShell kernel={kernel} />;
}

export default App;
