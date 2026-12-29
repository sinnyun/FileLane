import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { get } from 'idb-keyval';
import { FrontendKernel } from '@core/kernel';
import { merge } from './logic/model';
import { LibraryWorkspace } from './index';

vi.mock('idb-keyval', () => ({ get: vi.fn(), set: vi.fn(async () => {}) }));
let host: HTMLDivElement;
let kernel: FrontendKernel;
afterEach(async () => {
  cleanup();
  host?.remove();
  localStorage.clear();
  await kernel?.dispose();
});

it('moves overview and file searches into a single title host while retaining both queries and sidebar filtering', async () => {
  kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const a = merge('D:/测试/Alpha', {
    files: [
      { relPath: '资料/a.txt', size: 100, mtimeMs: 10 },
      { relPath: '资料/b.png', size: 100, mtimeMs: 10 },
    ],
  });
  const b = merge('D:/测试/Beta', {
    files: [{ relPath: 'only-beta.txt', size: 100, mtimeMs: 10 }],
  });
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '测试', path: 'D:/测试', projects: [a, b] }] });
  host = document.createElement('div');
  document.body.append(host);
  const ui = render(<LibraryWorkspace ctx={kernel.ctx} searchHost={host} />);
  const main = ui.container.querySelector('main')!;
  const search = () => within(host).getByTestId('library-title-search');
  expect(await within(main).findByText('Alpha')).toBeVisible();
  expect(within(host).getAllByRole('searchbox')).toHaveLength(1);
  expect(main.querySelector('input[type="search"]')).toBeNull();
  const header = ui.container.querySelector<HTMLElement>('.fl-lib-commandbar')!;
  const commands = header.querySelector<HTMLElement>('.fl-lib-cmd-group')!;
  expect(within(commands).getByText('库管理')).toBeVisible();
  expect(within(commands).getByRole('button', { name: '任务记录' })).toBeVisible();
  const address = within(main).getByTestId('fb-address-bar');
  expect(address.querySelector('summary[aria-label^="排序，"]')).not.toBeNull();
  expect(address.querySelector('summary[aria-label^="分组，"]')).toBeNull();
  expect(address.querySelector('summary[aria-label^="视图模式"]')).not.toBeNull();
  fireEvent.change(search(), { target: { value: 'Alpha' } });
  expect(within(main).queryByText('Beta')).toBeNull();
  fireEvent.click(within(address).getByRole('button', { name: '搜项目' }));
  expect(within(address).getByRole('button', { name: '搜全库文件' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  fireEvent.change(search(), { target: { value: 'only-beta' } });
  expect(await within(main).findByText('only-beta.txt')).toBeVisible();
  fireEvent.click(within(address).getByRole('button', { name: '搜全库文件' }));
  fireEvent.change(search(), { target: { value: 'Alpha' } });
  fireEvent.click(within(main).getByText('Alpha'));
  expect(search()).toHaveValue('');
  expect(within(host).getAllByRole('searchbox')).toHaveLength(1);
  expect(search()).toHaveAttribute('placeholder', '搜索文件、文件夹、标签…');
  const detailAddress = within(main).getByTestId('fb-address-bar');
  expect(detailAddress.querySelector('summary[aria-label^="分组，"]')).not.toBeNull();
  expect(within(detailAddress).getByLabelText('筛选与集合')).toBeVisible();
  fireEvent.change(search(), { target: { value: 'a.txt' } });
  expect(within(main).getByText('a.txt')).toBeVisible();
  expect(within(main).queryByText('b.png')).toBeNull();
  const side = screen.getByPlaceholderText('筛选项目名 / 标签…');
  fireEvent.change(side, { target: { value: 'Beta' } });
  expect(search()).toHaveValue('a.txt');
  fireEvent.keyDown(side, { key: 'f', ctrlKey: true });
  expect(search()).toHaveFocus();
  fireEvent.keyDown(search(), { key: 'Escape' });
  expect(search()).toHaveValue('');
  expect(within(main).getByText('b.png')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '返回项目卡片' }));
  expect(search()).toHaveValue('Alpha');
  expect(within(main).getByText('Alpha')).toBeVisible();
});

it('preserves action names and shows decorative themed icons in library commands, detail actions and native filter controls', async () => {
  kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const p = merge('D:/Icons/Alpha', { files: [{ relPath: 'sample.png', size: 100, mtimeMs: 1 }] });
  vi.mocked(get).mockResolvedValue({ libs: [{ name: 'Icons', path: 'D:/Icons', projects: [p] }] });
  const ui = render(<LibraryWorkspace ctx={kernel.ctx} />);
  const main = ui.container.querySelector('main')!;
  const header = ui.container.querySelector<HTMLElement>('.fl-lib-commandbar')!;
  await within(main).findByText('Alpha');
  const icon = (element: HTMLElement | Element | null) => {
    expect(element).not.toBeNull();
    expect(element!.querySelector('svg[data-icon-theme][aria-hidden="true"]')).not.toBeNull();
  };
  const manager = within(header).getByText('库管理').closest('summary')!;
  icon(manager);
  fireEvent.click(manager);
  for (const label of ['进行中项目归档', '归档策略', '防删锁与迁移', '工具管理']) {
    icon(within(header).getByRole('button', { name: label }));
  }
  icon(within(header).getByRole('button', { name: '任务记录' }));
  fireEvent.doubleClick(within(main).getByText('Alpha'));
  await within(main).findByText('sample.png');
  const inspector = ui.container.querySelector('.lib-right') as HTMLElement;
  for (const label of ['复制路径', '在浏览中打开', '在画布打开', '资源管理器', '检测变更', '增量更新', '查看缩略图并补图']) {
    icon(within(inspector).getByRole('button', { name: label }));
  }
  const filterMenu = main.querySelector('summary[aria-label^="筛选与集合"]')!;
  fireEvent.click(filterMenu);
  for (const label of ['文件类型', '文件标签', '智能集合']) {
    const select = within(main).getByRole('combobox', { name: label });
    expect(select.tagName).toBe('SELECT');
    icon(select.parentElement);
  }
  fireEvent.change(within(main).getByRole('combobox', { name: '文件类型' }), { target: { value: 'image' } });
  expect(within(main).getByText('sample.png')).toBeInTheDocument();
});
