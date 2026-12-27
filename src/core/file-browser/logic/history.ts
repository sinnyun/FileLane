import { useCallback, useMemo, useState } from 'react';
import { defaultNormalizePath } from './format';

export interface NavigationHistoryState {
  readonly entries: readonly string[];
  readonly index: number;
}

export function createNavigationHistory(initialPath = ''): NavigationHistoryState {
  const trimmed = initialPath.trim();
  if (!trimmed && initialPath === '') {
    return { entries: [''], index: 0 };
  }
  return { entries: [trimmed], index: 0 };
}

export function getCurrentHistoryPath(state: NavigationHistoryState): string {
  if (state.index < 0 || state.index >= state.entries.length) {
    return '';
  }
  return state.entries[state.index] ?? '';
}

export function canNavigateBack(state: NavigationHistoryState): boolean {
  return state.index > 0;
}

export function canNavigateForward(state: NavigationHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

export function pushNavigationHistory(
  state: NavigationHistoryState,
  path: string,
  normalize: (p: string) => string = defaultNormalizePath,
): NavigationHistoryState {
  const base = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const current = base[base.length - 1];
  if (current !== undefined && normalize(current) === normalize(path)) {
    return state;
  }
  const nextEntries = [...base, path];
  const MAX_HISTORY = 100;
  if (nextEntries.length > MAX_HISTORY) {
    const trimmed = nextEntries.slice(nextEntries.length - MAX_HISTORY);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: nextEntries, index: nextEntries.length - 1 };
}

export function navigateHistoryBack(state: NavigationHistoryState): NavigationHistoryState {
  if (!canNavigateBack(state)) {
    return state;
  }
  return { ...state, index: state.index - 1 };
}

export function navigateHistoryForward(state: NavigationHistoryState): NavigationHistoryState {
  if (!canNavigateForward(state)) {
    return state;
  }
  return { ...state, index: state.index + 1 };
}

export function navigateHistoryToIndex(
  state: NavigationHistoryState,
  index: number,
): NavigationHistoryState {
  if (index < 0 || index >= state.entries.length || index === state.index) {
    return state;
  }
  return { ...state, index };
}

export interface UseNavigationHistoryOptions {
  normalize?: (path: string) => string;
}

export function useNavigationHistory(
  initialPath = '',
  options?: UseNavigationHistoryOptions,
) {
  const normalize = options?.normalize ?? defaultNormalizePath;
  const [state, setState] = useState<NavigationHistoryState>(() =>
    createNavigationHistory(initialPath),
  );

  const navigate = useCallback(
    (path: string) => {
      setState((prev) => pushNavigationHistory(prev, path, normalize));
    },
    [normalize],
  );

  const goBack = useCallback(() => {
    setState((prev) => navigateHistoryBack(prev));
  }, []);

  const goForward = useCallback(() => {
    setState((prev) => navigateHistoryForward(prev));
  }, []);

  const goToIndex = useCallback((index: number) => {
    setState((prev) => navigateHistoryToIndex(prev, index));
  }, []);

  const reset = useCallback((nextPath = '') => {
    setState(createNavigationHistory(nextPath));
  }, []);

  return useMemo(
    () => ({
      currentPath: getCurrentHistoryPath(state),
      entries: state.entries,
      index: state.index,
      canGoBack: canNavigateBack(state),
      canGoForward: canNavigateForward(state),
      navigate,
      goBack,
      goForward,
      goToIndex,
      reset,
    }),
    [state, navigate, goBack, goForward, goToIndex, reset],
  );
}
