import { ClockIcon, FilterIcon, HistoryIcon, LayoutGridIcon, ListChecksIcon, SettingsIcon, TagIcon } from '@shared/icons';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FrontendKernel } from '../kernel';
import { WorkspaceScope, WorkspaceOutlet, EmbeddedWorkspace } from '../shell/WorkspaceScope';
import { CommandMenu } from '../shell/WorkspaceControls';
import { WorkspaceFrame } from '../shell/WorkspaceFrame';

afterEach(cleanup);
it('orders active workspace contributions, isolates nested frames and safely replaces registrations', async () => {
  const kernel = new FrontendKernel();
  try {
    const register = (id: string, order: number, text: string) =>
      kernel.ui.registerWorkspaceContribution({
        id,
        order,
        region: 'toolbar',
        workspaces: ['browse'],
        component: ({ workspace }) => (
          <button>
            {workspace}-{text}
          </button>
        ),
      });
    const old = register('a', 1, 'old');
    const remove = register('a', 2, 'new');
    register('b', 1, 'first');
    old();
    function view(active: boolean) {
      return (
        <WorkspaceScope kernel={kernel} workspace="browse" active={active}>
          <WorkspaceFrame
            layout="browser"
            toolbar={null}
            status={null}
            center={
              <EmbeddedWorkspace>
                <WorkspaceOutlet region="toolbar" />
              </EmbeddedWorkspace>
            }
          />
        </WorkspaceScope>
      );
    }
    const ui = render(view(true));
    // Inspect the contribution region, not the independent core task dock.
    const commandbar = ui.container.querySelector('.fl-bw-commandbar') as HTMLElement;
    expect(within(commandbar).getAllByRole('button').map((el) => el.textContent)).toEqual([
      'browse-first',
      'browse-new',
    ]);
    expect(screen.getAllByTestId('task-panel')).toHaveLength(1);
    act(() => remove());
    expect(screen.queryByText('browse-new')).toBeNull();
    ui.rerender(view(false));
    expect(screen.queryByText('browse-first')).toBeNull();
    ui.rerender(
      <WorkspaceScope kernel={kernel} workspace="library" active>
        <WorkspaceOutlet region="toolbar" />
      </WorkspaceScope>,
    );
    expect(screen.queryByRole('button')).toBeNull();
    ui.unmount();
  } finally {
    await kernel.dispose();
  }
});
it.each(['browser', 'canvas', 'catalog'] as const)(
  'shares keyboard resizing and reset in %s',
  (layout) => {
    render(
      <div>
        <WorkspaceFrame
          layout={layout}
          left={{ label: '左', content: <aside /> }}
          toolbar={null}
          center={<article />}
          status={null}
        />
      </div>,
    );
    const split = screen.getByRole('separator', { name: '左' });
    const body = split.parentElement!;
    Object.defineProperty(body, 'clientWidth', { value: 1000 });
    Object.defineProperty(split.previousElementSibling!, 'offsetWidth', { value: 240 });
    fireEvent.keyDown(split, { key: 'ArrowRight' });
    expect(body.style.getPropertyValue('--fl-size-left')).toBe('256px');
    fireEvent.doubleClick(split);
    expect(body.style.getPropertyValue('--fl-size-left')).toBe('');
  },
);

it('keeps form controls interactive and dismisses commands by Escape or outside pointer', () => {
  render(
    <CommandMenu label="显示选项" icon={<LayoutGridIcon size={14} />} popover>
      <input aria-label="比例" type="range" />
    </CommandMenu>,
  );
  const trigger = screen.getByText('显示选项');
  expect(trigger).toHaveAccessibleName('显示选项');
  expect(trigger.querySelector('.fl-command-menu-icon svg')?.getAttribute('data-icon-theme')).toBeTruthy();
  const menu = trigger.closest('details')!;
  fireEvent.click(trigger);
  const slider = screen.getByLabelText('比例');
  slider.focus();
  fireEvent.change(slider, { target: { value: '80' } });
  expect(menu.open).toBe(true);
  fireEvent.keyDown(slider, { key: 'Escape' });
  expect(menu.open).toBe(false);
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(menu.open).toBe(false);
});

