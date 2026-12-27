import {
  createNavigationHistory,
  defaultNormalizePath,
  getCurrentHistoryPath,
  getPathLeaf,
  navigateHistoryBack,
  navigateHistoryForward,
  navigateHistoryToIndex,
  pushNavigationHistory,
} from '../../file-browser';
import type {
  BrowserPaneState,
  BrowserTabState,
  BrowserWorkspaceState,
  PaneId,
} from '../types';

export const BROWSER_WORKSPACE_STORAGE_KEY = 'filelane:browser-workspace:v1';
const MAX_RECENTS = 12;

let tabSeq = 1;
function makeTabId(): string {
  tabSeq += 1;
  return `btab-${Date.now()}-${tabSeq}`;
}

export function createDefaultTab(path = ''): BrowserTabState {
  return {
    id: makeTabId(),
    path,
    history: createNavigationHistory(path),
    viewMode: 'details',
    sortBy: 'name',
    sortDir: 'asc',
    groupBy: 'none',
    zoom: 140,
    query: '',
  };
}

export function createInitialWorkspaceState(initialPath = ''): BrowserWorkspaceState {
  const leftTab = createDefaultTab(initialPath);
  const rightTab = createDefaultTab(initialPath);
  return {
    layoutMode: 'dual',
    splitRatio: 0.5,
    activePane: 'left',
    panes: {
      left: { tabs: [leftTab], activeTabId: leftTab.id },
      right: { tabs: [rightTab], activeTabId: rightTab.id },
    },
    favorites: [],
    recents: initialPath ? [initialPath] : [],
    showHidden: false,
    sidebarOpen: true,
    previewOpen: true,
  };
}

export function loadBrowserWorkspaceState(): BrowserWorkspaceState {
  if (typeof localStorage === 'undefined') {
    return createInitialWorkspaceState();
  }
  try {
    const raw = localStorage.getItem(BROWSER_WORKSPACE_STORAGE_KEY);
    if (!raw) {
      return createInitialWorkspaceState();
    }
    const parsed = JSON.parse(raw) as Partial<BrowserWorkspaceState>;
    const fallback = createInitialWorkspaceState();
    const hydratePane = (pane: BrowserPaneState | undefined, defaultPane: BrowserPaneState): BrowserPaneState => {
      if (!pane || !Array.isArray(pane.tabs) || pane.tabs.length === 0) {
        return defaultPane;
      }
      const tabs = pane.tabs.map((t) => ({
        ...createDefaultTab(typeof t.path === 'string' ? t.path : ''),
        ...t,
        history:
          t.history && Array.isArray(t.history.entries)
            ? t.history
            : createNavigationHistory(typeof t.path === 'string' ? t.path : ''),
      }));
      const activeTabId = tabs.some((t) => t.id === pane.activeTabId)
        ? pane.activeTabId
        : tabs[0]!.id;
      return { tabs, activeTabId };
    };
    return {
      layoutMode:
        parsed.layoutMode === 'single' || parsed.layoutMode === 'dual' || parsed.layoutMode === 'columns'
          ? parsed.layoutMode
          : fallback.layoutMode,
      splitRatio:
        typeof parsed.splitRatio === 'number' && parsed.splitRatio >= 0.2 && parsed.splitRatio <= 0.8
          ? parsed.splitRatio
          : 0.5,
      activePane: parsed.activePane === 'right' ? 'right' : 'left',
      panes: {
        left: hydratePane(parsed.panes?.left, fallback.panes.left),
        right: hydratePane(parsed.panes?.right, fallback.panes.right),
      },
      favorites: Array.isArray(parsed.favorites)
        ? parsed.favorites.filter((f) => f && typeof f.path === 'string' && typeof f.label === 'string')
        : [],
      recents: Array.isArray(parsed.recents)
        ? parsed.recents.filter((p) => typeof p === 'string').slice(0, MAX_RECENTS)
        : [],
      showHidden: Boolean(parsed.showHidden),
      sidebarOpen: parsed.sidebarOpen !== false,
      previewOpen: parsed.previewOpen !== false,
    };
  } catch {
    return createInitialWorkspaceState();
  }
}

export function saveBrowserWorkspaceState(state: BrowserWorkspaceState): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(BROWSER_WORKSPACE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted web contexts
  }
}

export function getActiveTab(pane: BrowserPaneState): BrowserTabState {
  return pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0]!;
}

export function recordRecentPath(recents: readonly string[], path: string): string[] {
  const trimmed = path.trim();
  if (!trimmed) {
    return [...recents];
  }
  const key = defaultNormalizePath(trimmed);
  const filtered = recents.filter((p) => defaultNormalizePath(p) !== key);
  return [trimmed, ...filtered].slice(0, MAX_RECENTS);
}

