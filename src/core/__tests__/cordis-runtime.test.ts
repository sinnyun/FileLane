import { readdirSync } from 'node:fs';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppShell } from '../shell';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel, type FrontendPluginDefinition } from '../kernel';
import { BUILTIN_FRONTEND_PLUGINS, discoverPlugins } from '@plugins/registry';

let kernel: FrontendKernel;
afterEach(() => {
  cleanup();
  kernel?.dispose();
});

function testPlugin(
  id: string,
  options: Partial<FrontendPluginDefinition> = {},
): FrontendPluginDefinition {
  return {
    manifest: { id, name: id, version: '1', category: 'feature', description: '' },
    apply() {},
    ...options,
  };
}

it('discovers the builtins once and rejects duplicate IDs', () => {
  const ids = BUILTIN_FRONTEND_PLUGINS.map((p) => p.manifest.id);
  expect(ids).toEqual(
    expect.arrayContaining(['workspace-reactflow', 'feature-project-intelligence', 'ui-settings']),
  );
  const directories = readdirSync('src/plugins', { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== '__tests__')
    .map((entry) => entry.name);
  expect([...ids].sort()).toEqual(directories.sort());
  const modules = import.meta.glob<FrontendPluginDefinition>('../../plugins/*/index.ts', {
    eager: true,
    import: 'default',
  });
  for (const definition of BUILTIN_FRONTEND_PLUGINS) {
    const { id, category } = definition.manifest;
    expect(modules['../../plugins/' + id + '/index.ts'], id).toBe(definition);
    expect(id.startsWith(category + '-'), id).toBe(true);
    expect(definition.inject, id + ' must declare inject, even if empty').toBeDefined();
    expect(definition.manifest).not.toHaveProperty('dependencies');
  }
  expect(new Set(ids).size).toBe(ids.length);
  expect(() => discoverPlugins({ a: testPlugin('same'), b: testPlugin('same') })).toThrow(
    /duplicate/i,
  );
});

it('waits for a late service and cleans up and restarts consumers without changing user preferences', async () => {
  kernel = new FrontendKernel();
  const events: string[] = [];
  kernel.registerPlugin(
    testPlugin('consumer', {
      inject: ['testSource'],
      apply(ctx) {
        events.push('start');
        ctx.effect(() => () => {
          events.push('effect');
        });
        return () => {
          events.push('cleanup');
        };
      },
    }),
  );
  kernel.registerPlugin(
    testPlugin('optional', {
      inject: { testSource: { required: false } },
      apply() {
        events.push('optional');
      },
    }),
  );
  await kernel.boot({ loadConfig: false });
  expect(kernel.getPlugin('consumer')).toMatchObject({
    status: 'waiting',
    missing: ['testSource'],
    enabled: true,
  });
  expect(events).toEqual(['optional']);
  kernel.registerPlugin(
    testPlugin('provider', {
      apply(ctx) {
        ctx.set('testSource', {});
      },
    }),
  );
  await kernel.ctx.events.flush();
  expect(kernel.getPlugin('consumer')?.active).toBe(true);
  await kernel.disablePlugin('provider');
  expect(kernel.getPlugin('consumer')).toMatchObject({
    active: false,
    status: 'waiting',
    enabled: true,
  });
  expect(events).toEqual(['optional', 'start', 'effect', 'cleanup']);
  await kernel.enablePlugin('provider');
  expect(events.filter((e) => e === 'start')).toHaveLength(2);
  expect(kernel.getPlugin('consumer')?.active).toBe(true);
  await kernel.disablePlugin('consumer');
  await kernel.disablePlugin('provider');
  await kernel.enablePlugin('provider');
  expect(events.filter((e) => e === 'start')).toHaveLength(2);
});

it('reports async initialization failure independently of the fork status', async () => {
  kernel = new FrontendKernel();
  kernel.registerPlugin(
    testPlugin('bad', {
      async apply() {
        throw Error('initialization probe');
      },
    }),
  );
  kernel.registerPlugin(testPlugin('good'));
  await kernel.boot({ loadConfig: false });
  expect(kernel.getPlugin('bad')).toMatchObject({
    active: false,
    status: 'failed',
    error: expect.stringContaining('initialization probe'),
  });
  expect(kernel.getPlugin('good')?.active).toBe(true);
});

it('restarts a fully stopped root with ready hooks and no duplicate effects', async () => {
  kernel = new FrontendKernel();
  const ready = vi.fn(),
    dispose = vi.fn();
  kernel.registerPlugin(
    testPlugin('lifecycle', {
      apply(ctx) {
        ctx.on('ready', ready);
        ctx.on('dispose', dispose);
      },
    }),
  );
  await kernel.boot({ loadConfig: false });
  kernel.dispose();
  await kernel.boot({ loadConfig: false });
  expect(ready).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(kernel.ctx.ui.getSnapshot()).toBe(kernel.ui.getSnapshot());
});

it('removes views, commands, shortcuts and inspector fields on dependency loss', async () => {
  kernel = new FrontendKernel();
  const execute = vi.fn();
  kernel.registerPlugin(
    testPlugin('slots', {
      inject: ['ui', 'toolsReady'],
      apply(ctx) {
        ctx.effect(() =>
          ctx.ui.registerCanvasView({ id: 'custom', label: 'Custom', component: () => null }),
        );
        ctx.effect(() =>
          ctx.ui.registerCommand({
            id: 'test',
            label: 'test',
            execute,
            matches: (e) => e.key === 'F8',
          }),
        );
        ctx.effect(() => ctx.ui.registerInspectorField({ id: 'custom', component: () => null }));
      },
    }),
  );
  kernel.registerPlugin(
    testPlugin('tools', {
      apply(ctx) {
        ctx.set('toolsReady', {});
      },
    }),
  );
  await kernel.boot({ loadConfig: false });
  const key = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8' }));
  expect(kernel.ui.selectCanvasView('custom')).toBe(true);
  expect(kernel.ui.getSnapshot().activeCanvasView?.id).toBe('custom');
  key();
  expect(kernel.ui.executeCommand('test')).toBe(true);
  await kernel.disablePlugin('tools');
  expect(kernel.ui.getSnapshot()).toMatchObject({
    commands: [],
    inspectorFields: [],
    canvasViews: [],
    activeCanvasView: null,
  });
  key();
  expect(execute).toHaveBeenCalledTimes(2);
  await kernel.enablePlugin('tools');
  key();
  expect(execute).toHaveBeenCalledTimes(3);
});

it('keeps archived track controls absent across inspector restarts', async () => {
  kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) kernel.registerPlugin(plugin);
  await kernel.boot({ loadConfig: false });
  expect(kernel.getPlugin("feature-stage-workflow")).toBeUndefined();
  const fields = () => kernel.ui.getSnapshot().inspectorFields.map((f) => f.id);
  for (let i = 0; i < 3; i++) {
    await kernel.disablePlugin('ui-inspector');
    expect(fields()).toEqual([]);
    await kernel.enablePlugin('ui-inspector');
    expect(fields()).not.toContain('stage');
  }
});

