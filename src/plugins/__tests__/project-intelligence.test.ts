import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { ProjectCanvasLayer } from '../feature-project-intelligence/components/ProjectCanvasLayer';
import { FrontendKernel } from '@core/kernel';
import {
  DeliveryModal,
  IntelligenceResultsPanel,
  MaterialProgressList,
  MaterialTrackBoard,
  VersionStackPeekPopover,
  computeFolderView,
  featureProjectIntelligencePlugin,
  type ProjectIntelligenceApi,
} from '@plugins/feature-project-intelligence';
import {
  BottomLineagePanel,
  buildBottomLineageSnapshot,
  deriveDirectoryPairs,
} from '@plugins/feature-lineage-tracker';
import { buildMergedLineageGraph } from '../feature-lineage-tracker/logic/intelMerge';
import type { IntelligenceSnapshot } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';

function makeSnapshot(): IntelligenceSnapshot {
  return {
    rootPath: 'P:/Huawei',
    analyzedAtMs: 1_760_000_000_000,
    totalFiles: 12,
    visibleFilesAfterFold: 4,
    files: [
      {
        id: 'f1',
        relPath: '平面设计文件/制作文件/101-拱门-制作文件.cdr',
        folderRelPath: '平面设计文件/制作文件',
        name: '101-拱门-制作文件.cdr',
        ext: 'cdr',
        size: 1000,
        mtimeMs: 200,
        firstSeenMs: 100,
        stage: 'production',
        policy: 'full',
        core: '拱门',
        code: '101',
        version: 0,
        procs: ['制作文件'],
        spec: null,
        isBackup: false,
        isNoise: false,
        isPackage: false,
        materials: ['拱门'],
        materialEvidence: '文件名',
        delivered: true,
        needsReview: false,
      },
    ],
    edges: [],
    materials: [],
    folderFolds: [
      {
        folderRelPath: '平面设计文件/制作文件',
        stage: 'production',
        policy: 'full',
        totalCount: 4,
        visibleCount: 1,
        foldedGroups: [
          {
            primaryRelPath: '平面设计文件/制作文件/101-拱门-制作文件.cdr',
            hiddenRelPaths: [
              '平面设计文件/制作文件/Backup_of_101-拱门-制作文件.cdr',
              '平面设计文件/制作文件/101-拱门-制作文件.png',
            ],
          },
        ],
        atlasGroups: [],
      },
      {
        folderRelPath: 'xuan/301',
        stage: 'render',
        policy: 'passive',
        totalCount: 6,
        visibleCount: 1,
        foldedGroups: [],
        atlasGroups: [
          {
            folderRelPath: 'xuan/301',
            prefix: '01-',
            count: 6,
            coverRelPath: 'xuan/301/01-1.png',
            memberRelPaths: [
              'xuan/301/01-1.png',
              'xuan/301/01-2.png',
              'xuan/301/01-3.png',
              'xuan/301/01-4.png',
              'xuan/301/01-5.png',
              'xuan/301/01-6.png',
            ],
          },
        ],
      },
      {
        folderRelPath: '0',
        stage: 'reference',
        policy: 'ignore',
        totalCount: 2,
        visibleCount: 2,
        foldedGroups: [],
        atlasGroups: [],
      },
      {
        folderRelPath: '导图',
        stage: 'proposal',
        policy: 'passive',
        totalCount: 2,
        visibleCount: 1,
        foldedGroups: [],
        atlasGroups: [],
      },
    ],
    directoryPairs: [],
    staleAlerts: [],
  };
}