it('groups multiple studio toolbar contributions into one menu and keeps toolbarEnd pinned at the trailing edge', async () => {
  const kernel = new FrontendKernel();
  try {
    kernel.ui.registerWorkspaceContribution({
      id: 'studio.a',
      region: 'toolbar',
      workspaces: ['browse', 'project'],
      group: '工作室工具',
      groupIcon: SettingsIcon,
      order: 1,
      component: () => <button type="button">资产库</button>,
    });
    kernel.ui.registerWorkspaceContribution({
      id: 'studio.b',
      region: 'toolbar',
      workspaces: ['project'],
      group: '工作室工具',
      order: 2,
      component: () => <button type="button">下单整理</button>,
    });

    const ui = render(
      <WorkspaceScope kernel={kernel} workspace="project" active>
        <WorkspaceFrame
          layout="canvas"
          toolbar={null}
          toolbarEnd={<button type="button">侧边栏开关</button>}
          center={<div />}
          status={null}
        />
      </WorkspaceScope>,
    );
    const trigger = screen.getByText('工作室工具');
    expect(trigger).toHaveAccessibleName('工作室工具');
    expect(trigger.querySelector('.fl-command-menu-icon svg')).toBeTruthy();
    expect(screen.getByRole('button', { name: '资产库' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '下单整理' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '侧边栏开关' })).toBeTruthy();

    // In Browse where only 1 contribution belongs to the group, render it directly without an empty wrapper menu.
    ui.rerender(
      <WorkspaceScope kernel={kernel} workspace="browse" active>
        <WorkspaceFrame
          layout="browser"
          toolbar={null}
          toolbarEnd={<button type="button">预览开关</button>}
          center={<div />}
          status={null}
        />
      </WorkspaceScope>,
    );
    expect(screen.queryByText('工作室工具')).toBeNull();
    expect(screen.getByRole('button', { name: '资产库' })).toBeTruthy();
    ui.unmount();
  } finally {
    await kernel.dispose();
  }
});

it.each([TagIcon, HistoryIcon, ListChecksIcon, FilterIcon, ClockIcon])('renders four theme variants for newly shared semantic icons', (Icon) => {
  const ui = render(<Icon previewTheme="line" size={14} data-testid="semantic-icon" />);
  const svg = () => screen.getByTestId('semantic-icon');
  const outline = svg().innerHTML;
  expect(svg()).toHaveAttribute('data-icon-theme', 'line');
  expect(svg()).toHaveClass('kubai-line');
  ui.rerender(<Icon previewTheme="fill" size={14} data-testid="semantic-icon" />);
  expect(svg()).toHaveAttribute('data-icon-theme', 'fill');
  // Open-stroke history/check-list/filter have no fillable region in the upstream icon;
  // keep their authentic fill-mode artwork rather than drawing an invented shape.
  expect(svg()).toHaveClass('kubai-line');
  expect(svg().querySelector('path')).not.toBeNull();
  if (Icon === TagIcon || Icon === ClockIcon) expect(svg().innerHTML).not.toBe(outline);
  ui.rerender(<Icon previewTheme="duotone" size={14} data-testid="semantic-icon" />);
  expect(svg()).toHaveAttribute('data-icon-theme', 'duotone');
  expect(svg()).toHaveClass('kubai-duotone');
  ui.rerender(<Icon previewTheme="color" size={14} data-testid="semantic-icon" />);
  expect(svg()).toHaveAttribute('data-icon-theme', 'color');
  expect(svg()).not.toHaveClass('kubai-line');
  expect(svg()).not.toHaveClass('kubai-duotone');
});
