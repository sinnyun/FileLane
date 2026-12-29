import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { type ReactNode } from 'react';
import { FrameInterval, Splitter } from './WorkspaceControls';

type Rail = { label: string; content: ReactNode };
export interface WorkspaceSlots {
  tabs?: ReactNode;
  toolbar: ReactNode;
  left?: Rail | false;
  center: ReactNode;
  right?: Rail | false;
  status: ReactNode;
  dialogs?: ReactNode;
  // The library keeps its commands in the center and docks workflow progress at the bottom.
  layout: 'browser' | 'canvas' | 'catalog';
}

export function WorkspaceFrame({
  layout,
  tabs,
  toolbar,
  left,
  center,
  right,
  status,
  dialogs,
}: WorkspaceSlots) {
  const catalog = layout === 'catalog';
  const Body = layout === 'canvas' ? 'main' : 'div';
  const commands = (
    <>
      {toolbar}
      <WorkspaceOutlet region="toolbar" />
    </>
  );
  const columns = (
    <>
      {left && left.content}
      {left && <Splitter side="left" label={left.label} />}
      {catalog ? (
        <main>
          <div className="lib-row">{commands}</div>
          {center}
        </main>
      ) : (
        center
      )}
      {right && <Splitter side="right" label={right.label} />}
      {right && right.content}
    </>
  );
  return (
    <>
      {tabs}
      {!catalog && (
        <header className={layout === 'canvas' ? 'fl-topbar' : 'fl-bw-commandbar'}>
          {commands}
        </header>
      )}
      {catalog ? (
        columns
      ) : (
        <Body className={layout === 'canvas' ? 'fl-body' : 'fl-bw-body'}>{columns}</Body>
      )}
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
