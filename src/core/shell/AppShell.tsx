import { useCallback, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import type { WorkspaceDocument } from '@shared/domain';
import type { FrontendKernel } from '../kernel/kernel';
import { FALLBACK_WORKSPACE_ID } from '../services/workspace.service';
import { AddItemModal, type AddItemMode } from './AddItemModal';
import { ContextMenu } from './ContextMenu';
import { FallbackWorkspace } from './FallbackWorkspace';
import { PluginManagerModal } from './PluginManagerModal';
import './AppShell.css';

export interface AppShellProps {
  kernel: FrontendKernel;
}

export function AppShell({ kernel }: AppShellProps) {
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [addItemMode, setAddItemMode] = useState<AddItemMode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const closeAddItemModal = useCallback(() => setAddItemMode(null), []);

  const plugins = useSyncExternalStore(
    (listener) => kernel.subscribe(listener),
    () => kernel.getPlugins(),
  );
  const uiSnapshot = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot(),
  );
  const activeEngineId = useSyncExternalStore(
    (listener) => kernel.workspace.subscribe(listener),
    () => kernel.workspace.getActiveId(),
  );
  const canvasState = useSyncExternalStore(
    (listener) => kernel.state.subscribe(listener),
    () => kernel.state.getState(),
  );
  const subscribeHistory = useCallback(
    (listener: () => void) => {
      const unsubscribeState = kernel.state.subscribe(listener);
      const unsubscribeTemporal = kernel.state.temporal.subscribe(listener);
      return () => {
        unsubscribeState();
        unsubscribeTemporal();
      };
    },
    [kernel],
  );
  const canUndo = useSyncExternalStore(
    subscribeHistory,
    () => kernel.state.getHistoryState().canUndo,
  );
  const canRedo = useSyncExternalStore(
    subscribeHistory,
    () => kernel.state.getHistoryState().canRedo,
  );

  const engines = kernel.workspace.listEngines();
  const activeEngine = kernel.workspace.getActiveEngine();
  const ActiveWorkspaceComponent = activeEngine?.component ?? FallbackWorkspace;
  const activePluginCount = plugins.filter((p) => p.active).length;

  const handleOpenClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      const doc = JSON.parse(text) as WorkspaceDocument;
      if (doc && Array.isArray(doc.items) && Array.isArray(doc.relations)) {
        kernel.state.loadWorkspaceDocument(doc);
      }
    } catch (err) {
      console.warn('[AppShell] Failed to open workspace document:', err);
    }
  };

  const handleSaveClick = () => {
    const doc = kernel.state.toWorkspaceDocument();
    const json = JSON.stringify(doc, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const safeName = (doc.name || 'workspace').replace(/[^a-zA-Z0-9._-]+/g, '-');
    anchor.href = url;
    anchor.download = `${safeName}.filelane.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fl-shell" data-testid="app-shell">
      <header className="fl-topbar">
        <div className="fl-topbar-group">
          <div className="fl-brand">
            <span className="fl-brand-dot" />
            <span>FileLane</span>
          </div>
          <span className="fl-divider" />
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.filelane.json"
            style={{ display: 'none' }}
            onChange={(event) => {
              void handleFileChange(event);
            }}
          />
          <button type="button" className="fl-btn" onClick={handleOpenClick}>
            Open
          </button>
          <button type="button" className="fl-btn" onClick={handleSaveClick}>
            Save
          </button>
          <button
            type="button"
            className="fl-btn"
            onClick={() => kernel.state.undo()}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            Undo
          </button>
          <button
            type="button"
            className="fl-btn"
            onClick={() => kernel.state.redo()}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
          >
            Redo
          </button>
          <span className="fl-divider" />
          <button type="button" className="fl-btn" onClick={() => setAddItemMode('folder')}>
            Add Folder
          </button>
          <button type="button" className="fl-btn" onClick={() => setAddItemMode('node')}>
            Add Node
          </button>
          {uiSnapshot.toolbarActions.length > 0 && (
            <>
              <span className="fl-divider" />
              <div className="fl-toolbar-slot">
                {uiSnapshot.toolbarActions.map((action) => (
                  <span key={action.id}>{action.render()}</span>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="fl-topbar-group">
          <select
            aria-label="Workspace Engine"
            className="fl-select"
            value={activeEngineId}
            onChange={(event) => kernel.workspace.switchTo(event.target.value)}
          >
            <option value={FALLBACK_WORKSPACE_ID}>Fallback List</option>
            {engines
              .filter((engine) => engine.id !== FALLBACK_WORKSPACE_ID)
              .map((engine) => (
                <option key={engine.id} value={engine.id}>
                  {engine.label}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="fl-btn fl-btn-primary"
            onClick={() => setPluginsOpen(true)}
          >
            Plugins ({activePluginCount})
          </button>
        </div>
      </header>

      <main className="fl-body">
        <div className="fl-workspace-host">
          <ActiveWorkspaceComponent ctx={kernel.ctx} />
          {uiSnapshot.canvasOverlays.length > 0 && (
            <div className="fl-overlays-layer">
              {uiSnapshot.canvasOverlays.map((overlay) => {
                const Overlay = overlay.component;
                return <Overlay key={overlay.id} ctx={kernel.ctx} />;
              })}
            </div>
          )}
        </div>

        {uiSnapshot.sidebarPanels.length > 0 && (
          <aside className="fl-sidebar" aria-label="Sidebar Panels">
            {uiSnapshot.sidebarPanels.map((panel) => {
              const Panel = panel.component;
              return (
                <section key={panel.id} className="fl-sidebar-panel">
                  <div className="fl-sidebar-panel-header">{panel.title}</div>
                  <div className="fl-sidebar-panel-body">
                    <Panel ctx={kernel.ctx} />
                  </div>
                </section>
              );
            })}
          </aside>
        )}
      </main>

      <footer className="fl-statusbar">
        <div className="fl-status-group">
          <span className="fl-status-pill">{activeEngine?.label ?? 'Fallback List'}</span>
          <span>
            Items: {canvasState.items.size} / {canvasState.indexedTotalCount} indexed
          </span>
          {canvasState.isScanning && <span>Scanning…</span>}
        </div>
        <div className="fl-status-group">
          <span>
            Zoom {Math.round(canvasState.viewport.zoom * 100)}% ({Math.round(canvasState.viewport.x)},{' '}
            {Math.round(canvasState.viewport.y)})
          </span>
          <span>
            Plugins: {activePluginCount}/{plugins.length}
          </span>
        </div>
      </footer>

      {uiSnapshot.omniModals.map((modal) => {
        const Modal = modal.component;
        return <Modal key={modal.id} ctx={kernel.ctx} />;
      })}

      <AddItemModal
        key={addItemMode ?? 'closed'}
        kernel={kernel}
        mode={addItemMode}
        onClose={closeAddItemModal}
      />

      <PluginManagerModal
        kernel={kernel}
        open={pluginsOpen}
        onClose={() => setPluginsOpen(false)}
      />

      <ContextMenu kernel={kernel} />
    </div>
  );
}
