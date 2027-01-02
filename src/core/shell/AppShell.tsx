import { FileIcon, LayoutGridIcon, FolderKanbanIcon, FolderOpenIcon, FolderPlusIcon, PlusIcon, PuzzleIcon, RedoIcon, SaveIcon, UndoIcon, XIcon } from '@shared/icons';
import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { canvasFileSelection } from './canvasFileRequest';
import type { ToolbarActionSlot } from '../services/ui.service';
import { FocusedFolderBrowserProvider } from '../browser-workspace';
import { CommandMenu, RailToggle } from './WorkspaceControls';
import { checkFileIdentity } from './fileIdentity';
import { addBrowserFolderReference, type BrowserFolderReferenceTarget } from './folderReference';
import { canOpenWorkspace } from '@shared/workspaceValidation';
import { projectTree, projectSidebar, showDevMetrics } from './projectSettings';
import { TitleBar } from './TitleBar';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
} from 'react';
import type { CanvasItem, WorkspaceDocument } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';
import type { FolderPlacementTarget } from '../services/folderPlacement.service';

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
  createProjectRootDocument,
  getPathBaseName,
  loadProjects,
  loadWebProjectDoc,
  makeProjectRecord,
  normalizePathKey,
  removeWebProjectDoc,
  saveProjects,
  saveWebProjectDoc,
  sortProjects,
  type ProjectRecord,
} from './projectStore';
import { TaskPanel } from './TaskPanel';
import { GlobalLayers } from './WorkspaceScope';
import './AppShell.css';
import { ProjectCanvasCommandMount, ProjectCanvasCommandTarget } from './ProjectCanvasCommands';
import './ProjectCanvasChrome.css';
import './AppShellPanels.css';

export interface AppShellProps {
  library?: boolean;
  onLibrary?: (open: boolean) => void;
  kernel: FrontendKernel;
  defaultProjectHome?: boolean;
  embedded?: boolean;
  hideTitleBar?: boolean;
  pendingProjectPath?: { path: string; nonce: number } | null;
  onOpenBrowsePath?: (path?: string, newTab?: boolean) => void;
  onFolderReferenceTarget?: (target: BrowserFolderReferenceTarget | null) => void;
}

/** Isolated status-bar zoom readout so pan/zoom never re-renders the shell tree. */
function StatusBarViewport({ kernel }: { kernel: FrontendKernel }) {
  const [devMetrics] = showDevMetrics.useValue();
  const viewport = useSyncExternalStore(
    (listener) => kernel.state.subscribeViewport(listener),
    () => kernel.state.getState().viewport,
  );
  const pct = Math.round(viewport.zoom * 100);
  const modeLabel =
    viewport.zoom < 0.65 ? '全景概览' : viewport.zoom >= 1.25 ? '精细看稿' : '标准视图';
  return (
    <span title="滚轮缩放可在全景概览与精细看稿间平滑过渡">
      缩放 {pct}% · {modeLabel}
      {devMetrics ? ` (${Math.round(viewport.x)}, ${Math.round(viewport.y)})` : ''}
    </span>
  );
}

function ProjectToolbarActions({ actions }: { actions: ToolbarActionSlot[] }) {
  const groups = new Map<string, ToolbarActionSlot[]>();
  for (const action of actions) {
    if (!action.group) continue;
    const entries = groups.get(action.group) ?? [];
    entries.push(action);
    groups.set(action.group, entries);
  }
  return actions.map((action) => {
    if (!action.group) {
      return action.placement === 'popover' ? (
        <CommandMenu key={action.id} label={action.label} icon={action.icon && <action.icon size={14} />} popover>
          {action.render()}
        </CommandMenu>
      ) : (
        <span key={action.id}>{action.render()}</span>
      );
    }
    const entries = groups.get(action.group)!;
    if (action !== entries[0]) return null;
    return (
      <CommandMenu key={'group:' + action.group} label={action.group} icon={action.groupIcon ? <action.groupIcon size={14} /> : action.icon ? <action.icon size={14} /> : undefined} popover>
        {entries.map((entry) => (
          <div key={entry.id} className="fl-project-command">
            {entry.placement === 'popover' && <span>{entry.label}</span>}
            {entry.render()}
          </div>
        ))}
      </CommandMenu>
    );
  });
}

