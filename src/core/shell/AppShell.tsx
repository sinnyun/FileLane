import { useCallback, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import FolderPlusIcon from 'kubai-icons-react/line/icons/folder-plus';
import PanelRightIcon from 'kubai-icons-react/line/icons/panel-right';
import PanelRightCloseIcon from 'kubai-icons-react/line/icons/panel-right-close';
import PlusIcon from 'kubai-icons-react/line/icons/plus';
import PuzzleIcon from 'kubai-icons-react/line/icons/puzzle';
import RedoIcon from 'kubai-icons-react/line/icons/redo-2';
import SaveIcon from 'kubai-icons-react/line/icons/save';
import UndoIcon from 'kubai-icons-react/line/icons/undo-2';
import type { WorkspaceDocument } from '@shared/domain';
import type { FrontendKernel } from '../kernel/kernel';
import { FALLBACK_WORKSPACE_ID } from '../services/workspace.service';
import { AddItemModal, type AddItemMode } from './AddItemModal';
import { ContextMenu } from './ContextMenu';
import { EdgeLabelModal, RenameModal } from './RenameModal';
import { FallbackWorkspace } from './FallbackWorkspace';
import { FolderTreeSidebar } from './FolderTreeSidebar';
import { PluginManagerModal } from './PluginManagerModal';
import { TaskPanel } from './TaskPanel';
import { ToastHost } from './ToastHost';
import './AppShell.css';
import './AppShellPanels.css';

interface WorkspaceTabRecord {
  id: string;
  label: string;
  doc: WorkspaceDocument | null;
}

export interface AppShellProps {
  kernel: FrontendKernel;
}

/** Isolated status-bar zoom readout so pan/zoom never re-renders the shell tree. */
function StatusBarViewport({ kernel }: { kernel: FrontendKernel }) {
  const viewport = useSyncExternalStore(
    (listener) => kernel.state.subscribeViewport(listener),
    () => kernel.state.getState().viewport,
  );
  return (
    <span>
      缩放 {Math.round(viewport.zoom * 100)}% ({Math.round(viewport.x)},{' '}
      {Math.round(viewport.y)})
    </span>
  );
}

export function AppShell({ kernel }: AppShellProps) {
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [addItemMode, setAddItemMode] = useState<AddItemMode | null>(null);
  const [leftTreeOpen, setLeftTreeOpen] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activePanelId, setActivePanelId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<WorkspaceTabRecord[]>([
    { id: 'ws-main', label: '主画布', doc: null },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('ws-main');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const closeAddItemModal = useCallback(() => setAddItemMode(null), []);
  const closeRenameModal = useCallback(() => kernel.ui.closeRenameDialog(), [kernel]);
  const closeEdgeLabelModal = useCallback(() => kernel.ui.closeEdgeLabelDialog(), [kernel]);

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
    (listener) => kernel.state.subscribeNonViewport(listener),
    () => kernel.state.getNonViewportState(),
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
        kernel.ui.pushToast(`已打开工作区：${doc.name || file.name}`, 'success');
      } else {
        kernel.ui.pushToast('文件格式无效，缺少 items 或 relations', 'error');
      }
    } catch (err) {
      console.warn('[AppShell] Failed to open workspace document:', err);
      kernel.ui.pushToast('打开工作区文件失败', 'error');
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
    kernel.ui.pushToast(`已导出 ${safeName}.filelane.json`, 'success');
  };

  const activeSidebarPanel =
    uiSnapshot.sidebarPanels.find((panel) => panel.id === activePanelId) ??
    uiSnapshot.sidebarPanels[0] ??
    null;

  const selectedFirstId = Array.from(canvasState.selection)[0];
  const selectedItem = selectedFirstId ? canvasState.items.get(selectedFirstId) : undefined;
  const breadcrumbLabel = selectedItem?.sourcePath || selectedItem?.title || null;

  const handleSwitchTab = (targetId: string) => {
    if (targetId === activeTabId) {
      return;
    }
    const currentDoc = kernel.state.toWorkspaceDocument();
    const targetTab = tabs.find((t) => t.id === targetId);
    setTabs((prev) => prev.map((t) => (t.id === activeTabId ? { ...t, doc: currentDoc } : t)));
    setActiveTabId(targetId);
    if (targetTab?.doc) {
      kernel.state.loadWorkspaceDocument(targetTab.doc);
    } else {
      kernel.state.loadWorkspaceDocument({
        version: 1,
        name: targetTab?.label ?? '新画布',
        rootPath: null,
        viewport: currentDoc.viewport,
        items: [],
        relations: [],
        savedAt: new Date().toISOString(),
      });
    }
  };

  const handleAddTab = () => {
    const currentDoc = kernel.state.toWorkspaceDocument();
    const newId = `ws-${Date.now()}`;
    const label = `画布 ${tabs.length + 1}`;
    setTabs((prev) => [
      ...prev.map((t) => (t.id === activeTabId ? { ...t, doc: currentDoc } : t)),
      { id: newId, label, doc: null },
    ]);
    setActiveTabId(newId);
    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: label,
      rootPath: null,
      viewport: currentDoc.viewport,
      items: [],
      relations: [],
      savedAt: new Date().toISOString(),
    });
  };

  return (
    <div className="fl-shell" data-testid="app-shell">
      <div className="fl-workspace-tabs" role="tablist" aria-label="工作区标签栏">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.id === activeTabId}
            className={tab.id === activeTabId ? 'fl-ws-tab is-active' : 'fl-ws-tab'}
            onClick={() => handleSwitchTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
        <button
          type="button"
          className="fl-ws-tab-add"
          title="新建空白工作区标签"
          aria-label="新建工作区标签"
          onClick={handleAddTab}
        >
          <PlusIcon size={12} />
        </button>
        <div className="fl-breadcrumb" title={breadcrumbLabel ?? canvasState.workspaceName}>
          <span>{canvasState.workspaceName || 'FileLane'}</span>
          {breadcrumbLabel ? (
            <>
              <span className="fl-breadcrumb-sep">/</span>
              <span className="truncate">{breadcrumbLabel}</span>
            </>
          ) : null}
        </div>
      </div>

      <header className="fl-topbar">
        <div className="fl-topbar-group">
          <button
            type="button"
            className="fl-btn"
            onClick={() => setLeftTreeOpen((prev) => !prev)}
            title={leftTreeOpen ? '收起目录树' : '展开目录树'}
            aria-label={leftTreeOpen ? '收起目录树' : '展开目录树'}
          >
            <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}>
              {leftTreeOpen ? <PanelRightCloseIcon size={14} /> : <PanelRightIcon size={14} />}
            </span>
          </button>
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
          <button type="button" className="fl-btn" onClick={handleOpenClick} title="打开工作区文件 (.filelane.json)">
            <FolderOpenIcon size={14} />
            打开
          </button>
          <button type="button" className="fl-btn" onClick={handleSaveClick} title="保存工作区为 JSON">
            <SaveIcon size={14} />
            保存
          </button>
          <button
            type="button"
            className="fl-btn"
            onClick={() => {
              if (kernel.state.undo()) {
                kernel.ui.pushToast('已撤销', 'info', 1400);
              }
            }}
            disabled={!canUndo}
            title="撤销 (Ctrl+Z)"
            aria-label="撤销"
          >
            <UndoIcon size={14} />
            撤销
          </button>
          <button
            type="button"
            className="fl-btn"
            onClick={() => {
              if (kernel.state.redo()) {
                kernel.ui.pushToast('已重做', 'info', 1400);
              }
            }}
            disabled={!canRedo}
            title="重做 (Ctrl+Shift+Z)"
            aria-label="重做"
          >
            <RedoIcon size={14} />
            重做
          </button>
          <span className="fl-divider" />
          <button
            type="button"
            className="fl-btn"
            onClick={() => setAddItemMode('folder')}
            title="在画布上新建虚拟文件夹容器"
          >
            <FolderPlusIcon size={14} />
            新建文件夹
          </button>
          <button
            type="button"
            className="fl-btn"
            onClick={() => setAddItemMode('node')}
            title="在画布上新建节点"
          >
            <PlusIcon size={14} />
            新建节点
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
            aria-label="工作区引擎"
            className="fl-select"
            value={activeEngineId}
            onChange={(event) => kernel.workspace.switchTo(event.target.value)}
          >
            <option value={FALLBACK_WORKSPACE_ID}>备用列表</option>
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
            <PuzzleIcon size={14} />
            插件 ({activePluginCount})
          </button>
          {uiSnapshot.sidebarPanels.length > 0 && (
            <button
              type="button"
              className="fl-btn"
              onClick={() => setSidebarCollapsed((prev) => !prev)}
              title={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
              aria-label={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
            >
              {sidebarCollapsed ? <PanelRightIcon size={14} /> : <PanelRightCloseIcon size={14} />}
            </button>
          )}
        </div>
      </header>

      <main className="fl-body">
        {leftTreeOpen ? (
          <div className="fl-left-rail">
            <FolderTreeSidebar
              items={canvasState.items}
              selection={canvasState.selection}
              onSelectFolder={(folderId) => {
                kernel.state.setSelection([folderId], false);
                kernel.ctx.emit('intent:fit-view', { padding: 0.28 });
              }}
            />
            <TaskPanel tasks={kernel.tasks} />
          </div>
        ) : null}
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

        {uiSnapshot.sidebarPanels.length > 0 && !sidebarCollapsed && activeSidebarPanel && (
          <aside className="fl-sidebar" aria-label="侧边栏面板">
            <div className="fl-sidebar-tabs" role="tablist" aria-label="侧边栏切换">
              {uiSnapshot.sidebarPanels.map((panel) => {
                const active = panel.id === activeSidebarPanel.id;
                return (
                  <button
                    key={panel.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={active ? 'fl-sidebar-tab fl-sidebar-tab--active' : 'fl-sidebar-tab'}
                    onClick={() => setActivePanelId(panel.id)}
                  >
                    {panel.title}
                  </button>
                );
              })}
              <button
                type="button"
                className="fl-sidebar-collapse-btn"
                title="收起侧边栏"
                aria-label="收起侧边栏"
                onClick={() => setSidebarCollapsed(true)}
              >
                <PanelRightCloseIcon size={14} />
              </button>
            </div>
            <section
              key={activeSidebarPanel.id}
              className="fl-sidebar-panel fl-sidebar-panel-animated"
              role="tabpanel"
            >
              <div className="fl-sidebar-panel-body">
                {(() => {
                  const Panel = activeSidebarPanel.component;
                  return <Panel ctx={kernel.ctx} />;
                })()}
              </div>
            </section>
          </aside>
        )}
      </main>

      <footer className="fl-statusbar">
        <div className="fl-status-group">
          <span className="fl-status-pill">{activeEngine?.label ?? '备用列表'}</span>
          <span>
            项目：{canvasState.items.size} / 已索引 {canvasState.indexedTotalCount}
          </span>
          {canvasState.isScanning && <span>正在扫描…</span>}
        </div>
        <div className="fl-status-group">
          <StatusBarViewport kernel={kernel} />
          <span>
            插件：{activePluginCount}/{plugins.length}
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

      {uiSnapshot.renameTargetId && canvasState.items.get(uiSnapshot.renameTargetId) ? (
        <RenameModal
          key={uiSnapshot.renameTargetId}
          kernel={kernel}
          item={canvasState.items.get(uiSnapshot.renameTargetId)!}
          onClose={closeRenameModal}
        />
      ) : null}

      {uiSnapshot.edgeLabelTargetId && canvasState.relations.get(uiSnapshot.edgeLabelTargetId) ? (
        <EdgeLabelModal
          key={uiSnapshot.edgeLabelTargetId}
          kernel={kernel}
          relation={canvasState.relations.get(uiSnapshot.edgeLabelTargetId)!}
          onClose={closeEdgeLabelModal}
        />
      ) : null}

      <ToastHost kernel={kernel} />
    </div>
  );
}
