import { useState, useSyncExternalStore } from 'react';
import type { FrontendKernel } from '@core/kernel/kernel';
import { WorkspaceFrame } from './WorkspaceFrame';
import './StudioWorkspace.css';

export function StudioWorkspace({ kernel, onOpenProject }: {
  kernel: FrontendKernel;
  onOpenProject: () => void;
}) {
  const contributions = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot().workspaceContributions,
  );
  const canvas = useSyncExternalStore(
    (listener) => kernel.state.subscribeNonViewport(listener),
    () => kernel.state.getNonViewportState(),
  );
  const tabs = contributions.filter((slot) =>
    slot.region === 'studio-tab' && (!slot.workspaces || slot.workspaces.includes('studio')),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set());
  const activeId = tabs.find((tab) => tab.id === selectedId)?.id ?? tabs[0]?.id;
  const select = (id: string) => {
    setSelectedId(id);
    setVisited((previous) => new Set([...previous, ...(activeId ? [activeId] : []), id]));
  };

  return (
    <div className="fl-bw-shell fl-studio">
      <WorkspaceFrame
        layout="browser"
        toolbar={
          <div
            className="fl-studio-tabs"
            role="tablist"
            aria-label="工作室功能"
            onKeyDown={(event) => {
              const index = tabs.findIndex((tab) => tab.id === activeId);
              const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
                : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
              if (next < 0 || !tabs[next]) return;
              event.preventDefault();
              select(tabs[next].id);
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}
          >
            {tabs.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" role="tab" id={`studio-tab-${id}`}
                aria-selected={id === activeId} aria-controls={`studio-panel-${id}`}
                tabIndex={id === activeId ? 0 : -1} onClick={() => select(id)}>
                {Icon && <Icon size={15} />}
                {label ?? id}
              </button>
            ))}
          </div>
        }
        toolbarEnd={
          <div className="fl-studio-context">
            <span className="fl-studio-project-chip" title={canvas.rootPath ?? undefined}>
              {canvas.rootPath ? `当前项目：${canvas.rootPath}` : '尚未打开项目'}
            </span>
            <button type="button" className="fl-studio-project-link" onClick={onOpenProject}>
              前往项目
            </button>
          </div>
        }
        center={
          <main className="fl-studio-content">
            {tabs.length === 0 && <p>请在插件管理中启用工作室工具。</p>}
            {tabs.map(({ id, component: Component }) => (
              <div key={id} role="tabpanel" id={`studio-panel-${id}`}
                aria-labelledby={`studio-tab-${id}`} hidden={id !== activeId}>
                {(id === activeId || visited.has(id)) && <Component ctx={kernel.ctx} workspace="studio" />}
              </div>
            ))}
          </main>
        }
        status={<span>工作室 · {tabs.length} 个工具</span>}
      />
    </div>
  );
}
