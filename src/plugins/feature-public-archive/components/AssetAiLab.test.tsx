import type { Context } from 'cordis';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_COMMANDS } from '@shared/protocol';
import { DEFAULT_AI_CONFIG, type AssetAiController } from '../logic/aiClient';
import { prepareTextSearch } from '../logic/assetSearch';
import { AssetAiLab } from './AssetAiLab';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup(selectedIds: string[]) {
  const policy = { groups: [], categories: [], excluded: [], useExamples: false };
  const invoke = vi.fn(async (_cmd: string, req: { action: string }) => {
    if (req.action === 'read')
      return {
        policy,
        members: [['风格', '极简']],
        captions: 4,
        missing: 1,
        sparse: 0,
        aligned: 0,
      };
    if (req.action === 'compare') return { rows: [{ model: '短描述', hits: [['图一', 0.774]] }] };
    if (req.action === 'preview') return { rows: [{ title: '图一', tags: ['极简'] }] };
    return { policy };
  });
  const ctx = { bridge: { invoke } } as unknown as Context;
  const startIndex = vi.fn().mockResolvedValue({ running: true });
  const ai = {
    vaultId: 'v',
    config: {
      ...DEFAULT_AI_CONFIG,
      imageModel: 'clip',
      embeddingModel: 'text',
      fullVisionModel: 'vision',
      organizeMode: 'review',
    },
    startIndex,
  } as unknown as AssetAiController;
  const mount = (visible: boolean) => (
    <AssetAiLab ctx={ctx} ai={ai} selectedIds={selectedIds} visible={visible} />
  );
  const { rerender } = render(mount(false));
  expect(invoke).not.toHaveBeenCalled();
  rerender(mount(true));
  return { invoke, startIndex };
}

it('keeps taxonomy drafts local through preview and saves normalized vault-scoped rules', async () => {
  const { invoke } = setup(['a']);
  fireEvent.click(await screen.findByText('导入库内标签组'));
  fireEvent.change(screen.getByLabelText('允许的分组'), { target: { value: ' 海报 \n\n包装' } });
  fireEvent.click(screen.getByText('预览选中项的候选标签'));
  await screen.findByText('图一');
  expect(invoke).toHaveBeenLastCalledWith(
    IPC_COMMANDS.ASSET_VAULT_AI_TOOLS,
    expect.objectContaining({
      vaultId: 'v',
      action: 'preview',
      ids: ['a'],
      policy: expect.objectContaining({
        categories: ['海报', '包装'],
        groups: [expect.objectContaining({ name: '风格', terms: ['极简'] })],
      }),
    }),
  );
  fireEvent.click(screen.getByText('保存规则'));
  await screen.findByText(/已保存到当前资产库/);
  expect(invoke).toHaveBeenLastCalledWith(
    IPC_COMMANDS.ASSET_VAULT_AI_TOOLS,
    expect.objectContaining({ action: 'save', vaultId: 'v' }),
  );
});

it('compares only selected samples and keeps writing vectors a separate confirmed action', async () => {
  const { invoke, startIndex } = setup(['a', 'b']);
  fireEvent.change(await screen.findByLabelText('测试搜索词'), { target: { value: '极简客厅' } });
  fireEvent.click(screen.getByText('对比搜索结果'));
  await screen.findByText(/图一 · 0.774/);
  expect(invoke).toHaveBeenLastCalledWith(IPC_COMMANDS.ASSET_VAULT_AI_TOOLS, {
    action: 'compare',
    vaultId: 'v',
    ids: ['a', 'b'],
    models: ['clip'],
    query: '极简客厅',
  });
  expect(startIndex).not.toHaveBeenCalled();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByText('更新所选文字向量'));
  await waitFor(() => expect(startIndex).toHaveBeenCalledWith('reembed', ['a', 'b'], false));
  await screen.findByText('选中项已开始处理');
});

it('only reanalyzes selected IDs after saving the policy and confirming the action', async () => {
  const { startIndex } = setup(['a']);
  const analyze = await screen.findByText('按已保存规则重新识别所选');
  fireEvent.change(screen.getByLabelText('允许的分组'), { target: { value: '海报' } });
  expect(analyze).toBeDisabled();
  fireEvent.click(screen.getByText('保存规则'));
  await screen.findByText(/已保存到当前资产库/);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(analyze);
  await screen.findByText('选中项已开始处理');
  expect(startIndex).toHaveBeenCalledWith('full', ['a'], true);
});

it('never treats empty selection as a full vault request', async () => {
  setup([]);
  expect(await screen.findByText('更新所选图片向量')).toBeDisabled();
  expect(screen.getByText('预览选中项的候选标签')).toBeDisabled();
});

it('preserves an explicit color while leaving a similarity search', () => {
  expect(
    prepareTextSearch({
      colorHex: '#ffffff',
      colorTolerance: 0.2,
      styleSimilarToEntryId: 'a',
      similarityFacet: 'subject',
    }),
  ).toMatchObject({
    colorHex: '#ffffff',
    colorTolerance: 0.2,
    styleSimilarToEntryId: null,
    similarityFacet: null,
  });
});

it('exports capped rankings with stable query IDs without exporting service credentials', async () => {
  const invoke = vi.fn().mockResolvedValue({
    vaultId: 'v',
    elapsedMs: 10,
    items: Array.from({ length: 55 }, (_, i) => ({ id: String(i) })),
  });
  const ctx = { bridge: { invoke } } as unknown as Context;
  const { AssetSearchEvaluation } = await import('./AssetSearchEvaluation');
  render(
    <AssetSearchEvaluation
      ctx={ctx}
      vaultId="v"
      config={{ ...DEFAULT_AI_CONFIG, apiKey: 'private' }}
      locked={false}
    />,
  );
  fireEvent.change(screen.getByLabelText('评估查询'), { target: { value: 'q1\t沙发\n木质客厅' } });
  fireEvent.click(screen.getByText('开始评估'));
  const value = ((await screen.findByLabelText(/评估结果 JSON/)) as HTMLTextAreaElement).value;
  expect(value).not.toContain('private');
  const report = JSON.parse(value);
  expect(report.queries[0].rankedIds).toHaveLength(50);
  expect(report.queries[0].id).toBe('q1');
  expect(report.queries[1].id).toBe('木质客厅');
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('blocks remote model evaluation and repeated query IDs', async () => {
  const { AssetSearchEvaluation, evaluationQueries } = await import('./AssetSearchEvaluation');
  expect(() => evaluationQueries('a\t查询\na\t其他')).toThrow();
  render(
    <AssetSearchEvaluation
      ctx={{} as Context}
      vaultId="v"
      config={{ ...DEFAULT_AI_CONFIG, endpoint: 'https://example.org/v1' }}
      locked={false}
    />,
  );
  fireEvent.change(screen.getByLabelText('评估查询'), { target: { value: '家具' } });
  expect(screen.getByText('开始评估')).toBeDisabled();
});
