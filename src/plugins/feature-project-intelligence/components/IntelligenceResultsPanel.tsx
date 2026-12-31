import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CornerDownRightIcon, DownloadIcon, ExternalLinkIcon, EyeIcon, FileTextIcon, FolderIcon, GridIcon, LayersIcon, LayoutGridIcon, LinkIcon, NetworkIcon, PlayIcon, RotateCwIcon, SettingsIcon, SparklesIcon, XIcon } from '@shared/icons';
import { MaterialDetails } from './MaterialDetails';
import {fileGroups} from '../logic/store';
import { useMemo, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { EdgeConfidence, EvolutionKind } from '@shared/domain';
import {
  POLICY_LABELS,
  WORK_STAGE_LABELS,
  type ProjectIntelligenceApi,
} from '../types';

type ResultTab = 'folded' | 'edges' | 'materials' | 'folders';
type EdgeFilter = 'all' | 'visual' | 'version' | 'derive' | 'export';

const KIND_LABELS: Record<EvolutionKind, string> = {
  version: '版本',
  derive: '衍生',
  split: '拆分',
  export: '导出',
};

const CONFIDENCE_LABELS: Record<EdgeConfidence, string> = {
  confirmed: '已确认',
  inferred: '推断',
  candidate: '候选',
};

function baseName(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

function formatAnalyzedTime(ms: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export interface IntelligenceResultsPanelProps {
  ctx: Context;
}

export function IntelligenceResultsPanel({ ctx }: IntelligenceResultsPanelProps) {
  const api = (() => {
    try {
      return ctx.get('projectIntelligence') as ProjectIntelligenceApi | undefined;
    } catch {
      return undefined;
    }
  })();

  useSyncExternalStore(
    (listener) => (api ? api.subscribe(listener) : () => {}),
    () => (api ? api.getRevision() : 0),
  );

  const [tab, setTab] = useState<ResultTab>('folded');
  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>('all');
  const [query, setQuery] = useState('');

  const snapshot=api?.getSnapshot();
  const q = query.trim().toLowerCase();

  const foldedGroups = useMemo(() => {
    if (!snapshot) return [];
    const rows = snapshot.folderFolds.flatMap(folder=>[...fileGroups(snapshot,folder)].map(([primary,group])=>({
      folder:folder.folderRelPath || '根目录',primary,members:group.members,kind:group.label,
    })));
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.folder.toLowerCase().includes(q) ||
        r.primary.toLowerCase().includes(q) ||
        r.members.some((m) => m.toLowerCase().includes(q)),
    );
  }, [q, snapshot]);

  const filteredEdges = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.edges.filter((e) => {
      if (edgeFilter === 'visual' && !e.evidence.includes('视觉') && !e.evidence.includes('延展')) {
        return false;
      }
      if (edgeFilter === 'version' && e.kind !== 'version') return false;
      if (edgeFilter === 'derive' && e.kind !== 'derive') return false;
      if (edgeFilter === 'export' && e.kind !== 'export') return false;
      if (!q) return true;
      return (
        e.sourceRelPath.toLowerCase().includes(q) ||
        e.targetRelPath.toLowerCase().includes(q) ||
        e.evidence.toLowerCase().includes(q)
      );
    });
  }, [edgeFilter, q, snapshot]);

  const filteredMaterials = useMemo(() => {
    if (!snapshot) return [];
    if (!q) return snapshot.materials;
    return snapshot.materials.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.fileRelPaths.some((p) => p.toLowerCase().includes(q)),
    );
  }, [q, snapshot]);

  const filteredFolders = useMemo(() => {
    if (!snapshot) return [];
    if (!q) return snapshot.folderFolds;
    return snapshot.folderFolds.filter((f) =>
      (f.folderRelPath || '根目录').toLowerCase().includes(q),
    );
  }, [q, snapshot]);

  if (!api) {
    return (
      <div className="p-3 text-xs text-muted-foreground">
        项目智能分析插件未启用。
      </div>
    );
  }

  const enabled = api.isEnabled();
  const analyzing = api.isAnalyzing();
  const foldMode = api.getFoldMode();
  const foldedTotal = snapshot
    ? Math.max(0, snapshot.totalFiles - snapshot.visibleFilesAfterFold)
    : 0;

  return (
    <div
      className="flex h-full flex-col gap-2.5 overflow-hidden p-2.5 text-xs text-foreground"
      data-testid="intelligence-results-panel"
    >
      {/* Header controls */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border bg-card/60 p-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-semibold text-foreground"><SparklesIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            {analyzing ? '正在分析项目…' : enabled ? '智能分析 · 已开启' : '智能分析 · 未开启'}
          </span>
          {snapshot ? (
            <span className="text-[11px] text-muted-foreground">
              {snapshot.totalFiles} 文件 · 折叠 {foldedTotal} · 关联 {snapshot.edges.length}
              {snapshot.analyzedAtMs ? ` · ${formatAnalyzedTime(snapshot.analyzedAtMs)}` : ''}
            </span>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              开启后按需分析并持久化快照
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={enabled ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
            disabled={analyzing}
            onClick={() => void api.toggleEnabled()}
          >{enabled ? <XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <PlayIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {enabled ? '关闭' : '开启分析'}
          </button>
          {enabled ? (
            <button
              type="button"
              className="fl-toolbar-btn"
              disabled={analyzing}
              onClick={() => void api.analyzeNow()}
            ><RotateCwIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              重新分析
            </button>
          ) : null}
        </div>
      </div>

      {enabled && api && snapshot && <MaterialDetails key={snapshot.rootPath} api={api} snapshot={snapshot} />}
      {!enabled || !snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-4 text-center text-muted-foreground">
          <p className="m-0 text-xs">
            {analyzing
              ? '正在提取视觉指纹与目录规则…'
              : '点击上方「开启分析」后，这里会展示所有折叠组、视觉/版本关联、物料与目录角色。'}
          </p>
        </div>
      ) : (
        <>
          {/* Search + Fold mode toggle */}
          <div className="flex items-center gap-1.5">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选文件名、目录或依据…"
              className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            />
            <button
              type="button"
              className={foldMode ? 'fl-toolbar-btn is-active shrink-0' : 'fl-toolbar-btn shrink-0'}
              onClick={() => api.toggleFoldMode()}
              title="切换文件夹精简折叠 / 展开全部"
            >{foldMode ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <LayoutGridIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
              {foldMode ? '精简' : '全部'}
            </button>
          </div>

          {/* Tabs */}
          <div className="grid grid-cols-4 gap-1 rounded-md bg-muted/40 p-0.5 text-[11px]">
            {(
              [
                ['folded', `折叠 (${foldedGroups.length})`],
                ['edges', `关联 (${snapshot.edges.length})`],
                ['materials', `物料 (${snapshot.materials.length})`],
                ['folders', `目录 (${snapshot.folderFolds.length})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-testid={`intel-tab-${id}`}
                className={
                  tab === id
                    ? 'rounded bg-primary/20 px-1 py-1 font-medium text-primary'
                    : 'rounded px-1 py-1 text-muted-foreground hover:text-foreground'
                }
                onClick={() => setTab(id)}
              >{id === 'folded' ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'edges' ? <LinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'materials' ? <FileTextIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <FolderIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
                {label}
              </button>
            ))}
          </div>

          {/* Tab content */}
          <div className="flex-1 space-y-1.5 overflow-y-auto pr-0.5">
            {tab === 'folded' &&
              (foldedGroups.length === 0 ? (
                <div className="py-6 text-center text-muted-foreground">暂无折叠组</div>
              ) : (
                foldedGroups.map((group) => {
                  const expanded = api.isFoldGroupExpanded(group.primary);
                  return (
                    <div
                      key={`${group.kind}:${group.primary}`}
                      className="rounded-md border border-border bg-card/50 p-2"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium" title={group.primary}>
                            {baseName(group.primary)}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {group.folder} · {group.kind} · 含{' '}
                            {group.members.length + 1} 项
                          </div>
                        </div>
                        <button
                          type="button"
                          className="fl-toolbar-btn shrink-0 text-[10px]"
                          disabled={!foldMode || !api.canFoldGroup(group.primary)} onClick={() => api.toggleFoldGroup(group.primary)}
                        >{expanded ? <ChevronUpIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <ChevronDownIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
                          {expanded ? '收起' : '展开'}
                        </button>
                      </div>
                      <div className="mt-1.5 space-y-0.5 border-t border-border/50 pt-1 text-[11px] text-muted-foreground">
                        {group.members.map((rel) => (
                          <div
                            key={rel}
                            className="flex items-center justify-between gap-1 truncate"
                            title={rel}
                          >
                            <span className="truncate"><CornerDownRightIcon size={14} /> {baseName(rel)}</span>
                            <button
                              type="button"
                              className="shrink-0 text-[10px] text-primary hover:underline"
                              onClick={() => void api.openFileInSystemApp(rel)}
                            ><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                              打开
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              ))}

            {tab === 'edges' && (
              <>
                <div className="flex flex-wrap gap-1 pb-1 text-[10px]">
                  {(
                    [
                      ['all', '全部'],
                      ['visual', '视觉/延展'],
                      ['version', '版本'],
                      ['derive', '衍生'],
                      ['export', '导出'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={
                        edgeFilter === id
                          ? 'rounded-full bg-primary/20 px-2 py-0.5 text-primary'
                          : 'rounded-full bg-muted/40 px-2 py-0.5 text-muted-foreground hover:text-foreground'
                      }
                      onClick={() => setEdgeFilter(id)}
                    >{id === 'all' ? <GridIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'visual' ? <EyeIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'version' ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'derive' ? <NetworkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <DownloadIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
                      {label}
                    </button>
                  ))}
                </div>
                {filteredEdges.length === 0 ? (
                  <div className="py-6 text-center text-muted-foreground">暂无匹配的关联记录</div>
                ) : (
                  filteredEdges.map((edge, idx) => (
                    <div
                      key={`${edge.sourceRelPath}->${edge.targetRelPath}:${idx}`}
                      className="rounded-md border border-border bg-card/50 p-2"
                    >
                      <div className="flex items-center justify-between gap-1 text-[10px]">
                        <span className="rounded bg-primary/15 px-1.5 py-0.5 text-primary">
                          {KIND_LABELS[edge.kind]} · {CONFIDENCE_LABELS[edge.confidence]}
                        </span>
                        <div className="flex items-center gap-1">
                          {edge.confidence !== 'confirmed' ? (
                            <button
                              type="button"
                              className="text-emerald-400 hover:underline"
                              onClick={() =>
                                void api.confirmEdge(edge.sourceRelPath, edge.targetRelPath, edge.kind)
                              }
                            ><CheckIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                              确认
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="text-rose-400 hover:underline"
                            onClick={() =>
                              void api.rejectEdge(edge.sourceRelPath, edge.targetRelPath, edge.kind)
                            }
                          ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                            拒绝
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 truncate text-[11px]" title={edge.sourceRelPath}>
                        源：{baseName(edge.sourceRelPath)}
                      </div>
                      <div className="truncate text-[11px]" title={edge.targetRelPath}>
                        → {baseName(edge.targetRelPath)}
                      </div>
                      <div className="mt-0.5 text-[10px] text-muted-foreground">
                        依据：{edge.evidence}
                      </div>
                    </div>
                  ))
                )}
              </>
            )}

            {tab === 'materials' &&
              (filteredMaterials.length === 0 ? (
                <div className="py-6 text-center text-muted-foreground">暂无识别出的物料</div>
              ) : (
                filteredMaterials.map((mat) => {
                  const active = api.getActiveMaterialLens() === mat.name;
                  return (
                    <button
                      key={mat.name}
                      type="button"
                      className={
                        active
                          ? 'flex w-full items-center justify-between rounded-md border border-primary bg-primary/10 p-2 text-left'
                          : 'flex w-full items-center justify-between rounded-md border border-border bg-card/50 p-2 text-left hover:bg-card'
                      }
                      onClick={() => api.toggleMaterialLens(mat.name)}
                    ><FileTextIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">
                          {mat.name}
                          {mat.isAuxiliary ? (
                            <span className="ml-1 text-[10px] text-muted-foreground">(辅助)</span>
                          ) : null}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {mat.fileCount} 文件 ·{' '}
                          {[
                            mat.hasDesign ? '设计' : null,
                            mat.hasProduction ? '制作' : null,
                            mat.hasOrder ? '下单' : null,
                            mat.delivered ? '已发出' : null,
                            mat.needsReview ? '需复核' : null,
                          ]
                            .filter(Boolean)
                            .join(' / ') || '其他'}
                        </div>
                      </div>
                      <span className="shrink-0 text-[10px] text-primary">
                        {active ? '取消聚焦' : '聚焦'}
                      </span>
                    </button>
                  );
                })
              ))}

            {tab === 'folders' &&
              (filteredFolders.length === 0 ? (
                <div className="py-6 text-center text-muted-foreground">暂无目录分析结果</div>
              ) : (
                filteredFolders.map((folder) => {
                  const label = folder.folderRelPath || '根目录';
                  const absPath = folder.folderRelPath
                    ? `${snapshot.rootPath.replace(/[\\/]+$/, '')}/${folder.folderRelPath}`
                    : snapshot.rootPath;
                  return (
                    <div
                      key={label}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-card/50 p-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium" title={label}>
                          {label}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {WORK_STAGE_LABELS[folder.stage]} · {POLICY_LABELS[folder.policy]} · 显示{' '}
                          {folder.visibleCount}/{folder.totalCount}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="fl-toolbar-btn shrink-0 text-[10px]"
                        onClick={() => api.openRuleModal(absPath, baseName(label))}
                      ><SettingsIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                        规则
                      </button>
                    </div>
                  );
                })
              ))}
          </div>
        </>
      )}
    </div>
  );
}
