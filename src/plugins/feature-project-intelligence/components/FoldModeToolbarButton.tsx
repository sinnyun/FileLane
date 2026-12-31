import { CommandMenu } from '@core/shell/WorkspaceControls';
import { allFoldCategories, foldCandidates } from '../logic/store';
import { SettingsIcon, LayersIcon, LayoutGridIcon, RotateCwIcon, SparklesIcon } from '@shared/icons';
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
  const selected = api.getConfig().foldCategories ?? allFoldCategories;
  const hidden = new Set<string>();
  if (snapshot && foldMode) {
    for (const [primary, members] of foldCandidates(snapshot, selected)) {
      if (api.isFoldGroupExpanded(primary)) continue;
      for (const path of members) {
        if (!api.getSeparateMembers().has(path)) hidden.add(path);
      }
    }
  }
  const foldedCount = hidden.size;
  const labels = { version: '版本文件', backup: '备份文件', related: '其他相关文件', atlas: '连号图集' };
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
                ? '当前按折叠设置精简显示（点击展开全部文件）'
                : '当前显示全部文件（点击切回精简模式）'
            }
            onClick={() => api.toggleFoldMode()}
          >{foldMode ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <LayoutGridIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {foldMode ? (foldedCount > 0 ? `精简 · 已折 ${foldedCount}` : '精简') : '全部文件'}
          </button>
          <CommandMenu popover label="折叠设置" icon={<SettingsIcon size={14} aria-hidden="true" />}>
            <div role="group" aria-label="折叠类别" style={{ display: 'grid', gap: 8, minWidth: 164 }}>
              <strong>选择要折叠的文件</strong>
              {allFoldCategories.map(category => (
                <label key={category} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input type="checkbox" checked={selected.includes(category)}
                    onChange={event => api.setFoldCategories(event.target.checked
                      ? [...selected, category]
                      : selected.filter(value => value !== category))} />
                  {labels[category]}
                </label>
              ))}
              <small>{foldMode ? '取消全部勾选可显示所有文件' : '当前显示全部，修改后启用折叠'}</small>
            </div>
          </CommandMenu>
        </>
      ) : null}
    </div>
  );
}
