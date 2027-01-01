import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetAiController } from '../logic/aiClient';
import { AssetAiReviewPanel } from './AssetAiReviewPanel';

afterEach(cleanup);
const tag = {
  id: 1,
  entryId: 'a',
  title: '海报',
  kind: 'tag',
  value: '山林',
  label: '山林',
  confidence: 0.91,
  modelConfidence: 0.91,
  currentTags: ['秋季'],
  thumbState: 'ready',
  thumbRevision: 'ok',
};
const category = {
  ...tag,
  id: 2,
  modelConfidence: null,
  kind: 'category',
  value: '壁纸',
  currentCategory: '活动',
};
const folder = {
  ...tag,
  id: 3,
  kind: 'folder',
  value: 'f-1',
  label: '森林',
  currentFolderLabels: ['图片'],
};
const ctrl = (review: ReturnType<typeof vi.fn>, vaultId = 'v') =>
  ({ vaultId, review }) as unknown as AssetAiController;

describe('asset AI review', () => {
  it('shows real revisioned thumbnail and old/new tags; accepts only checked IDs on current page', async () => {
    const review = vi
      .fn()
      .mockResolvedValueOnce({ items: [tag, category], total: 2 })
      .mockResolvedValue({ items: [], total: 0 });
    render(<AssetAiReviewPanel ai={ctrl(review)} entryId="a" entryTitle="海报" />);
    const c = await screen.findByRole('listitem', { name: '海报 · 标签' });
    expect(within(c).getByText('91%')).toBeVisible();
    expect(screen.getByText('未提供置信度')).toBeVisible();
    expect(within(c).getByText('秋季')).toBeVisible();
    expect(within(c).getByText('山林')).toBeVisible();
    expect(within(c).getByRole('img')).toHaveAttribute(
      'src',
      expect.stringMatching(/v\/a\?w=160&v=ok/),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    fireEvent.click(screen.getByText('确认所选'));
    await waitFor(() => expect(review).toHaveBeenCalledWith('accept', [1, 2], 'a', undefined));
    await screen.findByText('暂无待审核建议');
  });
  it('retains failed batch for retry and never reports failure as empty success', async () => {
    const review = vi
      .fn()
      .mockResolvedValueOnce({ items: [tag], total: 1 })
      .mockRejectedValueOnce(Error('写入失败'))
      .mockResolvedValue({ items: [], total: 0 });
    render(<AssetAiReviewPanel ai={ctrl(review)} />);
    await screen.findByRole('listitem');
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    fireEvent.click(screen.getByText('拒绝所选'));
    await screen.findByRole('alert');
    expect(screen.getByRole('checkbox', { name: '全选当前页' })).toBeChecked();
    expect(screen.queryByText('暂无待审核建议')).toBeNull();
    fireEvent.click(screen.getByText('拒绝所选'));
    await screen.findByText('暂无待审核建议');
    expect(review).toHaveBeenCalledWith('reject', [1], undefined, undefined);
  });
  it('scopes edits to one pending row; applying requires a separate accept', async () => {
    let value = '山林';
    const review = vi.fn(
      async (action: string, _ids?: number[], _entry?: string, opts?: { editedValue: string }) => {
        if (action === 'edit') value = opts!.editedValue;
        return { items: [{ ...tag, value }], total: 1 };
      },
    );
    render(<AssetAiReviewPanel ai={ctrl(review)} entryId="a" />);
    await screen.findByText('山林');
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('修改建议标签'), { target: { value: ' 草原 ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存建议' }));
    await screen.findByText('草原');
    expect(review).toHaveBeenCalledWith('edit', [1], 'a', { editedValue: '草原' });
    expect(review.mock.calls.some(([a]) => a === 'accept')).toBe(false);
    expect(screen.getByText('秋季')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '接受' }));
    await waitFor(() => expect(review).toHaveBeenCalledWith('accept', [1], 'a', undefined));
  });
  it('sends an existing folder id, not a free-form folder label', async () => {
    const review = vi.fn().mockResolvedValue({
      items: [folder],
      total: 1,
      folderChoices: [
        { id: 'f-1', label: '森林' },
        { id: 'f-2', label: '制作/冬季' },
      ],
    });
    render(<AssetAiReviewPanel ai={ctrl(review)} />);
    await screen.findByText('森林');
    fireEvent.click(screen.getByText('编辑'));
    const select = screen.getByRole('combobox', { name: '修改建议资料夹' });
    fireEvent.change(select, { target: { value: 'f-2' } });
    fireEvent.click(screen.getByText('保存建议'));
    await waitFor(() =>
      expect(review).toHaveBeenCalledWith('edit', [3], undefined, { editedValue: 'f-2' }),
    );
  });
  it('filters and paginates on server; pages clear selection; stale results cannot cross vaults', async () => {
    const review = vi.fn().mockResolvedValue({ items: [tag], total: 14 });
    const ui = render(<AssetAiReviewPanel ai={ctrl(review)} />);
    await screen.findByText('山林');
    fireEvent.change(screen.getByLabelText('建议类型'), { target: { value: 'tag' } });
    await screen.findByText('山林');
    fireEvent.change(screen.getByLabelText('置信度'), { target: { value: '0.9' } });
    await screen.findByText('山林');
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    fireEvent.click(screen.getByText('下一页'));
    await waitFor(() =>
      expect(review).toHaveBeenCalledWith('list', undefined, undefined, {
        kind: 'tag',
        minConfidence: 0.9,
        limit: 12,
        offset: 12,
      }),
    );
    await screen.findByText('山林');
    expect(screen.getByText('确认所选')).toBeDisabled();
    let resolve!: (v: unknown) => void;
    review.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    fireEvent.click(screen.getByText('上一页'));
    await screen.findByText('正在读取建议…');
    const other = vi.fn().mockResolvedValue({ items: [], total: 0 });
    ui.rerender(<AssetAiReviewPanel ai={ctrl(other, 'new')} entryId="b" />);
    await screen.findByText('暂无待审核建议');
    await act(async () => resolve({ items: [tag], total: 1 }));
    expect(screen.queryByText('山林')).toBeNull();
    expect(other).toHaveBeenCalledWith(
      'list',
      undefined,
      'b',
      expect.objectContaining({ offset: 0 }),
    );
  });
});