export function AppShell({
  kernel,
  library,
  onLibrary,
  defaultProjectHome = false,
  embedded = false,
  hideTitleBar = false,
  pendingProjectPath = null,
  onOpenBrowsePath,
  onFolderReferenceTarget,
}: AppShellProps) {
  const [canvasCommandTarget, setCanvasCommandTarget] = useState<HTMLDivElement | null>(null);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [projectManagerOpen, setProjectManagerOpen] = useState(false);
  const [addItemMode, setAddItemMode] = useState<AddItemMode | null>(null);
  const [leftTreeOpen, setLeftTreeOpen] = projectTree.useValue();
  const [leftTreeTab, setLeftTreeTab] = useState<LeftTreeTab>('canvas');
  const [sidebarVisible, setSidebarVisible] = projectSidebar.useValue();
  const [devMetrics] = showDevMetrics.useValue();
  const sidebarCollapsed = !sidebarVisible;
  const [activePanelId, setActivePanelId] = useState<string | null>(null);

  // ── Project Mode state ──
  const [projects, setProjects] = useState<ProjectRecord[]>(() => loadProjects());
  const [openProjectIds, setOpenProjectIds] = useState<string[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [showProjectHome, setShowProjectHome] = useState(defaultProjectHome);
  const [projectSaveState, setProjectSaveState] = useState<ProjectSaveState>('idle');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isLoadingDocRef = useRef(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const projectDocCacheRef = useRef<Map<string, WorkspaceDocument>>(new Map());
  const prewarmedProjectIdsRef = useRef<Set<string>>(new Set());
  const lastPendingProjectNonceRef = useRef<number | null>(null);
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

  const plugins = useSyncExternalStore(
    (listener) => kernel.subscribe(listener),
    () => kernel.getPlugins(),
  );
  const uiSnapshot = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot(),
  );
  useSyncExternalStore(
    (listener) => kernel.workspace.subscribe(listener),
    () => kernel.workspace.getActiveId(),
  );
  const canvasState = useSyncExternalStore(
    (listener) => kernel.state.subscribeNonViewport(listener),
    () => kernel.state.getNonViewportState(),
  );
  const folderPlacement = useSyncExternalStore(
    kernel.folderPlacement.subscribe,
    kernel.folderPlacement.getPending,
    kernel.folderPlacement.getPending,
  );
  useEffect(() => {
    kernel.folderPlacement.cancel();
  }, [kernel, activeProjectId, showProjectHome]);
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

  const activeEngine = kernel.workspace.getActiveEngine();
  const activeView = uiSnapshot.activeCanvasView;
  const ActiveWorkspaceComponent =
    activeView?.component ?? activeEngine?.component ?? FallbackWorkspace;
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
    (rootPath: string | null): Promise<void> =>
      kernel.bridge
        .invoke(IPC_COMMANDS.THUMB_SET_PROJECT_ROOT, { rootPath })
        .then(() => undefined)
        .catch(() => undefined),
    [kernel],
  );

  // Keep backend mirrored thumbnail storage, idle full pre-warming, and live file
  // watching bound to the active project root.
  useEffect(() => {
    if (!activeProject || showProjectHome) {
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
  }, [activeProject, kernel, showProjectHome, syncThumbProjectRoot]);

  const openSequence = useRef(0);
  const liveEditor = useRef(activeProject?.id ?? null);
  useLayoutEffect(() => {
    liveEditor.current = activeProject?.id ?? null;
  }, [activeProject]);
  const editorEpoch = kernel.state.getDocumentEpoch();
  const browserReferenceTarget = useMemo<BrowserFolderReferenceTarget | null>(() => {
    const project = activeProject;
    if (
      !project ||
      !canvasState.rootPath ||
      normalizePathKey(project.rootPath) !== normalizePathKey(canvasState.rootPath)
    )
      return null;
    return {
      projectId: project.id,
      projectName: project.name,
      add: (path) => {
        const sequence = openSequence.current;
        return addBrowserFolderReference(
          kernel,
          project,
          path,
          () =>
            liveEditor.current === project.id &&
            kernel.state.getDocumentEpoch() === editorEpoch &&
            !isLoadingDocRef.current &&
            openSequence.current === sequence,
        );
      },
    };
  }, [activeProject, canvasState.rootPath, editorEpoch, kernel]);
  useEffect(() => {
    if (!onFolderReferenceTarget) return;
    onFolderReferenceTarget(browserReferenceTarget);
    return () => onFolderReferenceTarget(null);
  }, [browserReferenceTarget, onFolderReferenceTarget]);
  const documentRevision = useRef(0);
  const failedWrites = useRef(new Set<string>());
  const versions = useRef(new Map<string, { v1: string | null; v2: string | null }>());
  const pendingWrites = useRef(new Map<string, Promise<void>>());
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
      const revision = documentRevision.current;
      const isCurrent = () =>
        normalizePathKey(kernel.state.getState().rootPath ?? '') ===
        normalizePathKey(project.rootPath);
      if (isCurrent()) setProjectSaveState('saving');

      const queue = pendingWrites.current;
      const write = (queue.get(project.id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          if (stamped.objectGraph) {
            const previous = stamped.objectGraph;
            stamped.objectGraph = await checkFileIdentity(kernel, previous);
            kernel.state.refreshObjectGraph(previous, stamped.objectGraph);
          }
          const expected = versions.current.get(project.id);
          if (!expected || (stamped.version === 1 && expected.v2 !== null))
            throw new Error('WORKSPACE_CONFLICT');
          const previous = stamped.version === 2 ? expected.v2 : expected.v1;
          if (previous && Date.parse(previous) >= Date.parse(stamped.savedAt)) {
            stamped.savedAt = new Date(Date.parse(previous) + 1).toISOString();
          }
          if (stamped.version === 2 && expected.v1 !== null) stamped.baseSavedAt = expected.v1;
          if (kernel.bridge.isTauri()) {
            await kernel.bridge.invoke(IPC_COMMANDS.HOST_SAVE_WORKSPACE, {
              expected,
              path: project.workspaceFilePath + (stamped.version === 2 ? '.v2' : ''),
              document: stamped,
            });
          }
          const cache = () => {
            if (
              !kernel.bridge.isTauri() &&
              ((loadWebProjectDoc(project.id)?.savedAt ?? null) !== expected.v1 ||
                (loadWebProjectDoc(project.id + ':v2')?.savedAt ?? null) !== expected.v2)
            )
              throw new Error('WORKSPACE_CONFLICT');
            saveWebProjectDoc(
              project.id + (stamped.version === 2 ? ':v2' : ''),
              stamped,
              !kernel.bridge.isTauri(),
            );
          };
          if (!kernel.bridge.isTauri() && globalThis.navigator?.locks) {
            await navigator.locks.request('filelane-workspace-' + project.id, cache);
          } else cache();
          versions.current.set(project.id, {
            ...expected,
            [stamped.version === 2 ? 'v2' : 'v1']: stamped.savedAt,
          });
        });
      queue.set(project.id, write);
      try {
        await write;
        if (queue.get(project.id) !== write) return;
        failedWrites.current.delete(project.id);
        if (isCurrent() && revision === documentRevision.current) setProjectSaveState('saved');
        if (!silent) {
          kernel.ui.pushToast(`已保存项目「${project.name}」`, 'success', 1600);
        }
      } catch (err) {
        if (queue.get(project.id) !== write) return;
        failedWrites.current.add(project.id);
        if (isCurrent()) setProjectSaveState('dirty');
        kernel.ui.pushToast(
          String(err).includes('WORKSPACE_CONFLICT')
            ? '工作区已有其他修改，已停止覆盖。请保留当前窗口并备份两个版本。'
            : `保存项目失败：${String(err)}`,
          'error',
        );
        return false;
      } finally {
        if (queue.get(project.id) === write) queue.delete(project.id);
      }
    },
    [kernel],
  );

  // Debounced auto-save whenever a project is active and canvas state mutates.
  useEffect(() => {
    if (!activeProject || showProjectHome) {
      return;
    }
    const stopWatching = kernel.ctx.on('fs:items-changed', ({ rootPath, changes }) => {
      const graph = kernel.state.getState().objectGraph;
      if (!graph || normalizePathKey(rootPath) !== normalizePathKey(activeProject.rootPath)) return;
      const touched = new Set(changes.map((change) => normalizePathKey(change.path)));
      if (!Object.values(graph.paths).some((path) => touched.has(normalizePathKey(path)))) return;
      void checkFileIdentity(kernel, graph)
        .then((next) => kernel.state.refreshObjectGraph(graph, next))
        .catch(() => kernel.ui.pushToast('暂时无法核对磁盘文件身份', 'warning'));
    });
    let dragging = false;
    let pending = false;
    const scheduleSave = () => {
      if (autoSaveTimerRef.current !== null) clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
      if (dragging || !pending) return;
      autoSaveTimerRef.current = setTimeout(() => {
        autoSaveTimerRef.current = null;
        pending = false;
        void persistProjectDoc(activeProject, undefined, true);
      }, 1200);
    };
    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      scheduleSave();
    };
    const offDrag = kernel.ctx.on('canvas:drag-positions', ({ positions }) => {
      if (!positions.length) finishDrag();
      else if (!dragging) {
        dragging = true;
        scheduleSave();
      }
    });
    window.addEventListener('pointerup', finishDrag, true);
    window.addEventListener('pointercancel', finishDrag, true);
    window.addEventListener('blur', finishDrag);
    const unsubscribe = kernel.state.subscribeNonViewport((next, prev) => {
      if (
        isLoadingDocRef.current ||
        (next.items === prev.items &&
          next.relations === prev.relations &&
          next.objectGraph === prev.objectGraph &&
          next.intelligence === prev.intelligence &&
          next.extensions === prev.extensions)
      )
        return;
      documentRevision.current++;
      setProjectSaveState('dirty');
      pending = true;
      scheduleSave();
    });
    const unsubscribeViewport = kernel.state.subscribeViewport(() => {
      if (
        isLoadingDocRef.current ||
        !kernel.state.getState().extensions?.['feature-folder-workbench']
      )
        return;
      documentRevision.current++;
      setProjectSaveState('dirty');
      pending = true;
      scheduleSave();
    });
    return () => {
      unsubscribeViewport();
      offDrag();
      window.removeEventListener('pointerup', finishDrag, true);
      window.removeEventListener('pointercancel', finishDrag, true);
      window.removeEventListener('blur', finishDrag);
      stopWatching();
      unsubscribe();
      if (autoSaveTimerRef.current !== null) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [activeProject, kernel, persistProjectDoc, showProjectHome]);

  const flushProject = useCallback(
    async (project: ProjectRecord, sequence: number) => {
      // A write can overlap another edit or a second navigation request.
      while (sequence === openSequence.current) {
        const revision = documentRevision.current;
        const saved = await persistProjectDoc(project, kernel.state.toWorkspaceDocument(), true);
        if (saved === false) return false;
        if (revision === documentRevision.current && !pendingWrites.current.has(project.id)) {
          return sequence === openSequence.current && !failedWrites.current.has(project.id);
        }
      }
      return false;
    },
    [kernel, persistProjectDoc],
  );

  const openProjectRecord = useCallback(
    async (project: ProjectRecord, fallbackInitialDoc?: WorkspaceDocument) => {
      const sequence = ++openSequence.current;
      if (activeProject?.id === project.id && !showProjectHome) return true;

      const pending = pendingWrites.current.get(project.id);
      if (pending) await pending.catch(() => undefined);
      if (sequence !== openSequence.current) return;
      let loadedDoc: WorkspaceDocument | null = failedWrites.current.has(project.id)
        ? (projectDocCacheRef.current.get(project.id) ?? null)
        : null;
      if (!loadedDoc) {
        try {
          const desktop = kernel.bridge.isTauri();
          const read = async (upgrade: boolean): Promise<WorkspaceDocument | null> => {
            if (!desktop) return loadWebProjectDoc(project.id + (upgrade ? ':v2' : ''));
            try {
              return await kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_WORKSPACE, {
                path: project.workspaceFilePath + (upgrade ? '.v2' : ''),
              });
            } catch (error) {
              if (String(error).includes('WORKSPACE_NOT_FOUND')) return null;
              throw error;
            }
          };
          const [base, copy] = await Promise.all([read(false), read(true)]);
          if (sequence !== openSequence.current) return;
          if (
            (base && (base.version !== 1 || !canOpenWorkspace(base))) ||
            (copy && (copy.version !== 2 || !canOpenWorkspace(copy)))
          ) {
            throw new Error('工作区格式无效或版本不兼容');
          }
          if (copy?.baseSavedAt && copy.baseSavedAt !== base?.savedAt) {
            throw new Error('旧版文件已变更，请分别备份并核对两个版本');
          }
          versions.current.set(project.id, {
            v1: base?.savedAt ?? null,
            v2: copy?.savedAt ?? null,
          });
          loadedDoc = copy ?? base;
          if (desktop && !loadedDoc) {
            loadedDoc = loadWebProjectDoc(project.id + ':v2') ?? loadWebProjectDoc(project.id);
          }
        } catch (error) {
          kernel.ui.pushToast('无法读取工作区，已阻止覆盖：' + String(error), 'error');
          return;
        }
      }
      if (loadedDoc && !canOpenWorkspace(loadedDoc)) {
        kernel.ui.pushToast('不支持此工作区版本，已阻止覆盖', 'error');
        return;
      }
      if (!loadedDoc) {
        loadedDoc =
          fallbackInitialDoc ??
          createProjectRootDocument(project, kernel.state.getState().viewport);
        if ((await persistProjectDoc(project, loadedDoc, true)) === false) return;
      }

      if (sequence !== openSequence.current) return;
      if (loadedDoc.objectGraph) {
        try {
          loadedDoc = {
            ...loadedDoc,
            objectGraph: await checkFileIdentity(kernel, loadedDoc.objectGraph),
          };
        } catch {
          kernel.ui.pushToast('无法核对文件身份，已停止打开项目', 'error');
          return;
        }
        if (sequence !== openSequence.current) return;
      }
      if (activeProject && !showProjectHome && !(await flushProject(activeProject, sequence)))
        return;
      if (sequence !== openSequence.current) return;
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
      setOpenProjectIds((prev) =>
        prev.includes(updatedProject.id) ? prev : [...prev, updatedProject.id],
      );
      setActiveProjectId(updatedProject.id);
      setShowProjectHome(false);
      setLeftTreeTab('canvas');
      documentRevision.current++;
      setProjectSaveState(failedWrites.current.has(project.id) ? 'dirty' : 'saved');
      loadDocumentSilently(loadedDoc);
      await syncThumbProjectRoot(updatedProject.rootPath);
      if (sequence !== openSequence.current) return;
      if (!loadedDoc.extensions?.['feature-folder-workbench'])
        window.setTimeout(() => {
          if (sequence === openSequence.current)
            kernel.ctx.emit('intent:fit-view', { padding: 0.22 });
        }, 60);
      return true;
    },
    [
      activeProject,
      kernel,
      loadDocumentSilently,
      persistProjectDoc,
      showProjectHome,
      syncThumbProjectRoot,
      flushProject,
    ],
  );

  const handleCloseProjectTab = useCallback(
    async (projectId: string) => {
      if (activeProject?.id === projectId) {
        const fallbackId = openProjectIds.filter((id) => id !== projectId).at(-1);
        const fallback = projects.find((p) => p.id === fallbackId);
        if (fallback) {
          if (!(await openProjectRecord(fallback))) return;
        } else {
          if (!(await flushProject(activeProject, ++openSequence.current))) return;
          setActiveProjectId(null);
          setShowProjectHome(true);
        }
      }
      setOpenProjectIds((prev) => prev.filter((id) => id !== projectId));
    },
    [activeProject, openProjectIds, projects, openProjectRecord, flushProject],
  );

  const handleGoProjectHome = useCallback(async () => {
    const sequence = ++openSequence.current;
    if (activeProject && !(await flushProject(activeProject, sequence))) return;
    setShowProjectHome(true);
    setLeftTreeTab('canvas');
  }, [activeProject, flushProject]);

  const handlePromoteToProject = useCallback(
    (folderPath: string, name?: string) => {
      const targetKey = normalizePathKey(folderPath);
      const existing = projects.find((p) => normalizePathKey(p.rootPath) === targetKey);
      const project =
        existing ?? makeProjectRecord(folderPath, name || getPathBaseName(folderPath));
      const initialDoc = createProjectRootDocument(project, kernel.state.getState().viewport);
      void openProjectRecord(project, initialDoc).then((opened) => {
        if (!opened) return;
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

  // Open/promote a folder requested externally (e.g., from BrowserWorkspace).
  useEffect(() => {
    if (!pendingProjectPath || !pendingProjectPath.path) {
      return;
    }
    if (lastPendingProjectNonceRef.current === pendingProjectPath.nonce) {
      return;
    }
    lastPendingProjectNonceRef.current = pendingProjectPath.nonce;
    handlePromoteToProject(pendingProjectPath.path);
  }, [pendingProjectPath, handlePromoteToProject]);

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

  const handleLocateFolder = useCallback(
    (folderId: string) => {
      kernel.folderPlacement.cancel();
      kernel.state.setSelection([folderId], false);
      kernel.ctx.emit('intent:fit-view', { padding: 0.28, nodeIds: [folderId] });
    },
    [kernel],
  );
  const handlePlaceFolder = useCallback(
    (target: FolderPlacementTarget) => {
      kernel.folderPlacement.arm(target);
    },
    [kernel],
  );
  const handleCancelFolderPlacement = useCallback(() => {
    kernel.folderPlacement.cancel();
  }, [kernel]);

  const handleExpandSubFolder = useCallback(
    (parentFolderId: string, subFolder: CanvasItem, path?: CanvasItem[]) => {
      const parent = kernel.state.getState().items.get(parentFolderId);
      const canvasPath = path ?? (parent ? [parent, subFolder] : undefined);
      kernel.ctx.emit('intent:open-subfolder', {
        parentFolderId,
        subFolder,
        ...(canvasPath ? { path: canvasPath } : {}),
      });
    },
    [kernel],
  );

  const handleCollapseSubFolder = useCallback(
    (subFolderId: string) => {
      kernel.ctx.emit('intent:collapse-subfolder', { subFolderId });
    },
    [kernel],
  );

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
      if (canOpenWorkspace(doc)) {
        if (
          activeProject &&
          (normalizePathKey(doc.rootPath ?? '') !== normalizePathKey(activeProject.rootPath) ||
            (kernel.state.toWorkspaceDocument().version === 2 && doc.version === 1))
        ) {
          kernel.ui.pushToast(
            '请先退出当前项目，再打开其他项目或旧版工作区，以免覆盖当前文件。',
            'warning',
          );
          return;
        }
        if (doc.objectGraph) doc.objectGraph = await checkFileIdentity(kernel, doc.objectGraph);
        kernel.state.loadWorkspaceDocument(doc);
        kernel.ui.pushToast(`已打开工作区：${doc.name || file.name}`, 'success');
      } else {
        kernel.ui.pushToast('工作区数据或版本无效', 'error');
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

  const projectDocumentBar = (
    <div className="fl-project-document-bar" data-testid="project-document-bar">
      <div className="fl-workspace-tabs" role="tablist" aria-label="工作区标签栏">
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
          <FolderKanbanIcon size={15} />
          项目主页
        </button>
        {openProjects.map((proj) => {
          const isSelected = !showProjectHome && proj.id === activeProjectId;
          return (
            <div
              key={proj.id}
              className={
                isSelected ? 'fl-ws-tab-group is-active' : 'fl-ws-tab-group'
              }
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  handleCloseProjectTab(proj.id);
                }
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={
                  isSelected ? 'fl-ws-tab fl-ws-tab-proj is-active' : 'fl-ws-tab fl-ws-tab-proj'
                }
                onClick={() => {
                  if (proj.id !== activeProjectId || showProjectHome) {
                    void openProjectRecord(proj);
                  }
                }}
              >
                <FolderKanbanIcon size={14} />
                <span className="truncate" style={{ maxWidth: 150 }}>
                  {proj.name}
                </span>
              </button>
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
                <XIcon size={13} />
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
          <PlusIcon size={16} />
        </button>
      </div>
      {!showProjectHome && activeProject ? (
        <BrowseAddressBar
          compact
          activeProject={activeProject}
          projectSaveState={projectSaveState}
          onOpenProjectManager={() => setProjectManagerOpen(true)}
          onSaveProject={() => {
            void persistProjectDoc(activeProject);
          }}
          onBrowseProjectRoot={() => {
            onOpenBrowsePath?.(activeProject.rootPath);
          }}
        />
      ) : !showProjectHome && (breadcrumbLabel || !activeProject) ? (
        <div className="fl-breadcrumb" title={breadcrumbLabel ?? canvasState.workspaceName}>
          <span className="truncate">{breadcrumbLabel || canvasState.workspaceName || 'FileLane'}</span>
        </div>
      ) : null}
    </div>
  );

  const shell = (
    <div
      className="fl-shell"
      style={library ? { display: 'none' } : undefined}
      data-testid="app-shell"
    >
      <ProjectCanvasCommandMount.Provider value={setCanvasCommandTarget}>
      <WorkspaceFrame
        layout="canvas"
        toolbar={
          <>
            <div className="fl-topbar-group">
              <RailToggle
                className="fl-btn"
                side="left"
                label="目录树"
                open={leftTreeOpen}
                onToggle={() => setLeftTreeOpen((prev) => !prev)}
              />
              <button
                type="button"
                className="fl-btn"
                onClick={() => setProjectManagerOpen(true)}
                title="打开项目管理"
              >
                <FolderKanbanIcon size={14} />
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
              <CommandMenu label="文件" icon={<FileIcon size={14} />}>
                <button
                  type="button"
                  className="fl-btn"
                  onClick={handleOpenClick}
                  title="打开工作区文件 (.filelane.json)"
                >
                  <FolderOpenIcon size={14} />
                  打开
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  onClick={handleSaveClick}
                  title="保存工作区为 JSON"
                >
                  <SaveIcon size={14} />
                  保存
                </button>
              </CommandMenu>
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
              </button>
              <span className="fl-divider" />
              <CommandMenu label="新建" icon={<PlusIcon size={14} />}>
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
              </CommandMenu>
              {uiSnapshot.canvasViews.length > 0 && (
                <label className="fl-shell-icon-select"><LayoutGridIcon size={14} />
                <select
                  className="fl-select"
                  aria-label="画布视图"
                  value={activeView?.id ?? ''}
                  onChange={(event) => kernel.ui.selectCanvasView(event.target.value)}
                >
                  <option value="">默认视图</option>
                  {uiSnapshot.canvasViews.map((view) => (
                    <option key={view.id} value={view.id}>
                      {view.label}
                    </option>
                  ))}
                </select></label>
              )}
              {uiSnapshot.toolbarActions.length > 0 && (
                <>
                  <span className="fl-divider" />
                  <div className="fl-toolbar-slot">
                    <ProjectToolbarActions actions={uiSnapshot.toolbarActions} />
                  </div>
                </>
              )}
            </div>
          </>
        }
        toolbarEnd={
          uiSnapshot.sidebarPanels.length > 0 ? (
            <RailToggle
              className="fl-btn"
              side="right"
              label="侧边栏"
              open={!sidebarCollapsed}
              onToggle={() => setSidebarVisible((prev) => !prev)}
            />
          ) : null
        }
        left={
          leftTreeOpen && {
            label: '调整目录树宽度',
            content: (
              <div className="fl-left-rail">
                <FolderTreeSidebar
                  bridge={kernel.bridge}
                  items={canvasState.items}
                  relations={canvasState.relations}
                  selection={canvasState.selection}
                  activeTab={leftTreeTab}
                  onTabChange={setLeftTreeTab}
                  extraTabs={uiSnapshot.leftTreeTabs}
                  pluginCtx={kernel.ctx}
                  placementKey={folderPlacement?.key ?? null}
                  placementTitle={folderPlacement?.title ?? null}
                  onPlaceFolder={handlePlaceFolder}
                  onCancelFolderPlacement={handleCancelFolderPlacement}
                  onLocateFolder={handleLocateFolder}
                  onExpandSubFolder={handleExpandSubFolder}
                  onCollapseSubFolder={handleCollapseSubFolder}
                />
                <WorkspaceOutlet region="left" />
                <TaskPanel tasks={kernel.tasks} resizable initiallyCollapsed getSelectedItems={() =>
                  canvasFileSelection([...canvasState.selection].map(id => canvasState.items.get(id)))} />
              </div>
            ),
          }
        }
        center={
          <>
            <div className="fl-workspace-host" style={{ display: 'flex', flexDirection: 'column' }}>
              {projectDocumentBar}
              <div style={{ position: 'relative', flex: '1 1 0', minHeight: 0, width: '100%' }}>
                {showProjectHome ? (
                  <ProjectHomeView
                    projects={projects}
                    openProjectIds={openProjectIdSet}
                    onOpenProject={(projectId) => {
                      const target = projects.find((p) => p.id === projectId);
                      if (target) {
                        void openProjectRecord(target);
                      }
                    }}
                    onCreateFromPicker={() => {
                      void handleCreateProjectFromPicker();
                    }}
                    onRenameProject={handleRenameProject}
                    onTogglePinProject={handleTogglePinProject}
                    onRemoveProject={handleRemoveProject}
                  />
                ) : (
                  <FocusedFolderBrowserProvider
                    kernel={kernel}
                    folderReferenceTarget={browserReferenceTarget}
                    onOpenBrowsePath={onOpenBrowsePath}
                  >
                    <div className="fl-workspace-canvas-wrap">
                      <ProjectCanvasCommandTarget.Provider value={canvasCommandTarget}>
                        <ActiveWorkspaceComponent
                          key={activeProject?.id ?? 'draft'}
                          ctx={kernel.ctx}
                        />
                      </ProjectCanvasCommandTarget.Provider>
                    </div>
                    {uiSnapshot.canvasOverlays.length > 0 && (
                      <div className="fl-overlays-layer">
                        {uiSnapshot.canvasOverlays
                          .filter((overlay) => overlay.space !== 'world')
                          .map((overlay) => {
                            const Overlay = overlay.component;
                            return <Overlay key={overlay.id} ctx={kernel.ctx} />;
                          })}
                      </div>
                    )}
                  </FocusedFolderBrowserProvider>
                )}
              </div>
            </div>
          </>
        }
        right={
          uiSnapshot.sidebarPanels.length > 0 &&
          !sidebarCollapsed &&
          !!activeSidebarPanel && {
            label: '调整侧边栏宽度',
            content: (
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
                        className={
                          active ? 'fl-sidebar-tab fl-sidebar-tab--active' : 'fl-sidebar-tab'
                        }
                        onClick={() => setActivePanelId(panel.id)}
                      >
                        {panel.icon && <panel.icon size={14} />}{panel.title}
                      </button>
                    );
                  })}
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
                <WorkspaceOutlet region="right" />
              </aside>
            ),
          }
        }
        status={
          <>
            <div className="fl-status-group">
              {devMetrics && <span className="fl-status-pill">{activeEngine?.label ?? '备用列表'}</span>}
              <span>
                画布项 {canvasState.items.size} · 已索引 {canvasState.indexedTotalCount}
              </span>
              {canvasState.isScanning && <span>正在扫描…</span>}
            </div>
            <div className="fl-status-group">
              <StatusBarViewport kernel={kernel} />

              {devMetrics && (
                <span>
                  插件：{activePluginCount}/{plugins.length}
                </span>
              )}
              {!uiSnapshot.titleActions.some((action) => action.id === 'settings') && (
                <button type="button" className="fl-btn" onClick={() => setPluginsOpen(true)}>
                  <PuzzleIcon size={14} />
                  插件 ({activePluginCount})
                </button>
              )}
            </div>
          </>
        }
        dialogs={
          <>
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
              onRenameProject={handleRenameProject}
              onTogglePinProject={handleTogglePinProject}
              onRemoveProject={handleRemoveProject}
            />

            <ContextMenu
              kernel={kernel}
              onOpenBrowsePath={onOpenBrowsePath}
              onPromoteToProject={handlePromoteToProject}
            />
            {!embedded && <GlobalLayers kernel={kernel} />}
          </>
        }
      />
      </ProjectCanvasCommandMount.Provider>
    </div>
  );

  return (
    <>
      {onLibrary && !hideTitleBar && (
        <TitleBar
          kernel={kernel}
          active={library ? '项目库' : '项目'}
          onChange={(name) => {
            onLibrary(name === '项目库');
            if (name === '浏览') onOpenBrowsePath?.(activeProject?.rootPath ?? undefined);
          }}
        />
      )}
      {shell}
    </>
  );
}