export function toggleFavorite(
  favorites: readonly { path: string; label: string }[],
  path: string,
): { path: string; label: string }[] {
  const trimmed = path.trim();
  if (!trimmed) {
    return [...favorites];
  }
  const key = defaultNormalizePath(trimmed);
  if (favorites.some((f) => defaultNormalizePath(f.path) === key)) {
    return favorites.filter((f) => defaultNormalizePath(f.path) !== key);
  }
  return [...favorites, { path: trimmed, label: getPathLeaf(trimmed) }];
}

export function updatePane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  updater: (pane: BrowserPaneState) => BrowserPaneState,
): BrowserWorkspaceState {
  return {
    ...state,
    panes: {
      ...state.panes,
      [paneId]: updater(state.panes[paneId]),
    },
  };
}

export function updateActiveTab(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  updater: (tab: BrowserTabState) => BrowserTabState,
): BrowserWorkspaceState {
  return updatePane(state, paneId, (pane) => ({
    ...pane,
    tabs: pane.tabs.map((tab) => (tab.id === pane.activeTabId ? updater(tab) : tab)),
  }));
}

export function navigatePaneTab(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  path: string,
): BrowserWorkspaceState {
  const trimmed = path.trim();
  if (!trimmed) {
    return state;
  }
  const next = updateActiveTab(state, paneId, (tab) => {
    const history = pushNavigationHistory(tab.history, trimmed);
    return {
      ...tab,
      path: trimmed,
      history,
      query: '',
    };
  });
  return {
    ...next,
    recents: recordRecentPath(next.recents, trimmed),
  };
}

export function goBackPaneTab(
  state: BrowserWorkspaceState,
  paneId: PaneId,
): BrowserWorkspaceState {
  return updateActiveTab(state, paneId, (tab) => {
    const history = navigateHistoryBack(tab.history);
    return {
      ...tab,
      path: getCurrentHistoryPath(history),
      history,
    };
  });
}

export function goForwardPaneTab(
  state: BrowserWorkspaceState,
  paneId: PaneId,
): BrowserWorkspaceState {
  return updateActiveTab(state, paneId, (tab) => {
    const history = navigateHistoryForward(tab.history);
    return {
      ...tab,
      path: getCurrentHistoryPath(history),
      history,
    };
  });
}

export function goHistoryIndexPaneTab(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  index: number,
): BrowserWorkspaceState {
  return updateActiveTab(state, paneId, (tab) => {
    const history = navigateHistoryToIndex(tab.history, index);
    return {
      ...tab,
      path: getCurrentHistoryPath(history),
      history,
    };
  });
}

export function addTabToPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  path?: string,
): BrowserWorkspaceState {
  const targetPath = path ?? getActiveTab(state.panes[paneId]).path;
  const tab = createDefaultTab(targetPath);
  return updatePane(state, paneId, (pane) => ({
    tabs: [...pane.tabs, tab],
    activeTabId: tab.id,
  }));
}

export function closeTabInPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  tabId: string,
): BrowserWorkspaceState {
  return updatePane(state, paneId, (pane) => {
    if (pane.tabs.length <= 1) {
      return pane;
    }
    const idx = pane.tabs.findIndex((t) => t.id === tabId);
    const tabs = pane.tabs.filter((t) => t.id !== tabId);
    if (pane.activeTabId !== tabId) {
      return { ...pane, tabs };
    }
    const nextIdx = Math.min(idx, tabs.length - 1);
    return { tabs, activeTabId: tabs[nextIdx]!.id };
  });
}

export function switchTabInPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  tabId: string,
): BrowserWorkspaceState {
  return updatePane(state, paneId, (pane) => ({
    ...pane,
    activeTabId: pane.tabs.some((t) => t.id === tabId) ? tabId : pane.activeTabId,
  }));
}

export function swapPanes(state: BrowserWorkspaceState): BrowserWorkspaceState {
  return {
    ...state,
    activePane: state.activePane === 'left' ? 'right' : 'left',
    panes: {
      left: state.panes.right,
      right: state.panes.left,
    },
  };
}

export function syncOppositePane(state: BrowserWorkspaceState): BrowserWorkspaceState {
  const srcPaneId: PaneId = state.activePane;
  const dstPaneId: PaneId = srcPaneId === 'left' ? 'right' : 'left';
  const srcPath = getActiveTab(state.panes[srcPaneId]).path;
  if (!srcPath) {
    return state;
  }
  return navigatePaneTab(state, dstPaneId, srcPath);
}
