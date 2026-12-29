import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    expect(screen.getAllByRole('button').map((el) => el.textContent)).toEqual([
      'browse-first',
      'browse-new',
    ]);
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
    <CommandMenu label="显示选项" popover>
      <input aria-label="比例" type="range" />
    </CommandMenu>,
  );
  const trigger = screen.getByText('显示选项');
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
