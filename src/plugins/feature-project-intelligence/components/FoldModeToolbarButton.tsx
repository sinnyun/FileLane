import { useSyncExternalStore } from 'react';
import type { ProjectIntelligenceApi } from '../types';
import './MaterialTrackBoard.css';

export interface FoldModeToolbarButtonProps {
  api: ProjectIntelligenceApi;
}

export function FoldModeToolbarButton({ api }: FoldModeToolbarButtonProps) {
  useSyncExternalStore(
    (listener) => api.subscribe(listener),
    () => api.getRevision(),
  );
  const foldMode = api.getFoldMode();
  const displayMode = api.getCanvasDisplayMode();
  const snapshot = api.getSnapshot();
  const foldedCount =
    snapshot && snapshot.totalFiles > snapshot.visibleFilesAfterFold
      ? snapshot.totalFiles - snapshot.visibleFilesAfterFold
      : 0;
  const primaryCount = snapshot
    ? snapshot.materials.filter((m) => !m.isAuxiliary).length
    : 0;
  const trackCount = primaryCount > 0 ? primaryCount : (snapshot?.materials.length ?? 0);

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <div
        role="group"
        aria-label="画布视图切换"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          borderRadius: 6,
          padding: 2,
          background: 'rgba(15, 23, 42, 0.45)',
          border: '1px solid var(--fl-border, #2a3140)',
        }}
      >
        <button
          type="button"
          className={displayMode === 'spatial' ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
          data-testid="canvas-mode-spatial"
          style={{ padding: '2px 8px', fontSize: 12 }}
          onClick={() => api.setCanvasDisplayMode('spatial')}
          title="自由空间目录画布"
        >
          空间目录
        </button>
        <button
          type="button"
          className={displayMode === 'tracks' ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
          data-testid="canvas-mode-tracks"
          style={{ padding: '2px 8px', fontSize: 12 }}
          onClick={() => api.setCanvasDisplayMode('tracks')}
          title="在主画布内按「物料 × 阶段轨道」平铺展示全部物料卡片与文件缩略图"
        >
          {trackCount > 0 ? `物料轨道 (${trackCount})` : '物料轨道'}
        </button>
      </div>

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
    </div>
  );
}
