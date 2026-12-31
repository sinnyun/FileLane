import { defaultView, defaultSort, defaultDirection, defaultGroup, defaultZoom, restoreTabs } from './tabSettings';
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
import { sidebarSections } from '../types';
import type {
  BrowserPaneState,
  BrowserTabState,
  BrowserWorkspaceState,
  FavoriteFolder,
  FavoriteGroup,
  PaneId,
} from '../types';

export const BROWSER_WORKSPACE_STORAGE_KEY = 'filelane:browser-workspace:v1';
const MAX_RECENTS = 12;

let tabSeq = 1;
function makeTabId(): string {
  tabSeq += 1;
  return `btab-${Date.now()}-${tabSeq}`;
}

let favGroupSeq = 1;
function makeFavoriteGroupId(): string {
  favGroupSeq += 1;
  return `fgrp-${Date.now()}-${favGroupSeq}`;
}

export function createDefaultTab(path = ''): BrowserTabState {
  return {
    id: makeTabId(),
    path,
    history: createNavigationHistory(path),
    viewMode: defaultView.value,
    sortBy: defaultSort.value,
    sortDir: defaultDirection.value,
    groupBy: defaultGroup.value,
    zoom: defaultZoom.value,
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
    favoriteGroups: [],
    recents: initialPath ? [initialPath] : [],
    showHidden: false,
    sidebarOpen: true,
    collapsedSections: [],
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
      if (!restoreTabs.value || !pane || !Array.isArray(pane.tabs) || pane.tabs.length === 0) {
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
    const seenGroupIds = new Set<string>();
    const favoriteGroups: FavoriteGroup[] = Array.isArray(parsed.favoriteGroups)
      ? parsed.favoriteGroups
          .filter(
            (g): g is FavoriteGroup =>
              Boolean(g) &&
              typeof g.id === 'string' &&
              g.id.trim().length > 0 &&
              typeof g.name === 'string' &&
              g.name.trim().length > 0,
          )
          .filter((g) => {
            if (seenGroupIds.has(g.id)) return false;
            seenGroupIds.add(g.id);
            return true;
          })
          .map((g) => ({
            id: g.id,
            name: g.name.trim(),
            collapsed: Boolean(g.collapsed),
          }))
      : [];
    const favorites: FavoriteFolder[] = Array.isArray(parsed.favorites)
      ? parsed.favorites
          .filter(
            (f): f is FavoriteFolder =>
              Boolean(f) && typeof f.path === 'string' && typeof f.label === 'string',
          )
          .map((f) => ({
            path: f.path,
            label: f.label,
            groupId:
              typeof f.groupId === 'string' && seenGroupIds.has(f.groupId) ? f.groupId : null,
          }))
      : [];
    return {
      layoutMode:
        parsed.layoutMode === 'single' || parsed.layoutMode === 'dual' || parsed.layoutMode === 'columns'
          ? parsed.layoutMode
          : fallback.layoutMode,
      splitRatio:
        typeof parsed.splitRatio === 'number' && parsed.splitRatio >= 0.2 && parsed.splitRatio <= 0.8
          ? parsed.splitRatio
          : 0.5,
      activePane: parsed.layoutMode !== 'single' && parsed.activePane === 'right' ? 'right' : 'left',
      panes: {
        left: hydratePane(parsed.panes?.left, fallback.panes.left),
        right: hydratePane(parsed.panes?.right, fallback.panes.right),
      },
      favorites,
      favoriteGroups,
      recents: Array.isArray(parsed.recents)
        ? parsed.recents.filter((p) => typeof p === 'string').slice(0, MAX_RECENTS)
        : [],
      showHidden: Boolean(parsed.showHidden),
      sidebarOpen: parsed.sidebarOpen !== false,
      collapsedSections: sidebarSections.filter((id) =>
        Array.isArray(parsed.collapsedSections) && parsed.collapsedSections.includes(id),
      ),
      previewOpen: parsed.previewOpen !== false,
    };
  } catch {
    return createInitialWorkspaceState();
  }
}

const visibilityListeners = new Set<(showHidden: boolean) => void>();

export function subscribeBrowserVisibility(listener: (showHidden: boolean) => void) {
  visibilityListeners.add(listener);
  return () => { visibilityListeners.delete(listener); };
}

export function saveBrowserWorkspaceState(state: BrowserWorkspaceState): void {
  visibilityListeners.forEach(listener => listener(state.showHidden));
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
  favorites: readonly FavoriteFolder[],
  path: string,
  groupId: string | null = null,
): FavoriteFolder[] {
  const trimmed = path.trim();
  if (!trimmed) {
    return [...favorites];
  }
  const key = defaultNormalizePath(trimmed);
  if (favorites.some((f) => defaultNormalizePath(f.path) === key)) {
    return favorites.filter((f) => defaultNormalizePath(f.path) !== key);
  }
  return [...favorites, { path: trimmed, label: getPathLeaf(trimmed), groupId }];
}

export function addFavorite(
  favorites: readonly FavoriteFolder[],
  path: string,
  label?: string,
  groupId: string | null = null,
): FavoriteFolder[] {
  const trimmed = path.trim();
  if (!trimmed) {
    return [...favorites];
  }
  const key = defaultNormalizePath(trimmed);
  if (favorites.some((f) => defaultNormalizePath(f.path) === key)) {
    return [...favorites];
  }
  const resolvedLabel = label?.trim() || getPathLeaf(trimmed);
  return [...favorites, { path: trimmed, label: resolvedLabel, groupId }];
}

export function renameFavorite(
  favorites: readonly FavoriteFolder[],
  path: string,
  label: string,
): FavoriteFolder[] {
  const trimmedLabel = label.trim();
  if (!trimmedLabel) {
    return [...favorites];
  }
  const key = defaultNormalizePath(path);
  return favorites.map((f) =>
    defaultNormalizePath(f.path) === key ? { ...f, label: trimmedLabel } : f,
  );
}

export function moveFavoriteToGroup(
  favorites: readonly FavoriteFolder[],
  path: string,
  groupId: string | null,
): FavoriteFolder[] {
  const key = defaultNormalizePath(path);
  const nextGroupId = groupId && groupId.trim().length > 0 ? groupId : null;
  let changed = false;
  const next = favorites.map((f) => {
    if (defaultNormalizePath(f.path) !== key) {
      return f;
    }
    const curGroupId = f.groupId ?? null;
    if (curGroupId === nextGroupId) {
      return f;
    }
    changed = true;
    return { ...f, groupId: nextGroupId };
  });
  return changed ? next : [...favorites];
}

export function moveFavorite(
  favorites: readonly FavoriteFolder[],
  path: string,
  direction: 'up' | 'down',
): FavoriteFolder[] {
  const key = defaultNormalizePath(path);
  const idx = favorites.findIndex((f) => defaultNormalizePath(f.path) === key);
  if (idx < 0) {
    return [...favorites];
  }
  const targetGroupId = favorites[idx]!.groupId ?? null;
  const step = direction === 'up' ? -1 : 1;
  let swapIdx = idx + step;
  while (swapIdx >= 0 && swapIdx < favorites.length) {
    if ((favorites[swapIdx]!.groupId ?? null) === targetGroupId) {
      const next = [...favorites];
      const temp = next[idx]!;
      next[idx] = next[swapIdx]!;
      next[swapIdx] = temp;
      return next;
    }
    swapIdx += step;
  }
  return [...favorites];
}

export function createFavoriteGroup(
  groups: readonly FavoriteGroup[],
  name: string,
): { groups: FavoriteGroup[]; created: FavoriteGroup | null } {
  const trimmed = name.trim();
  if (!trimmed) {
    return { groups: [...groups], created: null };
  }
  const created: FavoriteGroup = {
    id: makeFavoriteGroupId(),
    name: trimmed,
    collapsed: false,
  };
  return { groups: [...groups, created], created };
}

export function renameFavoriteGroup(
  groups: readonly FavoriteGroup[],
  groupId: string,
  name: string,
): FavoriteGroup[] {
  const trimmed = name.trim();
  if (!trimmed) {
    return [...groups];
  }
  return groups.map((g) => (g.id === groupId ? { ...g, name: trimmed } : g));
}

export function deleteFavoriteGroup(
  groups: readonly FavoriteGroup[],
  favorites: readonly FavoriteFolder[],
  groupId: string,
): { groups: FavoriteGroup[]; favorites: FavoriteFolder[] } {
  return {
    groups: groups.filter((g) => g.id !== groupId),
    favorites: favorites.map((f) => ((f.groupId ?? null) === groupId ? { ...f, groupId: null } : f)),
  };
}

export function toggleFavoriteGroupCollapsed(
  groups: readonly FavoriteGroup[],
  groupId: string,
): FavoriteGroup[] {
  return groups.map((g) => (g.id === groupId ? { ...g, collapsed: !g.collapsed } : g));
}

export function moveFavoriteGroup(
  groups: readonly FavoriteGroup[],
  groupId: string,
  direction: 'up' | 'down',
): FavoriteGroup[] {
  const idx = groups.findIndex((g) => g.id === groupId);
  if (idx < 0) {
    return [...groups];
  }
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= groups.length) {
    return [...groups];
  }
  const next = [...groups];
  const temp = next[idx]!;
  next[idx] = next[swapIdx]!;
  next[swapIdx] = temp;
  return next;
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

export function duplicateTabInPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  tabId: string,
): BrowserWorkspaceState {
  return updatePane(state, paneId, (pane) => {
    const src = pane.tabs.find((t) => t.id === tabId);
    if (!src) return pane;
    const copy = createDefaultTab(src.path);
    const idx = pane.tabs.indexOf(src);
    const tabs = [...pane.tabs];
    tabs.splice(idx + 1, 0, { ...copy, viewMode: src.viewMode, sortBy: src.sortBy, sortDir: src.sortDir, groupBy: src.groupBy, zoom: src.zoom });
    return { tabs, activeTabId: copy.id };
  });
}

