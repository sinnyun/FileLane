import { TitleBar } from './TitleBar';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import FolderKanbanIcon from 'kubai-icons-react/line/icons/folder-kanban';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import FolderPlusIcon from 'kubai-icons-react/line/icons/folder-plus';
import HardDriveIcon from 'kubai-icons-react/line/icons/hard-drive';
import PanelRightIcon from 'kubai-icons-react/line/icons/panel-right';
import PanelRightCloseIcon from 'kubai-icons-react/line/icons/panel-right-close';
import PlusIcon from 'kubai-icons-react/line/icons/plus';
import PuzzleIcon from 'kubai-icons-react/line/icons/puzzle';
import RedoIcon from 'kubai-icons-react/line/icons/redo-2';
import SaveIcon from 'kubai-icons-react/line/icons/save';
import UndoIcon from 'kubai-icons-react/line/icons/undo-2';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem, IndexedEntrySummary, WorkspaceDocument } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';
import { FALLBACK_WORKSPACE_ID } from '../services/workspace.service';
import { AddItemModal, type AddItemMode } from './AddItemModal';
import { BrowseAddressBar, type ProjectSaveState } from './BrowseAddressBar';
import { ContextMenu } from './ContextMenu';
import { FallbackWorkspace } from './FallbackWorkspace';
import { FolderTreeSidebar, type LeftTreeTab } from './FolderTreeSidebar';
import { PluginManagerModal } from './PluginManagerModal';
import { startProjectBackgroundSync } from './projectBackgroundSync';
import { ProjectHomeView } from './ProjectHomeView';
import { ProjectManagerModal } from './ProjectManagerModal';
import {
  BROWSE_NODE_ID,
  createBrowseWorkspaceDocument,
  createProjectRootDocument,
  getParentPath,
  getPathBaseName,
  loadProjects,
  loadWebProjectDoc,
  makeProjectRecord,
  normalizePathKey,
  removeWebProjectDoc,
  saveProjects,
  saveWebProjectDoc,
  sortProjects,
  type AppViewMode,
  type ProjectRecord,
} from './projectStore';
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
  library?: boolean;
  onLibrary?: (open: boolean) => void;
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

