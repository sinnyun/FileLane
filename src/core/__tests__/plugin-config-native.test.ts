import { expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, within } from '@testing-library/react';
import { PluginManagerModal } from '../shell/PluginManagerModal';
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
      const { pluginId, enabled } = payload.frontendToggle;
      expect(Object.keys(payload)).toEqual(['frontendToggle']);
      config.frontend[pluginId] = { enabled };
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

it('does not claim a saved switch or unmount a running plugin after a rejected native write; retry succeeds', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  native.invoke.mockReset();
  let deny = true;
  native.invoke.mockImplementation(async (_rpc, { command }) => {
    if (command === IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG) return { version: 1, frontend: {}, backend: {} };
    if (command !== IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG) throw Error('unexpected ' + command);
    if (deny) throw Error('permission denied');
    return { saved: true };
  });
  const host = new FrontendKernel();
  host.registerPlugin({
    manifest: { id: 'probe', name: 'Probe', version: '1', category: 'feature', description: '' },
    inject: {}, apply() {},
  });
  try {
    await host.boot();
    expect(await host.disablePlugin('probe')).toBe(false);
    expect(host.getPlugin('probe')).toMatchObject({ active: true, enabled: true, error: expect.stringContaining('permission denied') });
    deny = false;
    expect(await host.disablePlugin('probe')).toBe(true);
    expect(host.getPlugin('probe')).toMatchObject({ active: false, enabled: false, error: null });
  } finally { host.dispose(); vi.unstubAllGlobals(); }
});

it('uses one configuration when the real web-host feature is active', async () => {
  const { createWebHostBridgeController } = await import('../../plugins/feature-web-host-bridge/logic/controller');
  const host = new FrontendKernel();
  const controller = createWebHostBridgeController(host.ctx);
  try {
    expect((await host.bridge.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined)).enabledBackendPlugins).toContain('archive_vfs');
    await host.bridge.invoke(IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, { pluginId: 'archive_vfs', enabled: false });
    await host.bridge.invoke(IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG, { frontendToggle: { pluginId: 'probe', enabled: false } });
    const stored = await host.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined);
    await expect(host.bridge.invoke(IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, { pluginId: 'not-in-this-build', enabled: true })).rejects.toThrow('未注册');
    expect(stored.backend.archive_vfs).toEqual({ enabled: false });
    expect(stored.frontend.probe).toEqual({ enabled: false });
    expect((await host.bridge.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined)).enabledBackendPlugins).not.toContain('archive_vfs');
  } finally { controller.dispose(); host.dispose(); }
});

it('shows stored, running, and unavailable same-ID rows separately without writing during inspection', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  native.invoke.mockReset();
  native.invoke.mockImplementation(async (_rpc, { command }) => {
    if (command === IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG) return {
      version: 1, frontend: {}, backend: { same: { enabled: true }, 'not-compiled': { enabled: true } },
    };
    if (command === IPC_COMMANDS.HOST_GET_INFO) return {
      version: '1', appName: 'probe', platform: 'windows', cacheDir: '', configDir: '',
      registeredBackendPlugins: ['same'], enabledBackendPlugins: [],
    };
    throw new Error('Read-only dialog unexpectedly called ' + command);
  });
  const host = new FrontendKernel();
  host.registerPlugin({
    manifest: { id: 'same', name: 'same', version: '1', category: 'feature', description: '' },
    inject: {}, apply() {},
  });
  try {
    await host.boot();
    const manager = render(createElement(PluginManagerModal, { kernel: host, open: true, embedded: true, onClose() {} }));
    await manager.findByText('not-compiled');
    const frontend = within(manager.getByRole('heading', { name: /前端插件/ }).closest('section')!);
    const backend = within(manager.getByRole('heading', { name: '后端插件' }).closest('section')!);
    expect(frontend.getByText('same', { exact: true })).toBeTruthy();
    expect(frontend.getByText('已激活')).toBeTruthy();
    expect(backend.getByText('未装载')).toBeTruthy();
    expect(backend.getByRole('checkbox', { name: 'same 启用偏好' })).toBeChecked();
    const missing = backend.getByRole('checkbox', { name: 'not-compiled 启用偏好' });
    expect(missing).toBeChecked();
    expect(missing).toBeDisabled();
    expect(backend.getByText('此版本未编入 · 保留偏好')).toBeTruthy();
    expect(native.invoke.mock.calls.every(([, args]) =>
      [IPC_COMMANDS.HOST_GET_INFO, IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG].includes(args.command))).toBe(true);
  } finally { cleanup(); host.dispose(); vi.unstubAllGlobals(); }
});

it('an early user switch wins over an in-flight boot configuration snapshot', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  native.invoke.mockReset();
  let release!: () => void;
  let reading!: () => void;
  const requested = new Promise<void>(yes => { reading = yes; });
  const gate = new Promise<void>(yes => { release = yes; });
  let saved = true;
  native.invoke.mockImplementation(async (_rpc, { command, payload }) => {
    if (command === IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG) {
      const snapshot = { version: 1, frontend: { probe: { enabled: saved } }, backend: {} };
      reading();
      await gate;
      return snapshot;
    }
    if (command === IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG) {
      saved = payload.frontendToggle.enabled;
      return { saved: true };
    }
    throw new Error('Unexpected command ' + command);
  });
  const kernel = new FrontendKernel();
  kernel.registerPlugin({ manifest: { id: 'probe', name: 'Probe', version: '1', category: 'feature', description: '' },
    inject: {}, apply() {} });
  try {
    const boot = kernel.boot();
    await requested;
    const toggle = kernel.disablePlugin('probe');
    // Drain the current turn. The host read remains blocked by our explicit gate.
    await new Promise<void>(yes => setTimeout(yes, 0));
    release();
    await Promise.all([boot, toggle]);
    expect(saved).toBe(false);
    expect(kernel.getPlugin('probe')).toMatchObject({ enabled: false, active: false });
  } finally { release(); kernel.dispose(); vi.unstubAllGlobals(); }
});