export function closeOtherTabsInPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  tabId: string,
): BrowserWorkspaceState {
  return updatePane(state, paneId, (pane) => {
    const keep = pane.tabs.find((t) => t.id === tabId);
    if (!keep || pane.tabs.length <= 1) return pane;
    return { tabs: [keep], activeTabId: keep.id };
  });
}

export function closeTabsToRightInPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  tabId: string,
): BrowserWorkspaceState {
  return updatePane(state, paneId, (pane) => {
    const idx = pane.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0 || idx === pane.tabs.length - 1) return pane;
    const tabs = pane.tabs.slice(0, idx + 1);
    const activeTabId = tabs.some((t) => t.id === pane.activeTabId) ? pane.activeTabId : tabId;
    return { tabs, activeTabId };
  });
}

export function reorderTabInPane(
  state: BrowserWorkspaceState,
  paneId: PaneId,
  fromTabId: string,
  toTabId: string,
): BrowserWorkspaceState {
  if (fromTabId === toTabId) return state;
  return updatePane(state, paneId, (pane) => {
    const fromIdx = pane.tabs.findIndex((t) => t.id === fromTabId);
    const toIdx = pane.tabs.findIndex((t) => t.id === toTabId);
    if (fromIdx < 0 || toIdx < 0) return pane;
    const tabs = [...pane.tabs];
    const [moved] = tabs.splice(fromIdx, 1);
    tabs.splice(toIdx, 0, moved!);
    return { ...pane, tabs };
  });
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
