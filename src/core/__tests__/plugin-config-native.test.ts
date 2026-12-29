import { expect, it, vi } from 'vitest';
import { FrontendKernel, type FrontendPluginDefinition } from '../kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { PluginsConfigFile } from '@shared/domain';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: native.invoke,
  convertFileSrc: (path: string) => path,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

// Model the Rust host's existing serde unit request and config-file round trip.
it('reads native plugin preferences at cold boot; preserves foreign toggles on write and restart', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const id = 'feature-folder-focus';
  let config: PluginsConfigFile = {
    version: 1,
    frontend: { [id]: { enabled: false }, 'other-frontend': { enabled: false } },
    backend: { 'other-backend': { enabled: true } },
  };
  const hostInfo = {
    version: '0.1.0', appName: 'FileLane', platform: 'windows',
    cacheDir: 'C:/test/cache', configDir: 'C:/test/config', enabledBackendPlugins: [],
  };
  native.invoke.mockImplementation(async (rpc, { command, payload }) => {
    expect(rpc).toBe('ipc_invoke');
    if (command === IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG ||
        command === IPC_COMMANDS.HOST_GET_INFO) {
      if (payload !== null) throw new Error('invalid type: map, expected unit');
      return command === IPC_COMMANDS.HOST_GET_INFO ? hostInfo : structuredClone(config);
    }
    if (command === IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG) {
      config = structuredClone(payload.config);
      return { saved: true };
    }
    if (command === IPC_COMMANDS.HOST_PICK_DIRECTORY) {
      expect(payload).toEqual({});
      return { path: null };
    }
    throw new Error('Unexpected native call: ' + command);
  });
  const definition: FrontendPluginDefinition = {
    manifest: { id, name: id, version: '1', category: 'feature', description: '', defaultEnabled: true },
    inject: {},
    apply: ctx => { ctx.set('folderPane', {}); },
  };
  const kernels: FrontendKernel[] = [];
  const coldBoot = async () => {
    const kernel = new FrontendKernel();
    kernels.push(kernel);
    kernel.registerPlugin(definition);
    await kernel.boot();
    return kernel;
  };
  try {
    const first = await coldBoot();
    expect(first.getPlugin(id)).toMatchObject({ enabled: false, active: false });
    expect(await first.bridge.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined)).toEqual(hostInfo);
    expect(await first.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {})).toEqual({ path: null });
    await first.enablePlugin(id);
    expect(config).toEqual({
      version: 1,
      frontend: { [id]: { enabled: true }, 'other-frontend': { enabled: false } },
      backend: { 'other-backend': { enabled: true } },
    });
    const second = await coldBoot();
    expect(second.getPlugin(id)).toMatchObject({ enabled: true, active: true });
    await second.disablePlugin(id);
    const third = await coldBoot();
    expect(third.getPlugin(id)).toMatchObject({ enabled: false, active: false });
    expect(config.frontend['other-frontend']).toEqual({ enabled: false });
    expect(config.backend['other-backend']).toEqual({ enabled: true });
  } finally {
    kernels.forEach(kernel => kernel.dispose());
    vi.unstubAllGlobals();
  }
});
