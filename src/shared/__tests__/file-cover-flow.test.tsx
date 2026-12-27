import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileCoverFlow } from '../FileCoverFlow';

afterEach(() => {
  cleanup();
  sessionStorage.removeItem('filelane.versionPeek.layout');
});

it('keeps a unique window of covers and respects the selected navigation and display options', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ id: String(i), name: `v${i}.cdr` }));
  const onVisible = vi.fn();
  const { container } = render(
    <FileCoverFlow items={items} cover={(item) => item} onVisible={onVisible} />,
  );

  expect(onVisible).toHaveBeenLastCalledWith([...items.slice(-4), ...items.slice(0, 5)]);
  expect(container.querySelectorAll('.fl-cover-slot')).toHaveLength(9);
  fireEvent.click(screen.getByText('末张'));
  expect(screen.getByRole('button', { name: 'v11.cdr', pressed: true })).toBeInTheDocument();
  fireEvent.click(screen.getByText('视图'));
  fireEvent.click(screen.getByLabelText('循环'));
  expect(screen.getByRole('button', { name: '下一张' })).toBeDisabled();
  expect(onVisible).toHaveBeenLastCalledWith(items.slice(-5));
  fireEvent.click(screen.getByLabelText('倒影'));
  expect(container.querySelector('.fl-cover-scene')).toHaveAttribute('data-reflect', 'true');
  fireEvent.change(screen.getByLabelText('侧角'), { target: { value: '55' } });
  fireEvent.change(screen.getByLabelText('侧卡比例'), { target: { value: '0.8' } });
  const side = container.querySelector<HTMLElement>('[data-offset="-1"]')!;
  expect(side.style.getPropertyValue('--cover-turn')).toBe('55deg');
  expect(side.style.getPropertyValue('--cover-scale')).toBe('0.8');
});

it('switches layouts without losing a selection far beyond the first window of files', () => {
  const items = Array.from({ length: 1200 }, (_, i) => ({ id: String(i), name: `v${i}.cdr` }));
  const onVisible = vi.fn();
  const onChoose = vi.fn();
  const onOpen = vi.fn();
  const { container } = render(
    <FileCoverFlow
      items={items}
      cover={(item) => item}
      onVisible={onVisible}
      onChoose={onChoose}
      onOpen={onOpen}
    />,
  );
  fireEvent.click(screen.getByText('末张'));
  fireEvent.click(screen.getByRole('button', { name: '网格' }));
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(container.querySelectorAll('.fl-cover-tile').length).toBeLessThan(50);
  expect(onVisible.mock.lastCall?.[0]).toContain(items[1199]);
  expect(screen.queryByRole('button', { name: 'v0.cdr' })).toBeNull();
  const selected = screen.getByRole('button', { name: 'v1199.cdr', pressed: true });
  fireEvent.keyDown(selected, { key: 'ArrowUp' });
  const above = screen.getByRole('button', { name: 'v1194.cdr', pressed: true });
  expect(above).toHaveFocus();
  const file = screen.getByRole('button', { name: 'v1192.cdr' });
  fireEvent.click(file);
  fireEvent.doubleClick(file);
  expect(onOpen).toHaveBeenCalledWith(items[1192], expect.anything());
  fireEvent.click(screen.getByRole('button', { name: '堆叠' }));
  expect(container.querySelector('[data-offset="0"] button')).toHaveAttribute(
    'aria-label',
    'v1192.cdr',
  );
  expect(container.querySelectorAll('.fl-cover-slot')).toHaveLength(9);
});

it('remembers the expanded layout but leaves compact canvas cards stacked', () => {
  const items = [
    { id: 'a', name: 'a.jpg' },
    { id: 'b', name: 'b.jpg' },
  ];
  const view = <FileCoverFlow items={items} cover={(item) => item} />;
  const { unmount } = render(view);
  fireEvent.click(screen.getByRole('button', { name: '网格' }));
  unmount();
  const { container } = render(
    <>
      {view}
      <FileCoverFlow items={items} cover={(item) => item} variant="compact" />
    </>,
  );
  expect(screen.getByRole('button', { name: '网格', pressed: true })).toBeInTheDocument();
  expect(container.querySelectorAll('.is-compact .fl-cover-slot')).toHaveLength(2);
});