it('reads preferences and keeps other plugin entries when toggling', async () => {
  kernel = new FrontendKernel();
  const { IPC_COMMANDS } = await import('@shared/protocol');
  const config = {
    version: 1 as const,
    frontend: { saved: { enabled: false }, other: { enabled: false } },
    backend: { worker: { enabled: true } },
  };
  await kernel.bridge.invoke(IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG, { config });
  kernel.registerPlugin(testPlugin('saved'));
  await kernel.boot();
  expect(kernel.getPlugin('saved')?.status).toBe('disabled');
  await Promise.all([kernel.enablePlugin('saved'), kernel.disablePlugin('saved')]);
  expect(await kernel.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined)).toEqual(
    config,
  );
  expect(kernel.getPlugin('saved')?.active).toBe(false);
});

it('can restart the complete builtin catalog without accumulating UI contributions', async () => {
  kernel = new FrontendKernel();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) kernel.registerPlugin(plugin);
  await kernel.boot({ loadConfig: false });
  const snapshot = () => {
    const ui = kernel.ui.getSnapshot();
    return [
      ui.commands,
      ui.toolbarActions,
      ui.titleActions,
      ui.settings,
      ui.sidebarPanels,
      ui.inspectorFields,
      ui.canvasOverlays,
      ui.canvasViews,
      ui.leftTreeTabs,
      ui.contextMenuItems,
      ui.omniModals,
      kernel.workspace.listEngines(),
    ].map((slots) => slots.map((s) => s.id).sort());
  };
  for (const plugin of kernel.getPlugins())
    if (!plugin.enabled) await kernel.enablePlugin(plugin.manifest.id);
  const before = snapshot();
  const ids = kernel
    .getPlugins()
    .filter((p) => p.enabled)
    .map((p) => p.manifest.id);
  expect(ids).toHaveLength(BUILTIN_FRONTEND_PLUGINS.length);
  for (const id of ids) await kernel.disablePlugin(id);
  expect(snapshot()).toEqual(before.map(() => []));
  for (const id of ids.reverse()) await kernel.enablePlugin(id);
  expect(kernel.getPlugins().filter((p) => p.active)).toHaveLength(ids.length);
  expect(snapshot()).toEqual(before);
});

it('switches to a contributed canvas view and falls back on unload', async () => {
  kernel = new FrontendKernel();
  kernel.registerPlugin(
    testPlugin('demo', {
      inject: ['ui'],
      apply(ctx) {
        ctx.effect(() =>
          ctx.ui.registerCanvasView({
            id: 'alternate',
            label: '外部视图',
            component: () => createElement('div', null, '自定义内容'),
          }),
        );
      },
    }),
  );
  await kernel.boot({ loadConfig: false });
  render(createElement(AppShell, { kernel }));
  fireEvent.change(screen.getByLabelText('画布视图'), { target: { value: 'alternate' } });
  expect(screen.getByText('自定义内容')).toBeInTheDocument();
  await act(async () => {
    await kernel.disablePlugin('demo');
  });
  expect(screen.queryByText('自定义内容')).toBeNull();
  expect(screen.queryByLabelText('画布视图')).toBeNull();
  expect(screen.getByTestId('app-shell')).toBeInTheDocument();
});

it('keeps mutually missing services pending without blocking unrelated plugins', async () => {
  kernel = new FrontendKernel();
  for (const [id, other] of [
    ['left', 'right'],
    ['right', 'left'],
  ]) {
    kernel.registerPlugin(
      testPlugin(id, {
        inject: [other],
        apply(ctx) {
          ctx.set(id, {});
        },
      }),
    );
  }
  kernel.registerPlugin(testPlugin('independent'));
  await kernel.boot({ loadConfig: false });
  expect(kernel.getPlugin('left')).toMatchObject({ status: 'waiting', missing: ['right'] });
  expect(kernel.getPlugin('right')).toMatchObject({ status: 'waiting', missing: ['left'] });
  expect(kernel.getPlugin('independent')?.status).toBe('active');
});
