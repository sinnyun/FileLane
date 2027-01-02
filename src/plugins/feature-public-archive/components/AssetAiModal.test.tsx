import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { AssetAiConfig, AssetAiStatusSnapshot, AssetVaultFacets } from '@shared/protocol';
import { IPC_COMMANDS } from '@shared/protocol';
import { DEFAULT_AI_CONFIG, type AssetAiController } from '../logic/aiClient';
import { AssetAiModal } from './AssetAiModal';

const kernels: FrontendKernel[] = [];

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  vi.restoreAllMocks();
});

function createContext() {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd: string, req?: unknown) => {
    const payload = req as { action?: string } | undefined;
    if (cmd === IPC_COMMANDS.ASSET_VAULT_AI_TOOLS && payload?.action === 'read') {
      return {
        policy: { groups: [], categories: [], excluded: [], useExamples: false },
        members: [],
        captions: 2,
        missing: 3,
        sparse: 1,
        aligned: 0,
      };
    }
    return {};
  });
  return kernel.ctx;
}

function createController(overrides: Partial<AssetAiController> = {}): AssetAiController {
  const config: AssetAiConfig = { ...DEFAULT_AI_CONFIG, ...(overrides.config ?? {}) };
  const status: AssetAiStatusSnapshot = {
    vaultId: 'v1',
    runId: null,
    running: false,
    paused: false,
    processed: 0,
    total: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    recentRuns: [],
    counts: {
      totalEntries: 10,
      l1Ready: 4,
      l2Ready: 0,
      unindexed: 6,
      embeddingReady: 4,
      imageReady: 0,
      failed: 2,
      pendingSuggestions: 0,
    },
    ...(overrides.status ?? {}),
  };
  return {
    vaultId: 'v1',
    isDesktop: true,
    config,
    status,
    progress: null,
    probe: null,
    busy: false,
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    saveConfig: vi.fn(async (next) => next),
    probeLmStudio: vi.fn().mockResolvedValue({
      lmstudioInstalled: false,
      serverReachable: false,
      models: [],
    }),
    startIndex: vi.fn().mockResolvedValue({ ...status, running: true }),
    control: vi.fn().mockResolvedValue(status),
    rollback: vi.fn().mockResolvedValue(0),
    maintainFolders: vi.fn(),
    review: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    ...overrides,
  };
}

const sampleFacets = {
  vaultId: 'v1',
  sources: [{ id: 'src-1', name: '设计素材', rootPath: 'D:/Assets', mode: 'indexed', count: 10 }],
  virtualFolders: [],
} as unknown as AssetVaultFacets;

describe('AssetAiModal guided UX', () => {
  it('shows 3-step onboarding for newcomers and guides recovery when local service is offline', async () => {
    const ctx = createContext();
    const ai = createController();
    render(<AssetAiModal ctx={ctx} ai={ai} open onClose={vi.fn()} />);

    expect(screen.getByText('开启 AI 智能资产库')).toBeVisible();
    expect(screen.getByRole('list', { name: '上手步骤' })).toBeVisible();
    expect(screen.getByRole('tab', { name: '概览' })).toBeVisible();
    expect(screen.getByRole('tab', { name: '整理建议' })).toBeVisible();
    expect(screen.getByRole('tab', { name: '模型设置' })).toBeVisible();
    expect(screen.getByRole('tab', { name: '规则与维护' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '自动检测本地 AI' }));
    await screen.findByText('本地服务尚未连接');
    expect(screen.getByText(/打开 LM Studio/)).toBeVisible();
  });

  it('allows switching organize mode directly from overview, retrying failures, and jumping to config or folder maintenance', async () => {
    const ctx = createContext();
    const ai = createController({
      config: { ...DEFAULT_AI_CONFIG, lightVisionModel: 'qwen-vl', embeddingModel: 'bge-m3' },
    });
    render(<AssetAiModal ctx={ctx} ai={ai} facets={sampleFacets} open onClose={vi.fn()} />);

    // Quick retry failed button is surfaced directly on Overview
    fireEvent.click(screen.getByRole('button', { name: '重试失败项（2）' }));
    await waitFor(() => expect(ai.startIndex).toHaveBeenCalledWith('retry', undefined, false));

    // Quick organize mode switcher right on Overview
    fireEvent.change(screen.getByRole('combobox', { name: '整理方式' }), {
      target: { value: 'review' },
    });
    await waitFor(() =>
      expect(ai.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ organizeMode: 'review' })),
    );

    // Unconfigured capability card links directly to Model Settings
    fireEvent.click(screen.getByRole('button', { name: '去配置此模型' }));
    expect(screen.getByRole('tab', { name: '模型设置' })).toHaveAttribute('aria-selected', 'true');
  });

  it('explains why review tab is empty in search-only mode and offers one-click enable', async () => {
    const ctx = createContext();
    const ai = createController({
      config: { ...DEFAULT_AI_CONFIG, lightVisionModel: 'qwen-vl', organizeMode: 'search' },
    });
    render(<AssetAiModal ctx={ctx} ai={ai} open onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: '整理建议' }));
    await screen.findByText('暂无待审核建议');
    expect(screen.getByText(/当前整理方式为「仅用于搜索」/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '开启「人工审核后整理」' }));
    await waitFor(() =>
      expect(ai.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ organizeMode: 'review' })),
    );
  });

  it('separates taxonomy rules, folder maintenance, and evaluation tools inside the tools tab', async () => {
    const ctx = createContext();
    const ai = createController({
      config: { ...DEFAULT_AI_CONFIG, lightVisionModel: 'qwen-vl' },
    });
    render(<AssetAiModal ctx={ctx} ai={ai} facets={sampleFacets} open onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: '规则与维护' }));
    // Default sub-view shows taxonomy rules, not developer self-test
    await screen.findByLabelText('允许的分组');
    expect(screen.queryByRole('button', { name: '运行基础自测' })).not.toBeInTheDocument();

    // Switch to folder maintenance sub-view
    fireEvent.click(screen.getByRole('button', { name: '按目录维护' }));
    expect(screen.getByRole('heading', { name: '按文件夹清除 AI 数据' })).toBeVisible();

    // Switch to evaluation sub-view
    fireEvent.click(screen.getByRole('button', { name: '测试与评测' }));
    expect(screen.getByRole('button', { name: '运行基础自测' })).toBeVisible();
  });
});