describe('feature-project-intelligence', () => {
  it('computes folded views and respects inline expansion for versions and atlases', () => {
    const snap = makeSnapshot();

    // Production folder: folded by default
    const prodFolded = computeFolderView(snap, 'P:\\Huawei\\平面设计文件\\制作文件', true, new Set());
    expect(prodFolded?.stageLabel).toBe('制作');
    expect(prodFolded?.policyLabel).toBe('完整推断');
    expect(prodFolded?.hiddenRelPaths.size).toBe(2);
    expect(prodFolded?.foldHiddenByPrimary.get('平面设计文件/制作文件/101-拱门-制作文件.cdr')).toHaveLength(2);

    // Expanding primary reveals members
    const prodExpanded = computeFolderView(
      snap,
      'P:/Huawei/平面设计文件/制作文件',
      true,
      new Set(['平面设计文件/制作文件/101-拱门-制作文件.cdr']),
    );
    expect(prodExpanded?.hiddenRelPaths.size).toBe(0);

    // Fold mode off reveals everything
    const prodAll = computeFolderView(snap, 'P:/Huawei/平面设计文件/制作文件', false, new Set());
    expect(prodAll?.hiddenRelPaths.size).toBe(0);

    // Render atlas folder
    const xuanFolded = computeFolderView(snap, 'P:/Huawei/xuan/301', true, new Set());
    expect(xuanFolded?.stageLabel).toBe('渲染图');
    expect(xuanFolded?.policyLabel).toBe('被动关联');
    expect(xuanFolded?.hiddenRelPaths.size).toBe(5);
    expect(xuanFolded?.hiddenRelPaths.has('xuan/301/01-1.png')).toBe(false);
    expect(xuanFolded?.hiddenRelPaths.has('xuan/301/01-6.png')).toBe(true);

    // Expand atlas
    const xuanExpanded = computeFolderView(snap, 'P:/Huawei/xuan/301', true, new Set(['xuan/301/01-1.png']));
    expect(xuanExpanded?.hiddenRelPaths.size).toBe(0);

    // Ignore & proposal role labels
    const refView = computeFolderView(snap, 'P:/Huawei/0', true, new Set());
    expect(refView?.stageLabel).toBe('参考素材');
    expect(refView?.policyLabel).toBe('不推断');
    const propView = computeFolderView(snap, 'P:/Huawei/导图', true, new Set());
    expect(propView?.stageLabel).toBe('审阅导图');
    expect(propView?.policyLabel).toBe('被动关联');
  });

  it('mounts cleanly, reacts to intel:snapshot-ready, and cleans up on disable', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi | undefined;
    expect(api).toBeDefined();
    expect(kernel.ui.getSnapshot().toolbarActions.some((a) => a.id.includes('fold-mode'))).toBe(true);
    expect(kernel.ui.getSnapshot().contextMenuItems.some((c) => c.id === 'intel-folder-rule')).toBe(true);

    const snap = makeSnapshot();
    kernel.ctx.emit('intel:snapshot-ready', { rootPath: snap.rootPath, snapshot: snap });
    expect(api?.getSnapshot()?.totalFiles).toBe(12);

    api?.toggleFoldGroup('xuan/301/01-1.png');
    expect(api?.isFoldGroupExpanded('xuan/301/01-1.png')).toBe(true);

    api?.openRuleModal('P:/Huawei/0', '0');
    expect(api?.getRuleModalTarget()?.folderRelPath).toBe('0');
    api?.closeRuleModal();
    expect(api?.getRuleModalTarget()).toBeNull();
    expect(kernel.ui.getSnapshot().canvasOverlays.find((o) => o.id.includes('track-board'))?.space).toBe('world');
    expect(kernel.ui.getSnapshot().leftTreeTabs).toEqual([]);

    await kernel.disablePlugin(featureProjectIntelligencePlugin.manifest.id);
    expect(kernel.ui.getSnapshot().toolbarActions).toEqual([]);
    expect(kernel.ui.getSnapshot().canvasOverlays).toEqual([]);
    expect(kernel.ui.getSnapshot().leftTreeTabs).toEqual([]);
    expect(kernel.ui.getSnapshot().contextMenuItems).toEqual([]);
    expect(kernel.ui.getSnapshot().omniModals).toEqual([]);

    kernel.dispose();
  });

  it('filters files by material lens including sub-materials and renders MaterialProgressList', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    snap.files.push({
      id: 'f2',
      relPath: '平面设计文件/制作文件/102-能量加油站-制作文件.cdr',
      folderRelPath: '平面设计文件/制作文件',
      name: '102-能量加油站-制作文件.cdr',
      ext: 'cdr',
      size: 1000,
      mtimeMs: 300,
      firstSeenMs: 250,
      stage: 'production',
      policy: 'full',
      core: '能量加油站',
      code: '102',
      version: 0,
      procs: ['制作文件'],
      spec: null,
      isBackup: false,
      isNoise: false,
      isPackage: false,
      materials: ['能量加油站卡片'],
      materialEvidence: '文件名',
      delivered: false,
      needsReview: true,
    });
    snap.materials = [
      {
        name: '拱门',
        code: '101',
        isAuxiliary: false,
        subMaterials: [],
        fileCount: 1,
        hasDesign: true,
        hasProduction: true,
        hasOrder: true,
        delivered: true,
        needsReview: false,
        latestDesignRelPath: '平面设计文件/101-拱门.cdr',
        latestProductionRelPath: '平面设计文件/制作文件/101-拱门-制作文件.cdr',
        latestOrderRelPath: '平面设计文件/制作文件/下单文件/101-拱门_转曲X4.cdr',
        fileRelPaths: ['平面设计文件/制作文件/101-拱门-制作文件.cdr'],
        branches: [],
      },
      {
        name: '能量加油站',
        code: '102',
        isAuxiliary: false,
        subMaterials: ['能量加油站卡片'],
        fileCount: 1,
        hasDesign: true,
        hasProduction: true,
        hasOrder: false,
        delivered: false,
        needsReview: true,
        latestDesignRelPath: null,
        latestProductionRelPath: '平面设计文件/制作文件/102-能量加油站-制作文件.cdr',
        latestOrderRelPath: null,
        fileRelPaths: ['平面设计文件/制作文件/102-能量加油站-制作文件.cdr'],
        branches: [],
      },
      {
        name: 'LOGO',
        code: null,
        isAuxiliary: true,
        subMaterials: [],
        fileCount: 1,
        hasDesign: true,
        hasProduction: false,
        hasOrder: false,
        delivered: false,
        needsReview: false,
        latestDesignRelPath: '平面设计文件/LOGO.psd',
        latestProductionRelPath: null,
        latestOrderRelPath: null,
        fileRelPaths: ['平面设计文件/LOGO.psd'],
        branches: [],
      },
    ];

    api.setSnapshot(snap);

    // Pure lens computation matches sub-material files
    const lensView = computeFolderView(
      snap,
      'P:/Huawei/平面设计文件/制作文件',
      true,
      new Set(),
      '能量加油站',
    );
    expect(lensView?.lensMatchedRelPaths.has('平面设计文件/制作文件/102-能量加油站-制作文件.cdr')).toBe(true);
    expect(lensView?.lensMatchedRelPaths.has('平面设计文件/制作文件/101-拱门-制作文件.cdr')).toBe(false);

    // Render MaterialProgressList
    render(createElement(MaterialProgressList, { ctx: kernel.ctx }));
    expect(screen.getByText('拱门')).toBeInTheDocument();
    expect(screen.getByText('能量加油站')).toBeInTheDocument();
    expect(screen.queryByText('LOGO')).not.toBeInTheDocument(); // folded under auxiliary

    // Click material to enable lens
    fireEvent.click(screen.getByText('能量加油站'));
    expect(api.getActiveMaterialLens()).toBe('能量加油站');
    expect(screen.getByTestId('active-lens-banner')).toBeInTheDocument();

    // Press Escape to clear lens
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(api.getActiveMaterialLens()).toBeNull();

    // Double-click production slot opens file with OS default app
    const archRow = screen.getByText('拱门').closest('[data-material-name="拱门"]')!;
    const prodBtn = archRow.querySelector('button[title^="制："]')!;
    fireEvent.doubleClick(prodBtn);
    expect(invokeSpy).toHaveBeenCalledWith(IPC_COMMANDS.FS_OPEN_ENTRY, {
      path: expect.stringContaining('101-拱门-制作文件.cdr'),
    });

    // Status filter
    fireEvent.click(screen.getByRole('button', { name: /复核 1/ }));
    expect(screen.queryByText('拱门')).not.toBeInTheDocument();
    expect(screen.getByText('能量加油站')).toBeInTheDocument();

    cleanup();
    kernel.dispose();
  });

  it('merges inferred disk evolution chains into BottomLineagePanel with confirm/reject actions', async () => {
    const snap = makeSnapshot();
    snap.files = [
      {
        ...snap.files[0]!,
        id: 'm1',
        relPath: '平面设计文件/制作文件/601-麦标手卡.cdr',
        folderRelPath: '平面设计文件/制作文件',
        name: '601-麦标手卡.cdr',
      },
      {
        ...snap.files[0]!,
        id: 'm2',
        relPath: '平面设计文件/制作文件/未下单/二次下单文件/601-手卡.jpg',
        folderRelPath: '平面设计文件/制作文件/未下单/二次下单文件',
        name: '601-手卡.jpg',
        ext: 'jpg',
      },
      {
        ...snap.files[0]!,
        id: 'm3',
        relPath: '平面设计文件/制作文件/未下单/二次下单文件/圣/602-麦标.jpg',
        folderRelPath: '平面设计文件/制作文件/未下单/二次下单文件/圣',
        name: '602-麦标.jpg',
        ext: 'jpg',
      },
    ];
    snap.edges = [
      {
        sourceRelPath: '平面设计文件/制作文件/601-麦标手卡.cdr',
        targetRelPath: '平面设计文件/制作文件/未下单/二次下单文件/601-手卡.jpg',
        kind: 'split',
        confidence: 'inferred',
        evidence: '父物料/组合文件 + 时间',
      },
      {
        sourceRelPath: '平面设计文件/制作文件/601-麦标手卡.cdr',
        targetRelPath: '平面设计文件/制作文件/未下单/二次下单文件/圣/602-麦标.jpg',
        kind: 'split',
        confidence: 'confirmed',
        evidence: '用户确认',
      },
    ];

    const merged = buildMergedLineageGraph(
      new Map(),
      new Map(),
      snap,
      [],
      '平面设计文件/制作文件/601-麦标手卡.cdr',
    );
    expect(merged.resolvedSelectedIds).toEqual(['intel-file:平面设计文件/制作文件/601-麦标手卡.cdr']);
    const lineageSnap = buildBottomLineageSnapshot(
      merged.items,
      merged.relations,
      merged.resolvedSelectedIds[0]!,
    );
    expect(lineageSnap.edges).toHaveLength(2);
    const pairs = deriveDirectoryPairs(merged.items, merged.relations);
    expect(pairs).toHaveLength(2);

    const onConfirm = vi.fn();
    const onReject = vi.fn();
    render(
      createElement(BottomLineagePanel, {
        items: merged.items,
        relations: merged.relations,
        selectedIds: merged.resolvedSelectedIds,
        pinnedCenterId: null,
        compareIds: [],
        height: 260,
        onHeightChange: () => {},
        onClose: () => {},
        onPinCenter: () => {},
        onLocateItem: () => {},
        onAddCompare: () => {},
        onRemoveCompare: () => {},
        onUpdateRelation: () => {},
        onRemoveRelation: () => {},
        onCreateRelation: () => {},
        intelEdgeMeta: merged.intelEdgeMeta,
        onConfirmIntelEdge: onConfirm,
        onRejectIntelEdge: onReject,
      }),
    );

    const confirmBtn = screen.getByRole('button', { name: '✓ 确认' });
    fireEvent.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledWith(
      '平面设计文件/制作文件/601-麦标手卡.cdr',
      '平面设计文件/制作文件/未下单/二次下单文件/601-手卡.jpg',
      'split',
    );

    const rejectBtns = screen.getAllByRole('button', { name: '× 拒绝' });
    fireEvent.click(rejectBtns[0]!);
    expect(onReject).toHaveBeenCalledTimes(1);

    // Verify plugin API updates overrides and invokes INTEL_SET_CONFIG
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });
    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    api.setSnapshot(snap);
    await api.rejectEdge(
      '平面设计文件/制作文件/601-麦标手卡.cdr',
      '平面设计文件/制作文件/未下单/二次下单文件/601-手卡.jpg',
    );
    expect(invokeSpy).toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_SET_CONFIG,
      expect.objectContaining({
        rootPath: 'P:/Huawei',
        config: expect.objectContaining({
          overrides: expect.objectContaining({
            rejectedEdges: expect.arrayContaining([
              expect.objectContaining({
                targetRelPath: '平面设计文件/制作文件/未下单/二次下单文件/601-手卡.jpg',
              }),
            ]),
          }),
        }),
      }),
    );

    cleanup();
    kernel.dispose();
  });

  it('keeps separate decisions for each meaning of the same file pair',async()=>{
    const kernel=new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({loadConfig:false});
    try{
      const api=kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
      const snap=makeSnapshot();
      kernel.state.setWorkspaceMeta('test',snap.rootPath);
      api.setSnapshot(snap);
      vi.spyOn(kernel.bridge,'invoke').mockResolvedValue(snap);
      const dirty=vi.fn();
      const unsubscribe=kernel.state.subscribeNonViewport(dirty);
      await api.confirmEdge('draft','output','export');
      await api.confirmEdge('draft','output','derive');
      await api.rejectEdge('draft','output','derive');
      expect(dirty).toHaveBeenCalled();
      expect(api.getConfig().overrides.confirmedEdges.map(e=>e.kind)).toEqual(['export']);
      expect(api.getConfig().overrides.rejectedEdges.map(e=>e.kind)).toEqual(['derive']);
      expect(kernel.state.undo()).toBe(true);
      expect(api.getConfig().overrides.confirmedEdges).toHaveLength(2);
      const file=snap.files.find(f=>!f.isNoise&&!f.isBackup)!;
      await api.appendMaterial(file.relPath,'新物料');
      expect(api.getConfig().overrides.fileMaterials[file.relPath]).toEqual([...file.materials,'新物料']);
      kernel.state.undo();
      expect(api.getConfig().overrides.fileMaterials[file.relPath]).toBeUndefined();
      unsubscribe();
    }finally{kernel.dispose()}
  });

  it('records delivery snapshots, persists config in WorkspaceDocument, and renders DeliveryModal', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    api.setSnapshot(snap);

    // Record first delivery via API
    const rec = await api.recordDelivery({
      kind: 'factory_order',
      recipient: '木质厂',
      note: '第一批',
      relPaths: ['平面设计文件/制作文件/101-拱门-制作文件.cdr'],
    });
    expect(rec).not.toBeNull();
    expect(rec?.files[0]).toEqual({
      relPath: '平面设计文件/制作文件/101-拱门-制作文件.cdr',
      mtimeMs: 200,
      size: 1000,
    });
    expect(api.getRecentRecipients()).toEqual(['木质厂']);
    expect(invokeSpy).toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_SET_CONFIG,
      expect.objectContaining({ rootPath: 'P:/Huawei' }),
    );

    // Persisted in WorkspaceDocument round-trip
    const savedDoc = kernel.state.toWorkspaceDocument();
    expect(savedDoc.intelligence?.deliveries).toHaveLength(1);
    expect(savedDoc.intelligence?.deliveries[0]?.recipient).toBe('木质厂');

    kernel.state.clearWorkspace();
    expect(kernel.state.toWorkspaceDocument().intelligence).toBeUndefined();
    kernel.state.loadWorkspaceDocument(savedDoc);
    expect(kernel.state.getState().intelligence?.deliveries).toHaveLength(1);

    // Render DeliveryModal, pick recent recipient, submit
    act(() => {
      api.openDeliveryModal(['平面设计文件/制作文件/101-拱门-制作文件.cdr'], '拱门');
    });
    render(createElement(DeliveryModal, { ctx: kernel.ctx }));
    expect(screen.getByRole('dialog', { name: '记录发出或确认' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '木质厂' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认记录' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.getDeliveryModalTarget()).toBeNull();
    expect(api.getConfig().deliveries).toHaveLength(2);

    cleanup();
    kernel.dispose();
  });

  it('renders alias suggestions and applies mergeMaterialAlias via INTEL_SET_CONFIG', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    snap.aliasSuggestions = [
      {
        sourceName: '华为1024食堂桁架',
        targetName: '食堂桁架',
        reason: '相同后缀物料名',
        score: 85,
      },
    ];
    api.setSnapshot(snap);

    render(createElement(MaterialProgressList, { ctx: kernel.ctx }));
    expect(screen.getByTestId('alias-suggestions-box')).toBeInTheDocument();
    expect(screen.getByText('华为1024食堂桁架 → 食堂桁架')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '合并' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(invokeSpy).toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_SET_CONFIG,
      expect.objectContaining({
        config: expect.objectContaining({
          overrides: expect.objectContaining({
            materialAliases: { 华为1024食堂桁架: '食堂桁架' },
          }),
        }),
      }),
    );

    cleanup();
    kernel.dispose();
  });

  it('renders MaterialTrackBoard as stage swimlanes with material highlight chips, context menu, and merge', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    snap.files.push({
      id: 'f2',
      relPath: '平面设计文件/102-海报.psd',
      folderRelPath: '平面设计文件',
      name: '102-海报.psd',
      ext: 'psd',
      size: 2000,
      mtimeMs: 300,
      firstSeenMs: 200,
      stage: 'design',
      policy: 'full',
      core: '海报',
      code: '102',
      version: 0,
      procs: [],
      spec: null,
      isBackup: false,
      isNoise: false,
      isPackage: false,
      materials: ['海报'],
      materialEvidence: '文件名',
      delivered: false,
      needsReview: false,
    });
    snap.materials = [
      {
        name: '拱门',
        code: '101',
        isAuxiliary: false,
        subMaterials: [],
        fileCount: 1,
        hasDesign: false,
        hasProduction: true,
        hasOrder: false,
        delivered: true,
        needsReview: false,
        latestDesignRelPath: null,
        latestProductionRelPath: '平面设计文件/制作文件/101-拱门-制作文件.cdr',
        latestOrderRelPath: null,
        fileRelPaths: ['平面设计文件/制作文件/101-拱门-制作文件.cdr'],
        branches: [],
      },
      {
        name: '海报',
        code: '102',
        isAuxiliary: false,
        subMaterials: [],
        fileCount: 1,
        hasDesign: true,
        hasProduction: false,
        hasOrder: false,
        delivered: false,
        needsReview: false,
        latestDesignRelPath: '平面设计文件/102-海报.psd',
        latestProductionRelPath: null,
        latestOrderRelPath: null,
        fileRelPaths: ['平面设计文件/102-海报.psd'],
        branches: [],
      },
    ];
    snap.aliasSuggestions = [
      {
        sourceName: '门头',
        targetName: '拱门',
        reason: '常见同义词',
        score: 90,
      },
    ];
    api.setSnapshot(snap);

    // Hidden while in spatial mode
    const { rerender } = render(createElement(MaterialTrackBoard, { ctx: kernel.ctx }));
    expect(screen.queryByTestId('material-track-board')).not.toBeInTheDocument();

    // Switch to track board mode
    act(() => {
      api.setCanvasDisplayMode('tracks');
    });
    rerender(createElement(MaterialTrackBoard, { ctx: kernel.ctx }));
    expect(screen.getByTestId('material-track-board')).toBeInTheDocument();
    expect(screen.getByText('拱门')).toBeInTheDocument();
    expect(screen.getByText('101-拱门-制作文件.cdr')).toBeInTheDocument();
    expect(document.querySelector('[data-track-stage="design"]')).not.toBeNull();
    expect(document.querySelector('[data-track-stage="production"]')).not.toBeNull();
    expect(document.querySelector('[data-track-stage="order"]')).not.toBeNull();

    // Material chip highlights matching cards and dims non-matching ones
    fireEvent.click(screen.getByRole('button', { name: '拱门' }));
    expect(api.getFolderView('P:/Huawei/平面设计文件/制作文件')?.lensMatchedRelPaths.has(snap.files[0]!.relPath)).toBe(true);
    const fileCard = screen
      .getByText('101-拱门-制作文件.cdr')
      .closest('[data-track-file="平面设计文件/制作文件/101-拱门-制作文件.cdr"]')!;
    const posterCard = screen
      .getByText('102-海报.psd')
      .closest('[data-track-file="平面设计文件/102-海报.psd"]')!;
    expect(fileCard).toHaveClass('is-highlighted');
    expect(posterCard).toHaveClass('is-dimmed');

    // Click chip again clears highlight
    fireEvent.click(screen.getByRole('button', { name: '拱门' }));
    expect(api.getActiveMaterialLens()).toBeNull();
    expect(posterCard).not.toHaveClass('is-dimmed');

    // Click file card inspects it for bottom lineage
    fireEvent.click(fileCard);
    expect(api.getInspectedFileRelPath()).toBe('平面设计文件/制作文件/101-拱门-制作文件.cdr');

    // Double-click opens in OS default app
    fireEvent.doubleClick(fileCard);
    expect(invokeSpy).toHaveBeenCalledWith(IPC_COMMANDS.FS_OPEN_ENTRY, {
      path: expect.stringContaining('101-拱门-制作文件.cdr'),
    });

    // Right-click opens minimal context menu with delivery, locate, and lens actions
    fireEvent.contextMenu(fileCard);
    expect(screen.getByTestId('track-card-context-menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '记录发出 / 客户确认…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '在空间目录中定位文件夹' })).toBeInTheDocument();

    // The directory and the track layer stay visible together.
    fireEvent.click(screen.getByRole('menuitem', { name: '在空间目录中透镜高亮「拱门」' }));
    expect(api.getCanvasDisplayMode()).toBe('tracks');
    expect(api.getActiveMaterialLens()).toBe('拱门');

    // Click alias merge suggestion
    fireEvent.click(screen.getByRole('button', { name: '合并' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(invokeSpy).toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_SET_CONFIG,
      expect.objectContaining({
        config: expect.objectContaining({
          overrides: expect.objectContaining({
            materialAliases: { 门头: '拱门' },
          }),
        }),
      }),
    );

    cleanup();
    kernel.dispose();
  });

  it('renders stacked deck cards and opens VersionStackPeekPopover from the version badge', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    snap.materials = [
      {
        name: '拱门',
        code: '101',
        isAuxiliary: false,
        subMaterials: [],
        fileCount: 3,
        hasDesign: false,
        hasProduction: true,
        hasOrder: false,
        delivered: true,
        needsReview: false,
        latestDesignRelPath: null,
        latestProductionRelPath: '平面设计文件/制作文件/101-拱门-制作文件.cdr',
        latestOrderRelPath: null,
        fileRelPaths: ['平面设计文件/制作文件/101-拱门-制作文件.cdr'],
        branches: [],
      },
    ];
    api.setSnapshot(snap);
    act(() => {
      api.setCanvasDisplayMode('tracks');
    });

    render(
      createElement(
        'div',
        null,
        createElement(MaterialTrackBoard, { ctx: kernel.ctx }),
        createElement(VersionStackPeekPopover, { ctx: kernel.ctx }),
      ),
    );

    const fileCard = screen
      .getByText('101-拱门-制作文件.cdr')
      .closest('[data-track-file="平面设计文件/制作文件/101-拱门-制作文件.cdr"]')!;
    expect(fileCard).toHaveClass('is-stacked');
    expect(fileCard).toHaveAttribute('data-stacked', 'true');

    fireEvent.click(screen.getByRole('button', { name: '相关文件 3' }));
    const popover = screen.getByTestId('version-stack-peek');
    expect(popover).toBeInTheDocument();
    expect(screen.getByText('当前最新')).toBeInTheDocument();
    expect(popover.querySelectorAll('.fl-cover-slot')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: '上一张' }));
    expect(screen.getByText('同名导出')).toBeInTheDocument();
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    fireEvent.keyDown(popover.querySelector('.fl-cover-face')!, { key:'Home' });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    const backupRow = screen.getByRole('button', { name:'Backup_of_101-拱门-制作文件.cdr' });
    fireEvent.click(backupRow);
    expect(backupRow).toHaveAttribute('aria-pressed','true');
    expect(screen.getByText('自动备份')).toBeInTheDocument();
    expect(api.getInspectedFileRelPath()).toBe(
      '平面设计文件/制作文件/Backup_of_101-拱门-制作文件.cdr',
    );

    // Double-clicking the active cover opens its file.
    fireEvent.doubleClick(backupRow);
    expect(invokeSpy).toHaveBeenCalledWith(IPC_COMMANDS.FS_OPEN_ENTRY, {
      path: expect.stringContaining('Backup_of_101-拱门-制作文件.cdr'),
    });

    // Footer button toggles fold group expansion in directory
    fireEvent.click(screen.getByRole('button', { name: '展开此组' }));
    expect(api.isFoldGroupExpanded('平面设计文件/制作文件/101-拱门-制作文件.cdr')).toBe(true);
    expect(screen.getByRole('button', { name: '收起此组' })).toBeInTheDocument();

    // Escape closes the popover
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByTestId('version-stack-peek')).not.toBeInTheDocument();

    cleanup();
    kernel.dispose();
  });

  it('places, moves and retracts a temporary version without changing the saved canvas', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    const group = snap.folderFolds[0]!.foldedGroups[0]!;
    const member = group.hiddenRelPaths[0]!;
    snap.files.push({ ...snap.files[0]!, id: 'backup', relPath: member, name: 'backup.cdr', isBackup: true, materials: [] });
    api.setSnapshot(snap);
    const canvas = {
      bounds: () => new DOMRect(50, 50, 800, 600),
      toWorld: ({ x, y }: { x: number; y: number }) => ({ x: (x - 50) / 2, y: (y - 50) / 2 }),
    };
    const open = () => act(() => api.openVersionPeek({
      ...group, memberRelPaths: group.hiddenRelPaths, title: '拱门', anchorX: 100, anchorY: 100,
    }));
    const graph = kernel.state.getState();
    const { container } = render(createElement(ProjectCanvasLayer, { ctx: kernel.ctx, canvas }));
    open();
    const row = screen.getByRole('button',{name:'backup.cdr'});
    const drag = (node: Element, x: number, y: number) => {
      fireEvent.pointerDown(node, { button: 0, clientX: 100, clientY: 100, pointerId: 5 });
      fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 5 });
      fireEvent.pointerUp(window, { clientX: x, clientY: y, pointerId: 5 });
    };
    drag(row, 900, 400);
    expect(container.querySelector('[data-loose-file]')).toBeNull();
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 6 });
    fireEvent.pointerMove(window, { clientX: 450, clientY: 350, pointerId: 6 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(window, { clientX: 450, clientY: 350, pointerId: 6 });
    expect(container.querySelector('[data-loose-file]')).toBeNull();
    expect(api.getVersionPeekTarget()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '网格' }));
    drag(screen.getByRole('button', { name: 'backup.cdr' }), 450, 350);
    const card = container.querySelector('[data-loose-file]')!;
    expect(card).toHaveAttribute('data-loose-file', member);
    expect(card).toHaveStyle({ left: '110px', top: '79px' });
    expect(api.getVersionPeekTarget()).toBeNull();
    expect(api.isFoldGroupExpanded(group.primaryRelPath)).toBe(false);
    drag(card, 160, 160);
    expect(card).toHaveStyle({ left: '140px', top: '109px' });
    act(() => api.setCanvasDisplayMode('tracks'));
    const board = screen.getByTestId('material-track-board');
    expect(board).not.toHaveClass('nowheel');
    expect(board.querySelector('[data-track-file]')).toHaveAttribute('data-canvas-drag-source');
    const anchor = board.closest('.fl-track-anchor')!;
    expect(anchor).toHaveStyle({ left: '-80px', top: '0px' });
    drag(board.querySelector('.fl-track-title')!, 300, 300);
    expect(anchor).toHaveStyle({ left: '-80px', top: '0px' });
    expect(card).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收回' }));
    expect(container.querySelector('[data-loose-file]')).toBeNull();
    open();
    expect(screen.getByRole('button', { name: '网格', pressed: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'backup.cdr'}));
    fireEvent.click(screen.getByRole('button', { name: '堆叠' }));
    expect(screen.getByRole('button', { name: 'backup.cdr', pressed: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '单独显示' }));
    const folder = 'P:/Huawei/平面设计文件/制作文件';
    expect(api.getFolderView(folder)?.hiddenRelPaths).toEqual(new Set([group.hiddenRelPaths[1]]));
    expect(api.getFileStatus(member)?.materials).toEqual(['拱门']);
    expect(container.querySelectorAll('[data-track-material="拱门"] [data-track-file]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-track-file]')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '跟随折叠' }));
    expect(api.getFolderView(folder)?.hiddenRelPaths.has(member)).toBe(true);
    expect(container.querySelectorAll('[data-track-file]')).toHaveLength(1);
    act(() => api.setFoldMode(false));
    expect(container.querySelectorAll('[data-track-file]')).toHaveLength(2);
    expect(container.querySelector('[data-stacked="true"]')).toBeNull();
    act(() => api.setFoldMode(true));
    fireEvent.click(screen.getByRole('button', { name: '放到画布' }));
    expect(container.querySelector('[data-loose-file]')).toHaveAttribute('data-loose-file', member);
    act(() => {
      api.toggleSeparateMember(member);
      api.toggleFoldGroup(group.primaryRelPath);
      api.setActiveMaterialLens('拱门');
      api.setSnapshot({ ...snap, rootPath: 'P:/another' });
    });
    expect(container.querySelector('[data-loose-file]')).toBeNull();
    expect(api.getSeparateMembers().size).toBe(0);
    expect(api.isFoldGroupExpanded(group.primaryRelPath)).toBe(false);
    expect(api.getActiveMaterialLens()).toBeNull();
    expect(kernel.state.getState().items).toBe(graph.items);
    expect(kernel.state.getState().relations).toBe(graph.relations);
    cleanup();
    kernel.dispose();
  });

  it('stays opt-in by default on load and enables/analyzes when switching to tracks or toggling on', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const invokeSpy = vi.spyOn(kernel.bridge, 'invoke');
    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;

    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: '测试项目',
      rootPath: 'P:/DemoProject',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1280,
        height: 720,
        bounds: { minX: 0, minY: 0, maxX: 1280, maxY: 720 },
      },
      items: [],
      relations: [],
      savedAt: new Date().toISOString(),
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.isEnabled()).toBe(false);
    expect(invokeSpy).not.toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_ANALYZE_PROJECT,
      expect.anything(),
    );

    invokeSpy.mockClear();
    act(() => {
      api.setCanvasDisplayMode('tracks');
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.isEnabled()).toBe(true);
    expect(invokeSpy).toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_GET_SNAPSHOT,
      expect.objectContaining({ rootPath: 'P:/DemoProject' }),
    );
    expect(invokeSpy).toHaveBeenCalledWith(
      IPC_COMMANDS.INTEL_ANALYZE_PROJECT,
      expect.objectContaining({ rootPath: 'P:/DemoProject' }),
    );

    // Manual fold / separate adjustments persist into WorkspaceDocument and survive re-analysis.
    api.toggleSeparateMember('平面设计文件/制作文件/old.cdr');
    api.toggleFoldGroup('平面设计文件/制作文件/latest.cdr');
    const doc = kernel.state.toWorkspaceDocument();
    expect(doc.intelligence?.enabled).toBe(true);
    expect(doc.intelligence?.separateMembers).toContain('平面设计文件/制作文件/old.cdr');
    expect(doc.intelligence?.expandedFoldKeys).toContain('平面设计文件/制作文件/latest.cdr');

    kernel.dispose();
  });

  it('falls back to rendering auxiliary/other-stage materials as tracks when no core stage exists', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    snap.files = [
      {
        id: 'u1',
        relPath: '海报合集/春季活动海报.psd',
        folderRelPath: '海报合集',
        name: '春季活动海报.psd',
        ext: 'psd',
        size: 2048,
        mtimeMs: 500,
        firstSeenMs: 400,
        stage: 'other',
        policy: 'full',
        core: '春季活动海报',
        code: null,
        version: 0,
        procs: [],
        spec: null,
        isBackup: false,
        isNoise: false,
        isPackage: false,
        materials: ['春季活动海报'],
        materialEvidence: '文件名',
        delivered: false,
        needsReview: false,
      },
    ];
    snap.materials = [
      {
        name: '春季活动海报',
        code: null,
        isAuxiliary: true,
        subMaterials: [],
        fileCount: 1,
        hasDesign: false,
        hasProduction: false,
        hasOrder: false,
        delivered: false,
        needsReview: false,
        latestDesignRelPath: null,
        latestProductionRelPath: null,
        latestOrderRelPath: null,
        fileRelPaths: ['海报合集/春季活动海报.psd'],
        branches: [],
      },
    ];
    snap.folderFolds = [];
    api.setSnapshot(snap);
    act(() => {
      api.setCanvasDisplayMode('tracks');
    });

    render(createElement(MaterialTrackBoard, { ctx: kernel.ctx }));
    expect(document.querySelector('[data-track-stage="other"]')).not.toBeNull();
    expect(screen.getByText('未分阶段')).toBeInTheDocument();
    expect(screen.getByText('春季活动海报')).toBeInTheDocument();
    expect(screen.getByText('春季活动海报.psd')).toBeInTheDocument();
    expect(screen.queryByText('暂无文件')).not.toBeInTheDocument();

    cleanup();
    kernel.dispose();
  });

  it('registers and renders IntelligenceResultsPanel with folded groups, edges, materials, and folders', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureProjectIntelligencePlugin);
    await kernel.boot({ loadConfig: false });

    const panel = kernel.ui
      .getSnapshot()
      .sidebarPanels.find((p) => p.id === 'feature-project-intelligence-results');
    expect(panel?.title).toBe('分析结果');

    const api = kernel.ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    const snap = makeSnapshot();
    snap.edges = [
      {
        sourceRelPath: '平面设计文件/制作文件/资源 9@10x.jpg',
        targetRelPath: '平面设计文件/制作文件/资源 9@10x.png',
        kind: 'version',
        confidence: 'inferred',
        evidence: '视觉一致 (差异 0.0%)',
      },
    ];
    snap.materials = [
      {
        name: '拱门',
        code: '101',
        isAuxiliary: false,
        subMaterials: [],
        fileCount: 3,
        hasDesign: true,
        hasProduction: true,
        hasOrder: false,
        delivered: false,
        needsReview: false,
        latestDesignRelPath: null,
        latestProductionRelPath: null,
        latestOrderRelPath: null,
        fileRelPaths: ['平面设计文件/制作文件/101-拱门-制作文件.cdr'],
        branches: [],
      },
    ];
    api.setSnapshot(snap);

    render(createElement(IntelligenceResultsPanel, { ctx: kernel.ctx }));
    expect(screen.getByTestId('intelligence-results-panel')).toBeInTheDocument();
    expect(screen.getByText('101-拱门-制作文件.cdr')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('intel-tab-edges'));
    expect(screen.getByText(/视觉一致/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('intel-tab-materials'));
    expect(screen.getByText('拱门')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('intel-tab-folders'));
    expect(screen.getByText('平面设计文件/制作文件')).toBeInTheDocument();

    cleanup();
    kernel.dispose();
  });
});
