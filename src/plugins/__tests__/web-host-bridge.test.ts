import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { featurePhotowallPlugin } from '@plugins/feature-photowall';
import {
  buildSimulatedArchiveEntries,
  buildSimulatedDirectoryEntries,
  featureWebHostBridgePlugin,
  getWebHostBridgeController,
  inferItemKind,
  inferMimeType,
} from '@plugins/feature-web-host-bridge';
import { IPC_COMMANDS } from '@shared/protocol';

let activeKernel: FrontendKernel | null = null;

afterEach(async () => {
  if (activeKernel) {
    await activeKernel.dispose();
    activeKernel = null;
  }
});

describe('feature-web-host-bridge', () => {
  it('infers item kinds and mime types from file names', () => {
    expect(inferItemKind('folder', true)).toBe('folder');
    expect(inferItemKind('hero.png', false)).toBe('image');
    expect(inferItemKind('bundle.zip', false)).toBe('archive');
    expect(inferItemKind('brief.md', false)).toBe('note');
    expect(inferItemKind('source.psd', false)).toBe('file');
    expect(inferMimeType('hero.png')).toBe('image/png');
    expect(inferMimeType('brief.md')).toBe('text/markdown');
  });

  it('streams simulated directory entries into canvas state and supports search in web mode', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featurePhotowallPlugin);
    kernel.registerPlugin(featureWebHostBridgePlugin);
    await kernel.boot({ loadConfig: false });

    const scanRes = await kernel.bridge.invoke(IPC_COMMANDS.FS_SCAN_DIRECTORY, {
      rootPath: 'D:\\桌面文件夹\\测试\\huawei1024\\restored',
    });
    expect(scanRes.rootPath).toBe('D:\\桌面文件夹\\测试\\huawei1024\\restored');
    expect(scanRes.taskId.startsWith('web-scan-')).toBe(true);

    kernel.state.flush();
    const expectedCount = buildSimulatedDirectoryEntries(scanRes.rootPath).length;
    const rootId = `root-folder:${scanRes.rootPath}`;
    const items = kernel.state.getState().items;
    // Stage 2 shallow-lazy architecture: only the root folder node is placed on
    // the canvas; nested entries stay indexed and are queried via fs:list-children.
    expect(items.size).toBe(1);
    const rootFolder = items.get(rootId);
    expect(rootFolder).toBeDefined();
    expect(rootFolder?.kind).toBe('folder');
    expect(rootFolder?.title).toBe('restored');
    expect(rootFolder?.metadata.collapsed).toBe(true);
    expect(rootFolder?.metadata.rootContainer).toBe(true);
    expect(rootFolder?.metadata.lazyDirectory).toBe(true);
    expect(rootFolder?.metadata.indexedCount).toBe(expectedCount);

    const childrenRes = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
      parentPath: scanRes.rootPath,
      offset: 0,
      limit: 5,
    });
    expect(childrenRes.totalCount).toBe(expectedCount);
    expect(childrenRes.entries).toHaveLength(5);
    expect(childrenRes.directFolderCount).toBe(2);
    expect(childrenRes.directFileCount).toBe(expectedCount - 2);
    // Folders sort ahead of files.
    expect(childrenRes.entries[0]?.kind).toBe('folder');

    const page2 = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
      parentPath: scanRes.rootPath,
      offset: 5,
      limit: 5,
    });
    expect(page2.entries).toHaveLength(expectedCount - 5);

    const searchRes = await kernel.bridge.invoke(IPC_COMMANDS.FS_QUERY_INDEX, {
      query: '主视觉',
      limit: 20,
    });
    expect(searchRes.matched).toBeGreaterThanOrEqual(2);
    expect(searchRes.totalIndexed).toBe(7);

    const archiveRes = await kernel.bridge.invoke(IPC_COMMANDS.ARCHIVE_LIST_ENTRIES, {
      archivePath: '参考图打包.zip',
      imagesOnly: true,
    });
    expect(archiveRes.entries.length).toBe(buildSimulatedArchiveEntries('参考图打包.zip').length);
  });

  it('opens and closes the in-page QuickLook state and cleans up all slots on disable', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureWebHostBridgePlugin);
    await kernel.boot({ loadConfig: false });

    const controller = getWebHostBridgeController(kernel.ctx);
    expect(controller).toBeDefined();

    const item = {
      id: 'img-1',
      kind: 'image' as const,
      title: 'test.png',
      sourcePath: '/test.png',
      archiveSource: null,
      mimeType: 'image/png',
      position: { x: 0, y: 0 },
      size: { width: 160, height: 120 },
      rotation: 0,
      zIndex: 0,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0' as const,
      metadata: {},
    };

    const openRes = await kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_QUICKLOOK, { item });
    expect(openRes.opened).toBe(true);
    expect(controller?.getState().quickLookItem?.id).toBe('img-1');

    const closeRes = await kernel.bridge.invoke(IPC_COMMANDS.HOST_CLOSE_QUICKLOOK, {});
    expect(closeRes.closed).toBe(true);
    expect(controller?.getState().quickLookItem).toBeNull();

    const hostInfo = await kernel.bridge.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined);
    expect(hostInfo.enabledBackendPlugins).toContain('fs_indexer');

    const moved = await kernel.bridge.invoke(IPC_COMMANDS.FS_MOVE_ENTRY, {
      sourcePath: 'D:\\src\\demo.png',
      targetDir: 'D:\\target',
      entryName: 'demo.png',
    });
    expect(moved.moved).toBe(true);
    expect(moved.newPath).toBe('D:\\target\\demo.png');
    expect(moved.simulated).toBe(true);

    expect(await kernel.disablePlugin('feature-web-host-bridge')).toBe(true);
    expect(kernel.ui.getSnapshot().toolbarActions).toEqual([]);
    expect(kernel.ui.getSnapshot().omniModals).toEqual([]);
  });
});
