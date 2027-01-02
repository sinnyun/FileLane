import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'cordis';
import type { PublicArchiveEntry } from '@shared/domain';
import { AssetAiDetailActionsContext } from '../logic/assetAiDetailActions';
import { AssetAiInspectorContent } from './AssetAiInspectorSection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const record = {
  detail: {
    entryId: 'a',
    caption: '暮色中的海面',
    structured: {
      style: ['现代', '简约'],
      composition: '居中',
      useCase: ['海报', '宣传'],
      details: { lighting: '冷光' },
    },
    ocrText: '夏日',
    provenance: [],
    l2Status: 'ready',
    hasEmbedding: true,
  },
  stages: [
    { stage: 'image', status: 'ready' },
    { stage: 'l2', status: 'failed', error: '深度模型离线' },
  ],
};
const entry = (id: string) =>
  ({ id, title: id === 'a' ? '活动海报' : '另一文件' }) as PublicArchiveEntry;
const ctx = (invoke: ReturnType<typeof vi.fn>) =>
  ({ bridge: { isTauri: () => true, invoke }, on: () => () => {} }) as unknown as Context;
const actions = { findSimilar: vi.fn(), reviewEntry: vi.fn() };

describe('selected asset AI detail', () => {
  it('shows readable attributes, real partial-failure state, source-bound links, copy and professional options', async () => {
    const invoke = vi.fn().mockResolvedValue(record),
      start = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(
      <AssetAiDetailActionsContext.Provider value={actions}>
        <AssetAiInspectorContent
          ctx={ctx(invoke)}
          entry={entry('a')}
          vaultId="v"
          onStartForEntry={start}
        />
      </AssetAiDetailActionsContext.Provider>,
    );
    await screen.findByText('部分失败');
    expect(screen.getByText('暮色中的海面')).toBeVisible();
    expect(screen.getByText('现代、简约')).toBeVisible();
    expect(screen.getByText('适用场景')).toBeVisible();
    expect(screen.getByText('光线：冷光')).toBeVisible();
    fireEvent.click(screen.getByText('找相似图片'));
    fireEvent.click(screen.getByText('找相似风格'));
    fireEvent.click(screen.getByText('审核此素材建议'));
    expect(actions.findSimilar.mock.calls).toEqual([
      ['a', 'image'],
      ['a', 'style'],
    ]);
    expect(actions.reviewEntry).toHaveBeenCalledWith('a', '活动海报');
    fireEvent.click(screen.getByLabelText('复制图中文字'));
    await screen.findByText('已复制');
    expect(writeText).toHaveBeenCalledWith('夏日');
    fireEvent.click(screen.getByText('索引详情与操作'));
    expect(screen.getByText(/深度模型离线/)).toBeVisible();
    fireEvent.click(screen.getByText('深度分析'));
    expect(start).toHaveBeenCalledWith('full', 'a');
    fireEvent.click(screen.getByText('找语义相似'));
    expect(actions.findSimilar).toHaveBeenCalledWith('a', 'semantic');
  });
  it('retains style-only fallback for recognized attributes and reports denied clipboard accurately', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValue({ ...record, stages: [{ stage: 'image', status: 'stale' }] });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(Error('no permission')) },
    });
    render(
      <AssetAiDetailActionsContext.Provider value={actions}>
        <AssetAiInspectorContent ctx={ctx(invoke)} entry={entry('a')} vaultId="v" />
      </AssetAiDetailActionsContext.Provider>,
    );
    await screen.findByText('待更新');
    expect(screen.getByText('找相似图片')).toBeDisabled();
    expect(screen.getByText('找相似风格')).not.toBeDisabled();
    fireEvent.click(screen.getByLabelText('复制图中文字'));
    await screen.findByText(/未能复制/);
    expect(screen.queryByText('已复制')).toBeNull();
  });
  it('distinguishes empty, failed and loading states across a rapid selection change', async () => {
    let resolve!: (v: unknown) => void;
    const invoke = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValue({ detail: null, stages: [] });
    const context = ctx(invoke);
    const ui = render(<AssetAiInspectorContent ctx={context} entry={entry('a')} vaultId="v" />);
    await screen.findByText('读取中…');
    ui.rerender(<AssetAiInspectorContent ctx={context} entry={entry('b')} vaultId="v" />);
    await screen.findByRole('alert');
    expect(screen.queryByText('未建立索引')).toBeNull();
    await act(async () => resolve(record));
    expect(screen.queryByText('暮色中的海面')).toBeNull();
    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => expect(screen.getByText('未建立索引')).toBeVisible());
  });
  it('offers one-click quick recognition directly in the empty state', async () => {
    const invoke = vi.fn().mockResolvedValue({ detail: null, stages: [] });
    const start = vi.fn();
    render(
      <AssetAiInspectorContent
        ctx={ctx(invoke)}
        entry={entry('a')}
        vaultId="v"
        onStartForEntry={start}
      />,
    );
    const btn = await screen.findByRole('button', { name: '快速识别此素材' });
    fireEvent.click(btn);
    expect(start).toHaveBeenCalledWith('light', 'a');
  });
});
