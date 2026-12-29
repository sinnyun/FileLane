import { CopyIcon, MinusIcon, SquareIcon, XIcon } from '@shared/icons';
import type { FrontendKernel } from '../kernel/kernel';
import { useEffect, useState, useSyncExternalStore, Fragment } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './TitleBar.css';

import { workspaceLabels } from '../services/workspaceIds';
const workspaces = Object.values(workspaceLabels);
const appWindow = isTauri() ? getCurrentWindow() : null;

type Workspace = (typeof workspaces)[number];
export function TitleBar({
  kernel,
  active,
  onChange,
}: {
  kernel?: FrontendKernel;
  active?: Workspace;
  onChange?: (name: Workspace) => void;
}) {
  const actions = useSyncExternalStore(
    (cb) => kernel?.ui.subscribe(cb) ?? (() => {}),
    () => kernel?.ui.getSnapshot().titleActions,
  );
  const [selected, setSelected] = useState<(typeof workspaces)[number]>('浏览');
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!appWindow) return;
    const refresh = () => void appWindow.isMaximized().then(setMaximized);
    refresh();
    window.addEventListener('resize', refresh);
    return () => window.removeEventListener('resize', refresh);
  }, []);

  const sizeLabel = maximized ? '还原' : '最大化';
  return (
    <header className="fl-titlebar" data-tauri-drag-region>
      <div className="fl-brand" data-tauri-drag-region>
        <strong data-tauri-drag-region>FileLane</strong>
        {actions?.map((action) => (
          <Fragment key={action.id}>{action.render()}</Fragment>
        ))}
      </div>
      <div className="fl-workspace-switch" role="group" aria-label="工作空间">
        {workspaces.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={(active ?? selected) === name}
            onClick={() => {
              setSelected(name);
              onChange?.(name);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {appWindow && (
        <div className="fl-window-controls">
          <button
            type="button"
            title="最小化"
            aria-label="最小化"
            onClick={() => void appWindow.minimize()}
          >
            <MinusIcon size={12} />
          </button>
          <button
            type="button"
            title={sizeLabel}
            aria-label={sizeLabel}
            onClick={() => void appWindow.toggleMaximize()}
          >
            {maximized ? <CopyIcon size={12} /> : <SquareIcon size={12} />}
          </button>
          <button
            type="button"
            title="关闭"
            aria-label="关闭"
            onClick={() => void appWindow.close()}
          >
            <XIcon size={12} />
          </button>
        </div>
      )}
    </header>
  );
}
