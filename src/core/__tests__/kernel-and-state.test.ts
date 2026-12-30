import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { showDevMetrics } from '@core/shell/projectSettings';
import { AppShell } from '@core/shell';
import { FALLBACK_WORKSPACE_ID } from '@core/services/workspace.service';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import type { CanvasItem, CanvasRelation } from '@shared/domain';

function makeItem(index: number, overrides?: Partial<CanvasItem>): CanvasItem {
  return {
    id: `item-${index}`,
    kind: 'image',
    title: `photo-${index}.png`,
    sourcePath: `/photos/photo-${index}.png`,
    archiveSource: null,
    mimeType: 'image/png',
    position: { x: (index % 20) * 200, y: Math.floor(index / 20) * 180 },
    size: { width: 160, height: 120 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: { size: 1024 + index, mtimeMs: 1700000000000 + index },
    ...overrides,
  };
}

describe('FrontendKernel and StateService', () => {
  let activeKernel: FrontendKernel | null = null;

  afterEach(() => {
    cleanup();
    showDevMetrics.reset();
    activeKernel?.dispose();
    activeKernel = null;
  });

  it('boots cleanly with zero plugins, renders AppShell fallback, and round-trips workspace documents', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    showDevMetrics.change(true);
    render(createElement(AppShell, { kernel }));

    // Top bar
    expect(screen.getByRole('button', { name: '打开' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '插件 (0)' })).toBeInTheDocument();

    // Status bar
    expect(screen.getByText('备用列表', { selector: '.fl-status-pill' })).toBeInTheDocument();
    expect(screen.getByText('画布项 0 · 已索引 0')).toBeInTheDocument();
    expect(screen.getByText('插件：0/0')).toBeInTheDocument();

    // Fallback workspace
    expect(screen.getByTestId('fallback-workspace')).toBeInTheDocument();
    expect(screen.getByText('备用空间列表')).toBeInTheDocument();
    expect(kernel.workspace.getActiveId()).toBe(FALLBACK_WORKSPACE_ID);

    // Workspace document round-trip
    const itemA = makeItem(1);
    const itemB = makeItem(2, { kind: 'note', title: 'notes.md', sourcePath: '/notes.md' });
    const relation: CanvasRelation = {
      id: 'rel-1-2',
      sourceId: itemA.id,
      targetId: itemB.id,
      kind: 'link',
      label: 'related',
    };

    kernel.state.setWorkspaceMeta('RoundTrip Canvas', '/workspace/root');
    kernel.state.setViewport({
      x: 120,
      y: 80,
      zoom: 1.25,
      width: 1440,
      height: 900,
      bounds: { minX: 120, minY: 80, maxX: 1272, maxY: 800 },
    });
    kernel.state.enqueueUpserts([itemA, itemB]);
    kernel.state.flush();
    kernel.state.setRelations([relation]);

    const snapshotDoc = kernel.state.toWorkspaceDocument();
    expect(snapshotDoc.items).toHaveLength(2);
    expect(snapshotDoc.relations).toHaveLength(1);
    expect(snapshotDoc.name).toBe('RoundTrip Canvas');
    expect(snapshotDoc.rootPath).toBe('/workspace/root');

    kernel.state.clearWorkspace();
    expect(kernel.state.getState().items.size).toBe(0);
    expect(kernel.state.getState().relations.size).toBe(0);
    expect(kernel.state.getState().rootPath).toBeNull();
    expect(kernel.state.getState().workspaceName).toBe('未命名工作区');

    kernel.state.loadWorkspaceDocument(snapshotDoc);
    const restored = kernel.state.getState();
    expect(restored.workspaceName).toBe('RoundTrip Canvas');
    expect(restored.rootPath).toBe('/workspace/root');
    expect(restored.viewport).toEqual(snapshotDoc.viewport);
    expect(restored.items.size).toBe(2);
    expect(restored.items.get(itemA.id)).toEqual(itemA);
    expect(restored.items.get(itemB.id)).toEqual(itemB);
    expect(restored.relations.size).toBe(1);
    expect(restored.relations.get(relation.id)).toEqual(relation);
  });

  it('merges a 5,000-event burst in a single fast batch while preserving selection', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    // Pre-populate and select several items before the burst
    const initialItems = [makeItem(0), makeItem(1), makeItem(2), makeItem(3), makeItem(4)];
    kernel.state.enqueueUpserts(initialItems);
    kernel.state.flush();

    const preSelectedIds = ['item-0', 'item-2', 'item-4'];
    kernel.state.setSelection(preSelectedIds);

    const commitsBefore = kernel.state.buffer.commitCount;

    // Enqueue 5,000 updates synchronously (2,500 fs:chunk-ready upserts + 2,500 thumb:batch-ready patches)
    for (let i = 0; i < 2500; i += 1) {
      kernel.state.enqueueUpserts([makeItem(100 + i)]);
      kernel.state.enqueuePatches([
        {
          id: `item-${100 + i}`,
          displayUrl: `asset://thumb-${100 + i}.webp`,
          loadedLod: 'lod1',
        },
      ]);
    }

    kernel.state.flush();

    const commitsDelta = kernel.state.buffer.commitCount - commitsBefore;
    const mergeMs = kernel.state.buffer.lastMergeMs;

    console.info(`[BatchDiffBuffer] 5,000-event burst merged in ${mergeMs.toFixed(2)}ms (${commitsDelta} commit(s))`);

    expect(commitsDelta).toBeLessThanOrEqual(5);
    expect(mergeMs).toBeLessThan(50);

    const finalState = kernel.state.getState();
    expect(finalState.items.size).toBe(2505);
    expect(finalState.items.get('item-100')?.loadedLod).toBe('lod1');
    expect(finalState.items.get('item-2599')?.displayUrl).toBe('asset://thumb-2599.webp');

    for (const selectedId of preSelectedIds) {
      expect(finalState.selection.has(selectedId)).toBe(true);
    }
    expect(finalState.selection.size).toBe(preSelectedIds.length);
  });

  it('leaves zero UI or workspace residue when disabling all builtin plugins at runtime', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;

    for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
      kernel.registerPlugin(plugin);
    }
    await kernel.boot({ loadConfig: false });

    const pluginsBefore = kernel.getPlugins();
    const expectedActiveCount = BUILTIN_FRONTEND_PLUGINS.filter(
      (p) => (p.manifest.defaultEnabled ?? true) === true,
    ).length;
    expect(pluginsBefore).toHaveLength(BUILTIN_FRONTEND_PLUGINS.length);
    expect(pluginsBefore.filter((p) => p.active)).toHaveLength(expectedActiveCount);
    expect(kernel.workspace.getActiveId()).toBe('workspace-reactflow');

    const uiBefore = kernel.ui.getSnapshot();
    const totalSlotsBefore =
      uiBefore.toolbarActions.length +
      uiBefore.sidebarPanels.length +
      uiBefore.canvasOverlays.length +
      uiBefore.omniModals.length +
      uiBefore.contextMenuItems.length;
    expect(totalSlotsBefore).toBeGreaterThan(0);

    for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
      const ok = await kernel.disablePlugin(plugin.manifest.id);
      expect(ok).toBe(true);
    }

    const pluginsAfter = kernel.getPlugins();
    expect(pluginsAfter.every((p) => !p.active)).toBe(true);

    const uiAfter = kernel.ui.getSnapshot();
    expect(uiAfter.toolbarActions).toEqual([]);
    expect(uiAfter.sidebarPanels).toEqual([]);
    expect(uiAfter.leftTreeTabs).toEqual([]);
    expect(uiAfter.canvasOverlays).toEqual([]);
    expect(uiAfter.omniModals).toEqual([]);
    expect(uiAfter.contextMenuItems).toEqual([]);
    expect(kernel.workspace.getActiveId()).toBe(FALLBACK_WORKSPACE_ID);
  });

  it('survives StrictMode-style boot -> dispose -> boot remount without losing core services', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;

    for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
      kernel.registerPlugin(plugin);
    }

    // Simulate React 19 StrictMode: mount (boot) -> cleanup (dispose mid-flight) -> remount (boot).
    const firstBoot = kernel.boot({ loadConfig: false });
    kernel.dispose();
    await firstBoot;
    await kernel.boot({ loadConfig: false });

    expect(kernel.ctx.canvasState).toBeDefined();
    expect(kernel.ctx.canvasState.getState()).toBe(kernel.state.getState());
    expect(kernel.workspace.getActiveId()).toBe('workspace-reactflow');
    const expectedActiveCount = BUILTIN_FRONTEND_PLUGINS.filter(
      (p) => (p.manifest.defaultEnabled ?? true) === true,
    ).length;
    expect(kernel.getPlugins().filter((p) => p.active)).toHaveLength(expectedActiveCount);

    render(createElement(AppShell, { kernel }));
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
  });

  it('creates folders and nodes manually from the toolbar modals', async () => {
    const user = userEvent.setup();
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
      kernel.registerPlugin(plugin);
    }
    await kernel.boot({ loadConfig: false });
    render(createElement(AppShell, { kernel }));

    // Add Folder: validation rejects an empty name, then creates the folder.
    await user.click(screen.getByRole('button', { name: '新建文件夹' }));
    expect(screen.getByRole('dialog', { name: '新建文件夹' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '创建文件夹' }));
    expect(screen.getByText('请输入文件夹名称。')).toBeInTheDocument();
    expect(kernel.state.getState().items.size).toBe(0);

    await user.type(screen.getByLabelText('文件夹名称'), '测试文件夹');
    await user.type(screen.getByLabelText('路径（可选）'), '/photos/references');
    await user.click(screen.getByRole('button', { name: '创建文件夹' }));

    expect(screen.queryByRole('dialog', { name: '新建文件夹' })).not.toBeInTheDocument();
    const afterFolder = kernel.state.getState();
    expect(afterFolder.items.size).toBe(1);
    const folder = Array.from(afterFolder.items.values())[0];
    expect(folder).toBeDefined();
    expect(folder?.kind).toBe('folder');
    expect(folder?.title).toBe('测试文件夹');
    expect(folder?.sourcePath).toBe('/photos/references');
    expect(folder?.metadata.manual).toBe(true);
    expect(afterFolder.selection.has(folder?.id ?? '')).toBe(true);

    // Add Node: defaults to a note, allows choosing a kind, and closes on Escape.
    await user.click(screen.getByRole('button', { name: '新建节点' }));
    expect(screen.getByRole('dialog', { name: '新建节点' })).toBeInTheDocument();
    expect(screen.getByLabelText('节点标题')).toHaveValue('');
    await user.type(screen.getByLabelText('节点标题'), '测试节点');
    await user.selectOptions(screen.getByLabelText('节点类型'), 'image');
    await user.click(screen.getByRole('button', { name: '创建节点' }));

    const afterNode = kernel.state.getState();
    expect(afterNode.items.size).toBe(2);
    const node = Array.from(afterNode.items.values()).find((item) => item.title === '测试节点');
    expect(node?.kind).toBe('image');
    expect(node?.position).not.toEqual(folder?.position);

    await user.click(screen.getByRole('button', { name: '新建文件夹' }));
    expect(screen.getByRole('dialog', { name: '新建文件夹' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '新建文件夹' })).not.toBeInTheDocument();
  });
});