export function AppShell({ kernel, library, onLibrary }: AppShellProps) {
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [projectManagerOpen, setProjectManagerOpen] = useState(false);
  const [addItemMode, setAddItemMode] = useState<AddItemMode | null>(null);
  const [leftTreeOpen, setLeftTreeOpen] = useState(true);
  const [leftTreeTab, setLeftTreeTab] = useState<LeftTreeTab>('browser');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activePanelId, setActivePanelId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<WorkspaceTabRecord[]>([
    { id: 'ws-main', label: '主画布', doc: null },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('ws-main');

  // ── Dual-mode state: Ephemeral Browse Mode vs Persisted Project Mode ──
  const [viewMode, setViewMode] = useState<AppViewMode>('browse');
  const [browseHistory, setBrowseHistory] = useState<string[]>([]);
  const [browseHistoryIndex, setBrowseHistoryIndex] = useState(-1);
  const [browseRefreshTick, setBrowseRefreshTick] = useState(0);
  const [projects, setProjects] = useState<ProjectRecord[]>(() => loadProjects());
  const [openProjectIds, setOpenProjectIds] = useState<string[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [showProjectHome, setShowProjectHome] = useState(true);
  const [projectSaveState, setProjectSaveState] = useState<ProjectSaveState>('idle');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isLoadingDocRef = useRef(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const browseDocCacheRef = useRef<WorkspaceDocument | null>(null);
  const projectDocCacheRef = useRef<Map<string, WorkspaceDocument>>(new Map());
  const prewarmedProjectIdsRef = useRef<Set<string>>(new Set());
  const closeAddItemModal = useCallback(() => setAddItemMode(null), []);

  const openProjectIdSet = useMemo(() => new Set(openProjectIds), [openProjectIds]);
  const openProjects = useMemo(
    () =>
      openProjectIds
        .map((id) => projects.find((p) => p.id === id))
        .filter((p): p is ProjectRecord => Boolean(p)),
    [openProjectIds, projects],
  );
  const activeProject = useMemo(
    () => (showProjectHome ? null : (projects.find((p) => p.id === activeProjectId) ?? null)),
    [projects, activeProjectId, showProjectHome],
  );
  const currentBrowsePath =
    browseHistoryIndex >= 0 && browseHistoryIndex < browseHistory.length
      ? (browseHistory[browseHistoryIndex] ?? null)
      : null;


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

  const engines = kernel.workspace.listEngines().filter(engine => !engine.standalone);
  const activeEngine = kernel.workspace.getActiveEngine();
  const ActiveWorkspaceComponent = activeEngine?.component ?? FallbackWorkspace;
  const activePluginCount = plugins.filter((p) => p.active).length;

  const loadDocumentSilently = useCallback(
    (doc: WorkspaceDocument) => {
      isLoadingDocRef.current = true;
      kernel.state.loadWorkspaceDocument(doc);
      window.setTimeout(() => {
        isLoadingDocRef.current = false;
      }, 60);
    },
    [kernel],
  );

  const syncThumbProjectRoot = useCallback(
    (rootPath: string | null) => {
      void kernel.bridge.invoke(IPC_COMMANDS.THUMB_SET_PROJECT_ROOT, { rootPath });
    },
    [kernel],
  );

  // Keep backend mirrored thumbnail storage, idle full pre-warming, and live file
  // watching bound to the active project root.
  useEffect(() => {
    if (viewMode !== 'project' || !activeProject || showProjectHome) {
      syncThumbProjectRoot(null);
      return;
    }
    syncThumbProjectRoot(activeProject.rootPath);
    const shouldPrewarm = !prewarmedProjectIdsRef.current.has(activeProject.id);
    if (shouldPrewarm) {
      prewarmedProjectIdsRef.current.add(activeProject.id);
    }
    return startProjectBackgroundSync({
      ctx: kernel.ctx,
      bridge: kernel.bridge,
      tasks: kernel.tasks,
      rootPath: activeProject.rootPath,
      projectName: activeProject.name,
      prewarm: shouldPrewarm,
    });
  }, [activeProject, kernel, showProjectHome, syncThumbProjectRoot, viewMode]);

  const persistProjectDoc = useCallback(
    async (project: ProjectRecord, doc?: WorkspaceDocument, silent = false) => {
      const snapshot = doc ?? kernel.state.toWorkspaceDocument();
      const stamped: WorkspaceDocument = {
        ...snapshot,
        name: project.name,
        rootPath: project.rootPath,
        savedAt: new Date().toISOString(),
      };
      projectDocCacheRef.current.set(project.id, stamped);
      setProjectSaveState('saving');
      saveWebProjectDoc(project.id, stamped);
      try {
        if (kernel.bridge.isTauri()) {
          await kernel.bridge.invoke(IPC_COMMANDS.HOST_SAVE_WORKSPACE, {
            path: project.workspaceFilePath,
            document: stamped,
          });
        }
        setProjectSaveState('saved');
        if (!silent) {
          kernel.ui.pushToast(`已保存项目「${project.name}」`, 'success', 1600);
        }
      } catch (err) {
        setProjectSaveState('dirty');
        if (!silent) {
          kernel.ui.pushToast(
            `保存项目失败：${err instanceof Error ? err.message : '未知错误'}`,
            'error',
          );
        }
      }
    },
    [kernel],
  );

  // Debounced auto-save whenever in Project Mode and canvas state mutates.
  useEffect(() => {
    if (viewMode !== 'project' || !activeProject) {
      return;
    }
    const unsubscribe = kernel.state.subscribeNonViewport(() => {
      if (isLoadingDocRef.current) {
        return;
      }
      setProjectSaveState('dirty');
      if (autoSaveTimerRef.current !== null) {
        clearTimeout(autoSaveTimerRef.current);
      }
      autoSaveTimerRef.current = setTimeout(() => {
        autoSaveTimerRef.current = null;
        void persistProjectDoc(activeProject, undefined, true);
      }, 1200);
    });
    return () => {
      unsubscribe();
      if (autoSaveTimerRef.current !== null) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [activeProject, kernel, persistProjectDoc, viewMode]);

  const navigateBrowse = useCallback(
    (folderPath: string, title?: string, options?: { pushHistory?: boolean; revision?: number }) => {
      const trimmed = folderPath.trim();
      if (!trimmed) {
        return;
      }
      const pushHistory = options?.pushHistory !== false;
      const rev = options?.revision ?? browseRefreshTick;
      const doc = createBrowseWorkspaceDocument(
        trimmed,
        kernel.state.getState().viewport,
        title,
        rev,
      );
      browseDocCacheRef.current = doc;
      loadDocumentSilently(doc);
      kernel.state.setSelection([BROWSE_NODE_ID], false);

      if (pushHistory) {
        const targetKey = normalizePathKey(trimmed);
        setBrowseHistory((prev) => {
          const base = browseHistoryIndex >= 0 ? prev.slice(0, browseHistoryIndex + 1) : [];
          const last = base[base.length - 1];
          if (last && normalizePathKey(last) === targetKey) {
            return base;
          }
          const next = [...base, trimmed];
          setBrowseHistoryIndex(next.length - 1);
          return next;
        });
      }

      window.setTimeout(() => {
        kernel.ctx.emit('intent:fit-view', { padding: 0.14, nodeIds: [BROWSE_NODE_ID] });
      }, 60);
    },
    [browseHistoryIndex, browseRefreshTick, kernel, loadDocumentSilently],
  );

  // Subfolder double-click inside Browse Mode folder node replaces view in-place.
  useEffect(() => {
    const dispose = kernel.ctx.on('intent:browse-navigate', ({ path, title }) => {
      navigateBrowse(path, title);
    });
    return () => {
      dispose();
    };
  }, [kernel, navigateBrowse]);

  const handleBrowseBack = useCallback(() => {
    if (browseHistoryIndex <= 0) {
      return;
    }
    const nextIdx = browseHistoryIndex - 1;
    const target = browseHistory[nextIdx];
    if (!target) {
      return;
    }
    setBrowseHistoryIndex(nextIdx);
    navigateBrowse(target, undefined, { pushHistory: false });
  }, [browseHistory, browseHistoryIndex, navigateBrowse]);

  const handleBrowseForward = useCallback(() => {
    if (browseHistoryIndex < 0 || browseHistoryIndex >= browseHistory.length - 1) {
      return;
    }
    const nextIdx = browseHistoryIndex + 1;
    const target = browseHistory[nextIdx];
    if (!target) {
      return;
    }
    setBrowseHistoryIndex(nextIdx);
    navigateBrowse(target, undefined, { pushHistory: false });
  }, [browseHistory, browseHistoryIndex, navigateBrowse]);

  const handleBrowseUp = useCallback(() => {
    if (!currentBrowsePath) {
      return;
    }
    const parent = getParentPath(currentBrowsePath);
    if (parent) {
      navigateBrowse(parent);
    }
  }, [currentBrowsePath, navigateBrowse]);

  const handleBrowseRefresh = useCallback(() => {
    if (!currentBrowsePath) {
      return;
    }
    const nextRev = browseRefreshTick + 1;
    setBrowseRefreshTick(nextRev);
    navigateBrowse(currentBrowsePath, undefined, { pushHistory: false, revision: nextRev });
  }, [browseRefreshTick, currentBrowsePath, navigateBrowse]);

  const openProjectRecord = useCallback(
    async (project: ProjectRecord, fallbackInitialDoc?: WorkspaceDocument) => {
      if (viewMode === 'project' && activeProject && !showProjectHome && activeProject.id !== project.id) {
        const outgoingDoc = kernel.state.toWorkspaceDocument();
        projectDocCacheRef.current.set(activeProject.id, outgoingDoc);
        void persistProjectDoc(activeProject, outgoingDoc, true);
      }
      if (viewMode === 'browse') {
        browseDocCacheRef.current = kernel.state.toWorkspaceDocument();
      }

      let loadedDoc: WorkspaceDocument | null = projectDocCacheRef.current.get(project.id) ?? null;
      if (!loadedDoc && kernel.bridge.isTauri()) {
        try {
          loadedDoc = await kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_WORKSPACE, {
            path: project.workspaceFilePath,
          });
        } catch {
          loadedDoc = null;
        }
      }
      if (!loadedDoc) {
        loadedDoc = loadWebProjectDoc(project.id);
      }
      if (!loadedDoc) {
        loadedDoc =
          fallbackInitialDoc ?? createProjectRootDocument(project, kernel.state.getState().viewport);
        await persistProjectDoc(project, loadedDoc, true);
      }

      projectDocCacheRef.current.set(project.id, loadedDoc);
      const now = new Date().toISOString();
      const updatedProject: ProjectRecord = { ...project, lastOpenedAt: now };
      setProjects((prev) => {
        const targetPathKey = normalizePathKey(updatedProject.rootPath);
        const next = sortProjects([
          updatedProject,
          ...prev.filter(
            (p) => p.id !== updatedProject.id && normalizePathKey(p.rootPath) !== targetPathKey,
          ),
        ]);
        saveProjects(next);
        return next;
      });
      setOpenProjectIds((prev) => (prev.includes(updatedProject.id) ? prev : [...prev, updatedProject.id]));
      setActiveProjectId(updatedProject.id);
      setShowProjectHome(false);
      setViewMode('project');
      setLeftTreeTab('canvas');
      setProjectSaveState('saved');
      syncThumbProjectRoot(updatedProject.rootPath);
      loadDocumentSilently(loadedDoc);
      window.setTimeout(() => {
        kernel.ctx.emit('intent:fit-view', { padding: 0.22 });
      }, 60);
    },
    [activeProject, kernel, loadDocumentSilently, persistProjectDoc, showProjectHome, syncThumbProjectRoot, viewMode],
  );

  const handleCloseProjectTab = useCallback(
    (projectId: string) => {
      const closing = projects.find((p) => p.id === projectId);
      if (closing && activeProjectId === projectId && !showProjectHome) {
        const outgoing = kernel.state.toWorkspaceDocument();
        projectDocCacheRef.current.set(projectId, outgoing);
        void persistProjectDoc(closing, outgoing, true);
      }
      setOpenProjectIds((prev) => {
        const next = prev.filter((id) => id !== projectId);
        if (activeProjectId === projectId) {
          const fallbackId = next[next.length - 1] ?? null;
          if (fallbackId) {
            const fallbackProj = projects.find((p) => p.id === fallbackId);
            if (fallbackProj) {
              void openProjectRecord(fallbackProj);
            } else {
              setActiveProjectId(null);
              setShowProjectHome(true);
            }
          } else {
            setActiveProjectId(null);
            setShowProjectHome(true);
          }
        }
        return next;
      });
    },
    [activeProjectId, kernel, openProjectRecord, persistProjectDoc, projects, showProjectHome],
  );

  const handleGoProjectHome = useCallback(() => {
    if (viewMode === 'project' && activeProject && !showProjectHome) {
      const outgoing = kernel.state.toWorkspaceDocument();
      projectDocCacheRef.current.set(activeProject.id, outgoing);
      void persistProjectDoc(activeProject, outgoing, true);
    }
    setViewMode('project');
    setShowProjectHome(true);
    setLeftTreeTab('canvas');
  }, [activeProject, kernel, persistProjectDoc, showProjectHome, viewMode]);

  const handlePromoteToProject = useCallback(
    (folderPath: string, name?: string) => {
      const targetKey = normalizePathKey(folderPath);
      const existing = projects.find((p) => normalizePathKey(p.rootPath) === targetKey);
      const project = existing ?? makeProjectRecord(folderPath, name || getPathBaseName(folderPath));
      const initialDoc = createProjectRootDocument(project, kernel.state.getState().viewport);
      void openProjectRecord(project, initialDoc).then(() => {
        kernel.ui.pushToast(
          existing
            ? `已切换到项目「${project.name}」`
            : `已将「${project.name}」设为项目（数据存于 .filelane/project.json）`,
          'success',
          2600,
        );
      });
    },
    [kernel, openProjectRecord, projects],
  );

  const handleSwitchMode = useCallback(
    (nextMode: AppViewMode) => {
      if (nextMode === viewMode) {
        return;
      }
      if (nextMode === 'browse') {
        if (activeProject) {
          void persistProjectDoc(activeProject, undefined, true);
        }
        setViewMode('browse');
        setLeftTreeTab('browser');
        const targetPath = currentBrowsePath ?? activeProject?.rootPath ?? null;
        if (targetPath) {
          navigateBrowse(targetPath, undefined, {
            pushHistory: currentBrowsePath === null,
          });
        } else if (browseDocCacheRef.current) {
          loadDocumentSilently(browseDocCacheRef.current);
        }
      } else {
        // Switching to Project Mode always opens Project Home if no project tab is active.
        if (viewMode === 'browse') {
          browseDocCacheRef.current = kernel.state.toWorkspaceDocument();
        }
        setViewMode('project');
        setLeftTreeTab('canvas');
        if (activeProjectId && openProjectIds.includes(activeProjectId) && !showProjectHome) {
          const target = projects.find((p) => p.id === activeProjectId);
          if (target) {
            void openProjectRecord(target);
            return;
          }
        }
        setShowProjectHome(true);
      }
    },
    [
      activeProject,
      activeProjectId,
      currentBrowsePath,
      kernel,
      loadDocumentSilently,
      navigateBrowse,
      openProjectIds,
      openProjectRecord,
      persistProjectDoc,
      projects,
      showProjectHome,
      viewMode,
    ],
  );

  const handleCreateProjectFromPicker = useCallback(async () => {
    try {
      const res = await kernel.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
        title: '选择项目主文件夹',
      });
      if (res.path) {
        setProjectManagerOpen(false);
        handlePromoteToProject(res.path);
      }
    } catch (err) {
      kernel.ui.pushToast(
        `选择文件夹失败：${err instanceof Error ? err.message : '未知错误'}`,
        'error',
      );
    }
  }, [handlePromoteToProject, kernel]);

  const handleRenameProject = useCallback((projectId: string, nextName: string) => {
    setProjects((prev) => {
      const next = sortProjects(
        prev.map((p) => (p.id === projectId ? { ...p, name: nextName } : p)),
      );
      saveProjects(next);
      return next;
    });
  }, []);

  const handleTogglePinProject = useCallback((projectId: string) => {
    setProjects((prev) => {
      const next = sortProjects(
        prev.map((p) => (p.id === projectId ? { ...p, pinned: !p.pinned } : p)),
      );
      saveProjects(next);
      return next;
    });
  }, []);

  const handleRemoveProject = useCallback(
    (projectId: string) => {
      removeWebProjectDoc(projectId);
      projectDocCacheRef.current.delete(projectId);
      setOpenProjectIds((prev) => prev.filter((id) => id !== projectId));
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== projectId);
        saveProjects(next);
        return next;
      });
      if (activeProjectId === projectId) {
        setActiveProjectId(null);
        setShowProjectHome(true);
        setProjectSaveState('idle');
      }
      kernel.ui.pushToast('已从项目列表移除（磁盘文件未被删除）', 'info', 2000);
    },
    [activeProjectId, kernel],
  );

  const handleSelectFolder = useCallback(
    (folderId: string) => {
      kernel.state.setSelection([folderId], false);
      kernel.ctx.emit('intent:fit-view', { padding: 0.28, nodeIds: [folderId] });
    },
    [kernel],
  );

  const handleOpenSystemFolder = useCallback(
    (entry: { name: string; path: string }) => {
      // Browse mode: strictly 1:1 ephemeral folder replacement.
      if (viewMode === 'browse') {
        navigateBrowse(entry.path, entry.name);
        return;
      }

      // Project mode: open or focus folder node inside the full canvas layout.
      const targetKey = normalizePathKey(entry.path);
      const stateSnap = kernel.state.getState();
      for (const item of stateSnap.items.values()) {
        if (
          (item.kind === 'folder' || item.kind === 'group') &&
          item.sourcePath &&
          normalizePathKey(item.sourcePath) === targetKey
        ) {
          kernel.state.setSelection([item.id], false);
          kernel.ctx.emit('intent:fit-view', { padding: 0.28, nodeIds: [item.id] });
          return;
        }
      }

      let maxRight = 80;
      let hasTopLevel = false;
      for (const item of stateSnap.items.values()) {
        if (item.parentGroupId === null) {
          hasTopLevel = true;
          maxRight = Math.max(maxRight, item.position.x + item.size.width + 64);
        }
      }

      const newFolderId = `dir-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const newFolder: CanvasItem = {
        id: newFolderId,
        kind: 'folder',
        title: entry.name || entry.path,
        sourcePath: entry.path,
        archiveSource: null,
        mimeType: null,
        position: { x: hasTopLevel ? maxRight : 100, y: 100 },
        size: { width: 420, height: 320 },
        rotation: 0,
        zIndex: stateSnap.items.size + 1,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          manual: true,
          lazyDirectory: true,
          collapsed: true,
          sizePolicy: 'auto',
        },
      };
      kernel.state.enqueueUpserts([newFolder]);
      kernel.state.flush();
      kernel.state.setSelection([newFolderId], false);
      kernel.ui.pushToast(`已在画布中打开「${newFolder.title}」`, 'success', 1800);
      window.setTimeout(() => {
        kernel.ctx.emit('intent:fit-view', { padding: 0.28, nodeIds: [newFolderId] });
      }, 60);
    },
    [kernel, navigateBrowse, viewMode],
  );

  const handleSelectSystemFile = useCallback(
    (entry: IndexedEntrySummary) => {
      const normalize = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      const targetKey = normalize(entry.path);
      const stateSnap = kernel.state.getState();
      for (const item of stateSnap.items.values()) {
        if (item.sourcePath && normalize(item.sourcePath) === targetKey) {
          kernel.state.setSelection([item.id], false);
          kernel.ctx.emit('intent:fit-view', { padding: 0.35, nodeIds: [item.id] });
          return;
        }
      }
    },
    [kernel],
  );

  const handlePreviewSystemFile = useCallback(
    (entry: IndexedEntrySummary) => {
      const previewItem: CanvasItem = {
        id: entry.id,
        kind: entry.kind,
        title: entry.name,
        sourcePath: entry.path,
        archiveSource: null,
        mimeType: entry.mimeType,
        position: { x: 0, y: 0 },
        size: { width: 240, height: 180 },
        rotation: 0,
        zIndex: 0,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'original',
        metadata: {
          size: entry.size,
          mtimeMs: entry.mtimeMs,
        },
      };
      void kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_QUICKLOOK, { item: previewItem });
    },
    [kernel],
  );

  const handleExpandSubFolder = useCallback(
    (parentFolderId: string, subFolder: CanvasItem) => {
      kernel.ctx.emit('intent:open-subfolder', { parentFolderId, subFolder });
    },
    [kernel],
  );

  const handleCollapseSubFolder = useCallback(
    (subFolderId: string) => {
      kernel.ctx.emit('intent:collapse-subfolder', { subFolderId });
    },
    [kernel],
  );

  const handlePickLocalDirectory = useCallback(() => {
    void kernel.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
      title: '选择要浏览的本地目录',
    });
  }, [kernel]);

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

  const shell = (
    <div className="fl-shell" style={library ? { display: 'none' } : undefined} data-testid="app-shell">
      <div className="fl-workspace-tabs" role="tablist" aria-label="工作区标签栏">
        {viewMode === 'project' ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={showProjectHome || activeProjectId === null}
              className={
                showProjectHome || activeProjectId === null
                  ? 'fl-ws-tab fl-ws-tab-home is-active'
                  : 'fl-ws-tab fl-ws-tab-home'
              }
              onClick={handleGoProjectHome}
            >
              <FolderKanbanIcon size={11} />
              项目主页
            </button>
            {openProjects.map((proj) => {
              const isSelected = !showProjectHome && proj.id === activeProjectId;
              return (
                <div
                  key={proj.id}
                  role="tab"
                  aria-selected={isSelected}
                  className={isSelected ? 'fl-ws-tab fl-ws-tab-proj is-active' : 'fl-ws-tab fl-ws-tab-proj'}
                  onClick={() => {
                    if (proj.id !== activeProjectId || showProjectHome) {
                      void openProjectRecord(proj);
                    }
                  }}
                >
                  <span className="truncate" style={{ maxWidth: 150 }}>
                    {proj.name}
                  </span>
                  <button
                    type="button"
                    className="fl-ws-tab-close"
                    title={`关闭「${proj.name}」标签（自动保存）`}
                    aria-label={`关闭 ${proj.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseProjectTab(proj.id);
                    }}
                  >
                    <XIcon size={10} />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="fl-ws-tab-add"
              title="回到项目主页打开或新建项目"
              aria-label="打开更多项目"
              onClick={handleGoProjectHome}
            >
              <PlusIcon size={12} />
            </button>
          </>
        ) : (
          <>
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
          </>
        )}
        <div className="fl-breadcrumb" title={breadcrumbLabel ?? canvasState.workspaceName}>
          <span>
            {viewMode === 'project' && showProjectHome
              ? '项目主页'
              : viewMode === 'project' && activeProject
                ? activeProject.name
                : canvasState.workspaceName || 'FileLane'}
          </span>
          {breadcrumbLabel && !(viewMode === 'project' && showProjectHome) ? (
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
          <div className="fl-mode-switch" role="group" aria-label="视图模式切换">
            <button
              type="button"
              className={viewMode === 'browse' ? 'fl-mode-btn is-active' : 'fl-mode-btn'}
              onClick={() => handleSwitchMode('browse')}
              title="浏览模式：类似资源管理器，一对一查看文件夹且不保存项目文件"
            >
              <HardDriveIcon size={12} />
              浏览模式
            </button>
            <button
              type="button"
              className={viewMode === 'project' ? 'fl-mode-btn is-active' : 'fl-mode-btn'}
              onClick={() => handleSwitchMode('project')}
              title="项目模式：完整画布布局，数据存储在项目目录的 .filelane/project.json"
            >
              <FolderKanbanIcon size={12} />
              项目模式
            </button>
          </div>
          <button
            type="button"
            className="fl-btn"
            onClick={() => setProjectManagerOpen(true)}
            title="打开项目管理"
          >
            项目 ({projects.length})
          </button>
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
              bridge={kernel.bridge}
              items={canvasState.items}
              relations={canvasState.relations}
              selection={canvasState.selection}
              rootPath={canvasState.rootPath}
              activeTab={leftTreeTab}
              onTabChange={setLeftTreeTab}
              activeBrowsePath={viewMode === 'browse' ? currentBrowsePath : null}
              extraTabs={viewMode === 'project' ? uiSnapshot.leftTreeTabs : undefined}
              pluginCtx={kernel.ctx}
              onSelectFolder={handleSelectFolder}
              onOpenSystemFolder={handleOpenSystemFolder}
              onSelectSystemFile={handleSelectSystemFile}
              onPreviewSystemFile={handlePreviewSystemFile}
              onExpandSubFolder={handleExpandSubFolder}
              onCollapseSubFolder={handleCollapseSubFolder}
              onPickLocalDirectory={handlePickLocalDirectory}
            />
            <TaskPanel tasks={kernel.tasks} />
          </div>
        ) : null}
        <div className="fl-workspace-host" style={{ display: 'flex', flexDirection: 'column' }}>
          <BrowseAddressBar
            mode={viewMode}
            currentPath={currentBrowsePath}
            canGoBack={browseHistoryIndex > 0}
            canGoForward={browseHistoryIndex >= 0 && browseHistoryIndex < browseHistory.length - 1}
            onGoBack={handleBrowseBack}
            onGoForward={handleBrowseForward}
            onGoUp={handleBrowseUp}
            onRefresh={handleBrowseRefresh}
            onNavigatePath={(path) => navigateBrowse(path)}
            onPromoteToProject={(path) => handlePromoteToProject(path)}
            activeProject={activeProject}
            projectSaveState={projectSaveState}
            onOpenProjectManager={() => setProjectManagerOpen(true)}
            onSaveProject={() => {
              if (activeProject) {
                void persistProjectDoc(activeProject);
              }
            }}
            onBrowseProjectRoot={() => {
              if (activeProject) {
                handleSwitchMode('browse');
                navigateBrowse(activeProject.rootPath, activeProject.name);
              }
            }}
          />
          <div style={{ position: 'relative', flex: '1 1 0', minHeight: 0, width: '100%' }}>
            {viewMode === 'project' && showProjectHome ? (
              <ProjectHomeView
                projects={projects}
                openProjectIds={openProjectIdSet}
                currentBrowsePath={currentBrowsePath}
                onOpenProject={(projectId) => {
                  const target = projects.find((p) => p.id === projectId);
                  if (target) {
                    void openProjectRecord(target);
                  }
                }}
                onCreateFromPicker={() => {
                  void handleCreateProjectFromPicker();
                }}
                onPromoteCurrentBrowse={() => {
                  if (currentBrowsePath) {
                    handlePromoteToProject(currentBrowsePath);
                  }
                }}
                onRenameProject={handleRenameProject}
                onTogglePinProject={handleTogglePinProject}
                onRemoveProject={handleRemoveProject}
              />
            ) : (
              <>
                <ActiveWorkspaceComponent ctx={kernel.ctx} />
                {uiSnapshot.canvasOverlays.length > 0 && (
                  <div className="fl-overlays-layer">
                    {uiSnapshot.canvasOverlays.map((overlay) => {
                      const Overlay = overlay.component;
                      return <Overlay key={overlay.id} ctx={kernel.ctx} />;
                    })}
                  </div>
                )}
              </>
            )}
          </div>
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

      <ProjectManagerModal
        open={projectManagerOpen}
        projects={projects}
        activeProjectId={activeProjectId}
        currentBrowsePath={currentBrowsePath}
        onClose={() => setProjectManagerOpen(false)}
        onOpenProject={(projectId) => {
          const target = projects.find((p) => p.id === projectId);
          if (target) {
            void openProjectRecord(target);
          }
        }}
        onCreateFromPicker={() => {
          void handleCreateProjectFromPicker();
        }}
        onPromoteCurrentBrowse={() => {
          if (currentBrowsePath) {
            setProjectManagerOpen(false);
            handlePromoteToProject(currentBrowsePath);
          }
        }}
        onRenameProject={handleRenameProject}
        onTogglePinProject={handleTogglePinProject}
        onRemoveProject={handleRemoveProject}
      />

      <ContextMenu kernel={kernel} />
      <ToastHost kernel={kernel} />
    </div>
  );

  return (
    <>
      {onLibrary && (
        <TitleBar
          active={library ? '项目库' : viewMode === 'browse' ? '浏览' : '项目'}
          onChange={(name) => {
            onLibrary(name === '项目库');
            if (name !== '项目库') handleSwitchMode(name === '浏览' ? 'browse' : 'project');
          }}
        />
      )}
      {shell}
    </>
  );
}
