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
  const enabled = api.isEnabled();
  const analyzing = api.isAnalyzing();
  const foldMode = api.getFoldMode();
  const displayMode = api.getCanvasDisplayMode();
  const snapshot = api.getSnapshot();
  const foldedCount =
    snapshot?.folderFolds.reduce((sum, folder) => {
      const hidden = new Set<string>();
      const collect = (key: string, members: string[]) => {
        if (api.isFoldGroupExpanded(key)) return;
        for (const rel of members) {
          if (rel !== key && !api.getSeparateMembers().has(rel)) hidden.add(rel);
        }
      };
      for (const group of folder.foldedGroups) collect(group.primaryRelPath, group.hiddenRelPaths);
      for (const group of folder.atlasGroups) collect(group.coverRelPath, group.memberRelPaths);
      return sum + hidden.size;
    }, 0) ?? 0;
  const primaryCount = snapshot ? snapshot.materials.filter((m) => !m.isAuxiliary).length : 0;
  const trackCount = primaryCount > 0 ? primaryCount : (snapshot?.materials.length ?? 0);

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <button
        type="button"
        className={enabled ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
        data-testid="intel-enabled-toggle"
        aria-pressed={enabled}
        disabled={analyzing}
        title={
          enabled
            ? '本项目已开启智能分析（点击关闭，保留已保存的分析快照）'
            : '点击开启本项目智能分析（自动加载已存快照或首次分析）'
        }
        onClick={() => {
          void api.toggleEnabled();
        }}
      >
        {analyzing ? '分析中…' : enabled ? '智能分析 · 开' : '智能分析'}
      </button>

      {enabled ? (
        <>
          <button
            type="button"
            className="fl-toolbar-btn"
            data-testid="intel-reanalyze"
            disabled={analyzing}
            title="手动重新扫描并更新本项目的智能分析快照"
            onClick={() => {
              void api.analyzeNow();
            }}
          >
            重新分析
          </button>

          <button
            type="button"
            className={displayMode === 'tracks' ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
            data-testid="canvas-mode-tracks"
            aria-pressed={displayMode === 'tracks'}
            onClick={() => api.toggleCanvasDisplayMode()}
            title="显示或隐藏物料看板，拖动标题可移动轨道"
          >
            {trackCount > 0 ? `物料看板 (${trackCount})` : '物料看板'}
          </button>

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
            {foldMode ? (foldedCount > 0 ? `精简 · 已折 ${foldedCount}` : '精简') : '全部文件'}
          </button>
        </>
      ) : null}
    </div>
  );
}
