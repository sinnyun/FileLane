import { useActiveWorkspaceId, useActiveWorkspaceKernel, WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { TaskPanel } from './TaskPanel';
import type { FileBrowserItem } from '../file-browser/types';
import { type ReactNode } from 'react';
import { FrameInterval, Splitter } from './WorkspaceControls';

type Rail = { label: string; content: ReactNode; resizable?: boolean };

/** Reusable adjacent-column contents for workspace tools hosted inside a shared frame. */
export function WorkspaceFrameColumns({left,center,right}:{left?:Rail|false;center:ReactNode;right?:Rail|false}) {
  return <>
    {left && left.content}
    {left && left.resizable!==false && <Splitter side="left" label={left.label}/>}
    {center}
    {right && right.resizable!==false && <Splitter side="right" label={right.label}/>}
    {right && right.content}
  </>;
}
export interface WorkspaceSlots {
  tabs?: ReactNode;
  toolbar: ReactNode;
  getSelectedPaths?: () => string[];
  /** Complete current selection, not a guessed subset of filesystem paths. */
  getSelectedItems?: () => readonly FileBrowserItem[] | null;
  /** Controls pinned to the far right edge of the command bar (after plugin toolbar contributions). */
  toolbarEnd?: ReactNode;
  left?: Rail | false;
  center: ReactNode;
  right?: Rail | false;
  status: ReactNode;
  dialogs?: ReactNode;
  /** Workspaces share a full-width top command bar, three-column body, and status bar. */
  layout: 'browser' | 'canvas' | 'catalog';
}

export function WorkspaceFrame({
  layout,
  tabs,
  toolbar,
  getSelectedPaths,
  getSelectedItems,
  toolbarEnd,
  left,
  center,
  right,
  status,
  dialogs,
}: WorkspaceSlots) {
  const workspace = useActiveWorkspaceId();
  const kernel = useActiveWorkspaceKernel();
  // Project already has the resizable left task rail; library uses its existing
  // task history dialog. Add the same collapsed panel only to the two missing workspaces.
  const taskDock = kernel && (workspace === 'browse' || workspace === 'archive');
  const catalog = layout === 'catalog';
  const Body = layout === 'canvas' ? 'main' : 'div';
  const headerClass =
    layout === 'canvas'
      ? 'fl-topbar'
      : catalog
        ? 'fl-lib-commandbar'
        : 'fl-bw-commandbar';
  const bodyClass =
    layout === 'canvas'
      ? 'fl-body'
      : catalog
        ? 'fl-lib-body'
        : 'fl-bw-body';

  const columns = <WorkspaceFrameColumns left={left} right={right} center={catalog ? <main className="fl-lib-main">{center}</main> : center}/>;

  return (
    <>
      {tabs}
      <header className={headerClass}>
        {toolbar}
        <div className="fl-toolbar-trailing">
          <WorkspaceOutlet region="toolbar" getSelectedPaths={getSelectedPaths} />
          {toolbarEnd}
        </div>
      </header>
      <Body className={bodyClass}>{columns}</Body>
      {taskDock && <TaskPanel tasks={kernel.tasks} initiallyCollapsed getSelectedItems={getSelectedItems} />}
      {catalog ? (
        status
      ) : (
        <footer className="fl-statusbar">
          {status}
          <WorkspaceOutlet region="status" />
          <FrameInterval />
        </footer>
      )}
      {dialogs}
      <WorkspaceOutlet region="dialog" />
    </>
  );
}
