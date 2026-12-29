import { LayersIcon, LayoutGridIcon, RotateCwIcon, SparklesIcon } from '@shared/icons';
import { useSyncExternalStore } from 'react';
import type { ProjectIntelligenceApi } from '../types';
import './ProjectIntelligence.css';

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
      ><SparklesIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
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
          ><RotateCwIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            重新分析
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
          >{foldMode ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <LayoutGridIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {foldMode ? (foldedCount > 0 ? `精简 · 已折 ${foldedCount}` : '精简') : '全部文件'}
          </button>
        </>
      ) : null}
    </div>
  );
}
