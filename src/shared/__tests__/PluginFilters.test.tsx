import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { usePluginFilters } from '../PluginFilters';

afterEach(cleanup);

const rows = [
  { terms: ['Demo', '.psd'], groups: ['preview', 'tool'], states: ['active', 'update'] },
  { terms: ['Photo', '.jpg'], groups: ['preview'], states: ['active'] },
];

function List() {
  const { visible, controls } = usePluginFilters(rows, row => row, '搜索',
    { preview: '预览', tool: '工具' }, { active: '运行', update: '更新' });
  return <>{controls}{visible.map(row => <p key={row.terms[0]}>{row.terms[0]}</p>)}</>;
}

it('combines multiple capabilities, states and case-insensitive search and resets empty results', () => {
  render(<List />);
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(screen.getByText('预览 (2)')).toBeTruthy();
  change('功能分类', 'tool');
  expect(screen.queryByText('Photo')).toBeNull();
  change('状态筛选', 'update');
  change('搜索', ' .PSD  demo ');
  expect(screen.getAllByText('Demo')).toHaveLength(1);
  change('搜索', 'jpg');
  expect(screen.getByText('无匹配结果')).toBeTruthy();
  fireEvent.click(screen.getByText('清除筛选'));
  expect(screen.getByText('Photo')).toBeTruthy();
  change('状态筛选', 'update');
  expect(screen.queryByText('Photo')).toBeNull();
});
