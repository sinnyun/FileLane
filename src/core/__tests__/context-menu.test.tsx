import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { ContextMenu } from '@core/shell';
import { EdgeLabelModal, RenameModal } from '@plugins/ui-dialogs';
import { featureAutoLayoutPlugin } from '@plugins/feature-auto-layout';
import { featureFileRelationCardPlugin } from '@plugins/feature-file-relation-card';
import { copySelection, featureFlowAssistPlugin } from '@plugins/feature-flow-assist';
import { featureFolderContainerPlugin } from '@plugins/feature-folder-container';
import { featureBranchPlugin } from '@plugins/feature-branch';
import { workspaceReactFlowPlugin } from '@plugins/workspace-reactflow';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';

function makeItem(id: string, kind: CanvasItem['kind'], overrides?: Partial<CanvasItem>): CanvasItem {
  return {
    id,
    kind,
    title: `${id}.${kind === 'image' ? 'png' : kind === 'archive' ? 'zip' : kind === 'note' ? 'md' : 'txt'}`,
    sourcePath: `/workspace/${id}`,
    archiveSource: null,
    mimeType: kind === 'image' ? 'image/png' : null,
    position: { x: 0, y: 0 },
    size: { width: 200, height: 140 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
    ...overrides,
  };
}

async function bootKernel() {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(workspaceReactFlowPlugin);
  kernel.registerPlugin(featureFlowAssistPlugin);
  kernel.registerPlugin(featureFolderContainerPlugin);
  kernel.registerPlugin(featureBranchPlugin);
  kernel.registerPlugin(featureFileRelationCardPlugin);
  kernel.registerPlugin(featureAutoLayoutPlugin);
  await kernel.boot({ loadConfig: false });
  await kernel.enablePlugin(featureBranchPlugin.manifest.id);
  await kernel.enablePlugin(featureFileRelationCardPlugin.manifest.id);
  return kernel;
}

function getMenuLabels(): string[] {
  return screen
    .getAllByRole('menuitem')
    .map((el) => el.querySelector('.fl-context-menu-item-main, .fl-cm-item-main')?.textContent?.replace('✓', '').trim() ?? el.textContent?.trim() ?? '');
}

describe('ContextMenu context-awareness and node actions', () => {
  let activeKernel: FrontendKernel | null = null;

  afterEach(() => {
    cleanup();
    activeKernel?.dispose();
    activeKernel = null;
  });

  it('shows distinct menus for folder, archive, note, group, image, multi-select, and blank pane', async () => {
    const kernel = await bootKernel();
    activeKernel = kernel;

    const img = makeItem('hero', 'image', { title: 'hero.png', sourcePath: '/assets/hero.png' });
    const folder = makeItem('refs', 'folder', { title: '参考图', sourcePath: '/assets/refs' });
    const group = makeItem('grp', 'group', { title: '阶段分组', sourcePath: null });
    const archive = makeItem('pack', 'archive', { title: 'pack.zip', sourcePath: '/assets/pack.zip' });
    const note = makeItem('brief', 'note', {
      title: '需求说明.md',
      sourcePath: null,
      metadata: { content: '主视觉需求说明' },
    });

    kernel.state.commitGraph({ upserts: [img, folder, group, archive, note] });
    render(<ContextMenu kernel={kernel} />);

    // Image: preview + workflow + copy path + lock + delete; NO folder/archive/note/canvas-only items
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [img.id] });
    });
    const imgLabels = getMenuLabels();
    expect(imgLabels).toContain('快速预览');
    expect(imgLabels).toContain('复制路径');
    expect(imgLabels).not.toContain('推进到下一阶段');
    expect(imgLabels.filter(label => label === '复制创建分支')).toHaveLength(1);
    expect(imgLabels).toContain('复制节点并连线');
    expect(imgLabels).toContain('锁定');
    expect(imgLabels).toContain('从画布移除');
    expect(imgLabels).toContain('修改节点标题');
    expect(imgLabels).not.toContain('展开压缩包');
    expect(imgLabels).not.toContain('适应内容大小');
    expect(imgLabels).not.toContain('折叠分组');
    expect(imgLabels).not.toContain('复制笔记内容');
    expect(imgLabels).not.toContain('按轨道排列');
    expect(imgLabels).not.toContain('切换 Schema 卡片');
    expect(screen.getByText('图片')).toBeInTheDocument();
    expect(screen.getByText('hero.png')).toBeInTheDocument();
    expect(screen.getAllByRole('separator').length).toBeGreaterThanOrEqual(3);

    // Folder: fit content + copy path, no quicklook/archive/group-collapse
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [folder.id] });
    });
    const folderLabels = getMenuLabels();
    expect(folderLabels).toContain('适应内容大小');
    expect(folderLabels).toContain('复制路径');
    expect(folderLabels).not.toContain('展开压缩包');
    expect(folderLabels).not.toContain('折叠分组');
    expect(folderLabels).not.toContain('快速预览');

    // Group: collapse/expand + fit content, no advance stage/branch
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [group.id] });
    });
    const groupLabels = getMenuLabels();
    expect(groupLabels).toContain('折叠分组');
    expect(groupLabels).toContain('适应内容大小');
    expect(groupLabels).not.toContain('推进到下一阶段');
    expect(groupLabels).not.toContain('复制创建分支');

    // Archive: expand archive + quicklook
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [archive.id] });
    });
    const archiveLabels = getMenuLabels();
    expect(archiveLabels).toContain('展开压缩包');
    expect(archiveLabels).toContain('快速预览');
    expect(archiveLabels).toContain('复制路径');

    // Note: copy note content + internal preview, no copy path since sourcePath is null
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [note.id] });
    });
    const noteLabels = getMenuLabels();
    expect(noteLabels).toContain('复制笔记内容');
    expect(noteLabels).toContain('内置预览');
    expect(noteLabels).not.toContain('快速预览');
    expect(noteLabels).not.toContain('复制路径');

    // Multi-select: batch actions, no single-node actions
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [img.id, folder.id] });
    });
    const multiLabels = getMenuLabels();
    expect(multiLabels).toContain('创建节点副本');
    expect(multiLabels).toContain('排列所选项目');
    expect(multiLabels).toContain('锁定所选 (2)');
    expect(multiLabels).toContain('从画布移除');
    expect(multiLabels).toContain('适应内容大小');
    expect(multiLabels).not.toContain('推进到下一阶段');
    expect(multiLabels).not.toContain('复制创建分支');
    expect(multiLabels).not.toContain('快速预览');

    // Blank canvas pane: auto layout all + select all + schema toggle (no node actions)
    act(() => {
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [] });
    });
    const paneLabels = getMenuLabels();
    expect(paneLabels).not.toContain('按轨道排列');
    expect(paneLabels).toContain('排列全部节点');
    expect(paneLabels).toContain('全选节点');
    expect(paneLabels).toContain('切换 Schema 卡片');
    expect(paneLabels).not.toContain('粘贴');
    expect(paneLabels).not.toContain('创建副本');
    expect(paneLabels).not.toContain('删除');
    expect(paneLabels).not.toContain('锁定');

    // Copying a node unlocks the Paste item on the blank pane
    act(() => {
      kernel.state.setSelection([img.id], false);
      copySelection(kernel.ctx);
      kernel.ui.openContextMenu({ x: 100, y: 100, targetIds: [] });
    });
    expect(getMenuLabels()).toContain('粘贴');
  });

  it('dynamically updates lock label, disables destructive actions on locked nodes', async () => {
    const kernel = await bootKernel();
    activeKernel = kernel;

    const lockedFolder = makeItem('locked-dir', 'folder', {
      title: '锁定目录',
      metadata: { locked: true, stage: '05 归档打包' },
    });
    kernel.state.commitGraph({ upserts: [lockedFolder] });
    render(<ContextMenu kernel={kernel} />);

    act(() => {
      kernel.ui.openContextMenu({ x: 50, y: 50, targetIds: [lockedFolder.id] });
    });

    expect(screen.getByText('已锁定')).toBeInTheDocument();
    const unlockBtn = screen.getByRole('menuitem', { name: /解锁/ });
    expect(unlockBtn).toBeEnabled();

    const deleteBtn = screen.getByRole('menuitem', { name: /从画布移除/ });
    expect(screen.getByRole('button',{name:'删除'})).toBeDisabled();
    expect(screen.getByRole('menuitem',{name:/永久删除/})).toBeDisabled();
    expect(deleteBtn).toBeDisabled();

    const fitBtn = screen.getByRole('menuitem', { name: /适应内容大小/ });
    expect(fitBtn).toBeDisabled();


    // Clicking disabled delete does not remove node or close menu
    fireEvent.click(deleteBtn);
    expect(kernel.state.getState().items.has(lockedFolder.id)).toBe(true);
    expect(kernel.ui.getSnapshot().contextMenu).not.toBeNull();

    // Clicking unlock unlocks the node and closes menu
    fireEvent.click(unlockBtn);
    expect(kernel.state.getState().items.get(lockedFolder.id)?.metadata.locked).toBeUndefined();
    expect(kernel.ui.getSnapshot().contextMenu).toBeNull();
  });

  it('supports keyboard arrow navigation and emits archive expand / schema toggle state', async () => {
    const kernel = await bootKernel();
    activeKernel = kernel;

    const archive = makeItem('arc', 'archive', { title: 'arc.zip', sourcePath: '/a/arc.zip' });
    kernel.state.commitGraph({ upserts: [archive] });
    const expandListener = vi.fn();
    kernel.ctx.on('intent:expand-archive', expandListener);

    render(<ContextMenu kernel={kernel} />);

    act(() => {
      kernel.ui.openContextMenu({ x: 40, y: 40, targetIds: [archive.id] });
    });

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    const focused = document.activeElement as HTMLButtonElement;
    expect(focused?.getAttribute('role')).toBe('menuitem');
    expect(focused?.textContent).toContain('默认程序打开');
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('快速预览');
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('打开方式');

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('复制创建分支');
    const archiveAction = screen.getByRole('menuitem', { name: /展开压缩包/ });
    expect(screen.getByRole('menuitem', { name: /压缩为 ZIP/ }).compareDocumentPosition(archiveAction)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: /展开压缩包/ }));
    expect(expandListener).toHaveBeenCalledWith({ itemId: 'arc', archivePath: '/a/arc.zip' });

    // Schema toggle displays checked state on blank pane
    act(() => {
      kernel.ui.openContextMenu({ x: 40, y: 40, targetIds: [] });
    });
    const schemaItem = screen.getByRole('menuitem', { name: /切换 Schema 卡片/ });
    expect(schemaItem.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(schemaItem);

    act(() => {
      kernel.ui.openContextMenu({ x: 40, y: 40, targetIds: [] });
    });
    expect(screen.getByRole('menuitem', { name: /切换 Schema 卡片/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('renames nodes via RenameModal and F2 shortcut, and reveals paths via IPC', async () => {
    const kernel = await bootKernel();
    activeKernel = kernel;

    const img = makeItem('hero', 'image', { title: 'hero.png', sourcePath: 'C:/assets/hero.png' });
    const folder = makeItem('refs', 'folder', { title: '参考图', sourcePath: 'C:/assets/refs' });
    kernel.state.commitGraph({ upserts: [img, folder] });

    const revealedPaths: string[] = [];
    const disposeMock = kernel.bridge.setMockHandler(IPC_COMMANDS.FS_REVEAL_ENTRY, (req) => {
      revealedPaths.push(req.path);
      return { revealed: true, path: req.path };
    });

    try {
      render(
        <>
          <ContextMenu kernel={kernel} />
          <RenameModal kernel={kernel} item={img} onClose={() => kernel.ui.closeRenameDialog()} />
        </>,
      );

      // Rename modal trims & commits title
      const input = screen.getByPlaceholderText('输入新名称') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '  banner.png  ' } });
      fireEvent.click(screen.getByRole('button', { name: '确定' }));
      expect(kernel.state.getState().items.get(img.id)?.title).toBe('banner.png');

      // Shared reveal action calls fs:reveal-entry for both files and folders
      act(() => {
        kernel.ui.openContextMenu({ x: 40, y: 40, targetIds: [img.id] });
      });
      fireEvent.click(screen.getByRole('menuitem', { name: /在资源管理器中显示/ }));

      act(() => {
        kernel.ui.openContextMenu({ x: 40, y: 40, targetIds: [folder.id] });
      });
      fireEvent.click(screen.getByRole('menuitem', { name: /在资源管理器中显示/ }));

      expect(revealedPaths).toEqual(['C:/assets/hero.png', 'C:/assets/refs']);

      // F2 opens rename dialog for single selected unlocked node via kernel event
      const openedRenameIds: string[] = [];
      const offRename = kernel.ctx.on('ui:open-rename-dialog', ({ itemId }) => {
        openedRenameIds.push(itemId);
      });
      kernel.state.setSelection([folder.id], false);
      fireEvent.keyDown(window, { key: 'F2' });
      offRename();
      expect(openedRenameIds).toEqual([folder.id]);
    } finally {
      disposeMock();
    }
  });

  it('shows isolated edge context menu with kind switch, label edit, reverse, insert, and delete', async () => {
    const kernel = await bootKernel();
    activeKernel = kernel;

    const a = makeItem('a', 'image', { title: '源图片.png', position: { x: 0, y: 0 } });
    const b = makeItem('b', 'image', { title: '目标图片.png', position: { x: 400, y: 0 } });
    const rel: CanvasRelation = {
      id: 'rel-1',
      sourceId: a.id,
      targetId: b.id,
      kind: 'link',
      label: '初稿',
    };
    kernel.state.commitGraph({ upserts: [a, b], relations: new Map([[rel.id, rel]]) });

    render(
      <>
        <ContextMenu kernel={kernel} />
        <EdgeLabelModal
          kernel={kernel}
          relation={rel}
          onClose={() => kernel.ui.closeEdgeLabelDialog()}
        />
      </>,
    );

    // Edge menu only shows edge-scoped items (no node/canvas items leak)
    act(() => {
      kernel.ui.openContextMenu({ x: 80, y: 80, targetIds: [], targetKind: 'edge', edgeId: rel.id });
    });
    const edgeLabels = getMenuLabels();
    expect(screen.getByText('连线·关联')).toBeInTheDocument();
    expect(screen.getByText('源图片.png → 目标图片.png')).toBeInTheDocument();
    expect(edgeLabels).toContain('设为 关联 (link)');
    expect(edgeLabels).toContain('设为 引用 (reference)');
    expect(edgeLabels).toContain('编辑连线标签');
    expect(edgeLabels).toContain('在连线上插入节点');
    expect(edgeLabels).toContain('反转连线方向');
    expect(edgeLabels).toContain('删除连线');
    expect(edgeLabels).not.toContain('创建副本');
    expect(edgeLabels).not.toContain('按轨道排列');
    expect(edgeLabels).not.toContain('切换 Schema 卡片');

    // Invalid relation kind for image -> image is disabled
    expect(screen.getByRole('menuitem', { name: /设为 包含 \(contains\)/ })).toBeDisabled();

    // Current relation kind is checked
    expect(
      screen.getByRole('menuitem', { name: /设为 关联 \(link\)/ }).getAttribute('aria-checked'),
    ).toBe('true');

    // Switch relation kind
    fireEvent.click(screen.getByRole('menuitem', { name: /设为 衍生 \(derived\)/ }));
    expect(kernel.state.getState().relations.get(rel.id)?.kind).toBe('derived');

    // Edit label via modal
    const labelInput = screen.getByPlaceholderText('例如：参考图、衍生版本') as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: '定稿输出' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(kernel.state.getState().relations.get(rel.id)?.label).toBe('定稿输出');

    // Reverse direction
    act(() => {
      kernel.ui.openContextMenu({ x: 80, y: 80, targetIds: [], targetKind: 'edge', edgeId: rel.id });
    });
    fireEvent.click(screen.getByRole('menuitem', { name: /反转连线方向/ }));
    expect(kernel.state.getState().relations.get(rel.id)?.sourceId).toBe(b.id);
    expect(kernel.state.getState().relations.get(rel.id)?.targetId).toBe(a.id);

    // Trigger label edit dialog from menu via kernel event
    const openedEdgeLabelIds: string[] = [];
    const offEdgeLabel = kernel.ctx.on('ui:open-edge-label-dialog', ({ relationId }) => {
      openedEdgeLabelIds.push(relationId);
    });
    act(() => {
      kernel.ui.openContextMenu({ x: 80, y: 80, targetIds: [], targetKind: 'edge', edgeId: rel.id });
    });
    fireEvent.click(screen.getByRole('menuitem', { name: /编辑连线标签/ }));
    offEdgeLabel();
    expect(openedEdgeLabelIds).toEqual([rel.id]);

    // Delete relation
    act(() => {
      kernel.ui.openContextMenu({ x: 80, y: 80, targetIds: [], targetKind: 'edge', edgeId: rel.id });
    });
    fireEvent.click(screen.getByRole('menuitem', { name: /删除连线/ }));
    expect(kernel.state.getState().relations.has(rel.id)).toBe(false);
  });
});
