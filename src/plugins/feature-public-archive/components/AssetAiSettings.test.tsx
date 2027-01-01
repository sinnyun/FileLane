import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_AI_CONFIG, type AssetAiController } from '../logic/aiClient';
import { AssetAiSettings } from './AssetAiSettings';

afterEach(cleanup);

it('only offers new tag suggestions during manual review, including for old configs', () => {
  const setDraft = vi.fn();
  const settings = (organizeMode: 'search' | 'auto' | 'review') => (
    <AssetAiSettings
      ai={{} as AssetAiController}
      draft={{ ...DEFAULT_AI_CONFIG, organizeMode, allowNewTags: true }}
      setDraft={setDraft}
      handleProbe={vi.fn()}
      openAppManager={vi.fn()}
      handleSave={vi.fn()}
    />
  );
  const { rerender } = render(settings('search'));
  const checkbox = () => screen.getByRole('checkbox', { name: /允许建议新标签/ });
  expect(checkbox()).toBeDisabled();
  expect(checkbox()).not.toBeChecked();
  rerender(settings('auto'));
  expect(checkbox()).toBeDisabled();
  expect(checkbox()).not.toBeChecked();
  rerender(settings('review'));
  expect(checkbox()).toBeEnabled();
  expect(checkbox()).toBeChecked();
  fireEvent.click(checkbox());
  expect(setDraft).toHaveBeenCalledWith(
    expect.objectContaining({ organizeMode: 'review', allowNewTags: false }),
  );
});
