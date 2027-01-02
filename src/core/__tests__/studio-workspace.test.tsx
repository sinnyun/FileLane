import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '../kernel';
import { StudioWorkspace } from '../shell/StudioWorkspace';
import { featureProjectScaffoldPlugin } from '../../plugins/feature-project-scaffold';
import { featureReviewDeckPlugin } from '../../plugins/feature-review-deck';
import { featureOrderPackPlugin } from '../../plugins/feature-order-pack';

afterEach(cleanup);

it('shows enabled studio tools as tabs and preserves drafts when switching', async () => {
  const kernel = new FrontendKernel();
  try {
    const plugins = [featureProjectScaffoldPlugin, featureReviewDeckPlugin, featureOrderPackPlugin];
    for (const plugin of plugins) {
      kernel.registerPlugin(plugin);
      await kernel.enablePlugin(plugin.manifest.id);
    }
    const openProject = vi.fn();
    render(<StudioWorkspace kernel={kernel} onOpenProject={openProject} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '模板建项', '审阅合 PDF', '下单整理',
    ]);
    const firstPanel = screen.getByRole('tabpanel', { name: '模板建项' });
    fireEvent.change(within(firstPanel).getByLabelText('输出文件名'), { target: { value: '门头' } });
    fireEvent.click(screen.getByRole('tab', { name: '审阅合 PDF' }));
    const reviewPanel = screen.getByRole('tabpanel', { name: '审阅合 PDF' });
    expect(reviewPanel).toBeVisible();
    const primary = within(reviewPanel).getByRole('button', { name: '一键合成 A3 PDF' });
    expect(primary).toHaveClass('fl-btn', 'fl-btn-primary');
    expect(primary.closest('.fl-studio-panel > .fl-rv-root .fl-rv-footer')).not.toBeNull();
    fireEvent.keyDown(screen.getByRole('tab', { name: '审阅合 PDF' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '下单整理' })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: '下单整理' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '模板建项' }));
    expect(within(screen.getByRole('tabpanel', { name: '模板建项' })).getByLabelText('输出文件名'))
      .toHaveValue('门头');
    fireEvent.click(screen.getByRole('button', { name: '前往项目' }));
    expect(openProject).toHaveBeenCalledOnce();
    await act(async () => { await kernel.disablePlugin(featureProjectScaffoldPlugin.manifest.id); });
    expect(screen.queryByRole('tab', { name: '模板建项' })).toBeNull();
    expect(screen.getByRole('tabpanel', { name: '审阅合 PDF' })).toBeVisible();
  } finally {
    cleanup();
    await kernel.dispose();
  }
});
