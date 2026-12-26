import { useSyncExternalStore } from 'react';
import type { ProjectIntelligenceApi } from '../types';

export interface FoldModeToolbarButtonProps {
  api: ProjectIntelligenceApi;
}

export function FoldModeToolbarButton({ api }: FoldModeToolbarButtonProps) {
  useSyncExternalStore(
    (listener) => api.subscribe(listener),
    () => api.getRevision(),
  );
  const foldMode = api.getFoldMode();
  const snapshot = api.getSnapshot();
  const foldedCount =
    snapshot && snapshot.totalFiles > snapshot.visibleFilesAfterFold
      ? snapshot.totalFiles - snapshot.visibleFilesAfterFold
      : 0;

  return (
    <button
      type="button"
      className={foldMode ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
      data-testid="fold-mode-toggle"
      title={
        foldMode
          ? '当前仅显示最新版本与图集封面（点击展开全部文件）'
          : '当前显示全部文件（点击切回精简模式）'
      }
      onClick={() => api.toggleFoldMode()}
    >
      {foldMode
        ? foldedCount > 0
          ? `精简 · 已折 ${foldedCount}`
          : '精简'
        : '全部文件'}
    </button>
  );
}
