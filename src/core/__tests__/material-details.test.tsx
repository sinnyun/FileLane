import { fireEvent, render, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MaterialDetails } from '../../plugins/feature-project-intelligence/components/MaterialDetails';
import type { ProjectIntelligenceApi } from '../../plugins/feature-project-intelligence/types';
import type { IntelligenceSnapshot } from '@shared/domain';

it('固定一个物料视图后另一处继续跟随，复核筛选互不影响', async () => {
  let selected = '正面';
  const api = {
    getActiveMaterialLens: () => selected,
    isAnalyzing: () => false,
    getConfig: () => ({ deliveries: [] }),
  } as unknown as ProjectIntelligenceApi;
  const snapshot = {
    files: [
      { relPath: 'both.psd', materials: ['正面', '背面'] },
      { relPath: 'front.pdf', materials: ['正面'], needsReview: true },
    ],
  } as unknown as IntelligenceSnapshot;
  const view = () => (
    <>
      <MaterialDetails api={api} snapshot={snapshot} />
      <MaterialDetails api={api} snapshot={snapshot} bottom />
    </>
  );
  const { container, rerender, unmount } = render(view());
  const [left, right] = Array.from(container.querySelectorAll('details')).map((el) => {
    if (!el.open) fireEvent.click(el.querySelector('summary')!);
    return within(el);
  });
  fireEvent.click(await left.findByText('固定此物料'));
  fireEvent.click(left.getByRole('checkbox'));
  selected = '背面';
  rerender(view());
  expect(left.getByText(/已固定.*正面/)).toBeTruthy();
  expect(left.queryByText('both.psd')).toBeNull();
  expect(left.getByText(/front.pdf/)).toBeTruthy();
  expect(right.getByText(/物料详情.*背面/)).toBeTruthy();
  expect(await right.findByText('both.psd')).toBeTruthy();
  unmount();
});

it('restores independent material preferences for each project and view', async () => {
  localStorage.clear();
  let selected = '正面';
  const api = {
    getActiveMaterialLens: () => selected,
    isAnalyzing: () => false,
    getConfig: () => ({ deliveries: [] }),
  } as unknown as ProjectIntelligenceApi;
  const snapshot = {
    rootPath: 'C:/fixture',
    files: [
      { relPath: 'front', materials: ['正面'] },
      { relPath: 'back', materials: ['背面'] },
    ],
  } as unknown as IntelligenceSnapshot;
  const view = render(
    <>
      <MaterialDetails api={api} snapshot={snapshot} />
      <MaterialDetails api={api} snapshot={snapshot} bottom />
    </>,
  );
  const [sidebar, bottom] = Array.from(view.container.querySelectorAll('details')).map((el) =>
    within(el),
  );
  fireEvent.click(sidebar!.getByText(/物料详情/));
  fireEvent.click(await sidebar!.findByText('固定此物料'));
  fireEvent.click(sidebar!.getByRole('checkbox'));
  fireEvent.click(bottom!.getByText('按路径排序'));
  view.unmount();
  selected = '背面';
  const reopened = render(
    <>
      <MaterialDetails api={api} snapshot={snapshot} />
      <MaterialDetails api={api} snapshot={snapshot} bottom />
    </>,
  );
  const [sidebar2, bottom2] = Array.from(reopened.container.querySelectorAll('details')).map((el) =>
    within(el),
  );
  expect(sidebar2!.getByText(/已固定.*正面/)).toBeTruthy();
  fireEvent.click(sidebar2!.getByText(/已固定/));
  expect(((await sidebar2!.findByRole('checkbox')) as HTMLInputElement).checked).toBe(true);
  expect(bottom2!.getByText(/物料详情.*背面/)).toBeTruthy();
  expect(bottom2!.getByText('恢复顺序')).toBeTruthy();
  reopened.unmount();
  localStorage.clear();
});

