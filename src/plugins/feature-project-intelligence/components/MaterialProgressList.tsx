import { ChevronDownIcon, ChevronRightIcon, ClipboardIcon, ExternalLinkIcon, GridIcon, LayersIcon, TriangleAlertIcon, XIcon } from '@shared/icons';
import { useMemo, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { MaterialSummary } from '@shared/domain';
import { WORK_STAGE_LABELS, type ProjectIntelligenceApi } from '../types';

type MaterialFilter = 'all' | 'no_order' | 'pending_send' | 'needs_review';

function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getFolderDir(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(0, idx) : '';
}

function statusMeta(mat: MaterialSummary): { label: string; color: string } {
  if (mat.needsReview) {
    return { label: '需复核', color: '#f59e0b' };
  }
  if (mat.delivered) {
    return { label: '已发出', color: '#34d399' };
  }
  if (mat.hasOrder) {
    return { label: '待发出', color: '#60a5fa' };
  }
  if (mat.hasProduction) {
    return { label: '制作中', color: '#c084fc' };
  }
  if (mat.hasDesign) {
    return { label: '设计中', color: '#94a3b8' };
  }
  return { label: '未开始', color: '#64748b' };
}

export interface MaterialProgressListProps {
  ctx: Context;
}

export function MaterialProgressList({ ctx }: MaterialProgressListProps) {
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

  const [filter, setFilter] = useState<MaterialFilter>('all');
  const [query, setQuery] = useState('');
  const [auxOpen, setAuxOpen] = useState(false);
  const [expandedMats, setExpandedMats] = useState<Set<string>>(() => new Set());

  const snapshot = api?.getSnapshot() ?? null;
  const activeLens = api?.getActiveMaterialLens() ?? null;

  const { primary, auxiliary, counts } = useMemo(() => {
    const all = snapshot?.materials ?? [];
    const prim = all.filter((m) => !m.isAuxiliary);
    const aux = all.filter((m) => m.isAuxiliary);
    const needle = query.trim().toLowerCase();
    const filtered = prim.filter((m) => {
      if (needle && !m.name.toLowerCase().includes(needle) && !(m.code ?? '').toLowerCase().includes(needle)) {
        return false;
      }
      if (filter === 'no_order') {
        return !m.hasOrder;
      }
      if (filter === 'pending_send') {
        return m.hasOrder && !m.delivered;
      }
      if (filter === 'needs_review') {
        return m.needsReview;
      }
      return true;
    });
    return {
      primary: filtered,
      auxiliary: aux.filter((m) => !needle || m.name.toLowerCase().includes(needle)),
      counts: {
        all: prim.length,
        no_order: prim.filter((m) => !m.hasOrder).length,
        pending_send: prim.filter((m) => m.hasOrder && !m.delivered).length,
        needs_review: prim.filter((m) => m.needsReview).length,
      },
    };
  }, [snapshot?.materials, filter, query]);

  if (!api || !snapshot) {
    return (
      <div className="fl-left-sidebar-empty" data-testid="material-progress-empty">
        打开项目并完成索引后，将自动汇总物料进度与分支状态
      </div>
    );
  }

  const locateRelPath = (relPath: string | null) => {
    if (!relPath) {
      return;
    }
    const root = snapshot.rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const folderRel = getFolderDir(relPath);
    const targetFolderKey = normalizePathKey(folderRel ? `${root}/${folderRel}` : root);
    const items = ctx.canvasState.getState().items;
    for (const item of items.values()) {
      if (
        (item.kind === 'folder' || item.kind === 'group') &&
        item.sourcePath &&
        normalizePathKey(item.sourcePath) === targetFolderKey
      ) {
        ctx.canvasState.setSelection([item.id], false);
        ctx.emit('intent:fit-view', { padding: 0.28, nodeIds: [item.id] });
        return;
      }
    }
    ctx.ui.pushToast(`所在目录：${folderRel || '根目录'}`, 'info', 2000);
  };

  const toggleExpandMat = (name: string) => {
    setExpandedMats((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const renderSlot = (label: string, relPath: string | null, activeColor: string) => (
    <button
      type="button"
      disabled={!relPath}
      title={relPath ? `${label}：${relPath}\n单击定位目录 · 双击用系统软件打开` : `${label}：暂无`}
      onClick={(e) => {
        e.stopPropagation();
        locateRelPath(relPath);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (relPath) {
          void api.openFileInSystemApp(relPath);
        }
      }}
      style={{
        padding: '1px 5px',
        fontSize: 10,
        borderRadius: 4,
        border: relPath ? `1px solid ${activeColor}66` : '1px solid rgba(148,163,184,0.18)',
        background: relPath ? `${activeColor}22` : 'transparent',
        color: relPath ? activeColor : 'rgba(148,163,184,0.45)',
        cursor: relPath ? 'pointer' : 'default',
      }}
    ><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
      {label}
    </button>
  );

  return (
    <div
      data-testid="material-progress-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 6px' }}
    >
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="筛选物料…"
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: '5px 8px',
          fontSize: 12,
          borderRadius: 6,
          background: 'rgba(15, 23, 42, 0.45)',
          color: 'inherit',
          border: '1px solid rgba(148, 163, 184, 0.2)',
        }}
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {(
          [
            ['all', `全部 ${counts.all}`],
            ['no_order', `未下单 ${counts.no_order}`],
            ['pending_send', `待发 ${counts.pending_send}`],
            ['needs_review', `复核 ${counts.needs_review}`],
          ] as Array<[MaterialFilter, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={filter === id ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
            style={{ padding: '2px 7px', fontSize: 11 }}
            onClick={() => setFilter(id)}
          >{id === 'all' ? <GridIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'no_order' ? <ClipboardIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : id === 'pending_send' ? <ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <TriangleAlertIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {label}
          </button>
        ))}
      </div>

      {activeLens ? (
        <div
          data-testid="active-lens-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '4px 8px',
            borderRadius: 6,
            fontSize: 11,
            background: 'rgba(96, 165, 250, 0.16)',
            border: '1px solid rgba(96, 165, 250, 0.4)',
            color: '#93c5fd',
          }}
        >
          <span className="truncate">透镜：{activeLens}</span>
          <button
            type="button"
            onClick={() => api.setActiveMaterialLens(null)}
            style={{
              background: 'none',
              border: 'none',
              color: '#bfdbfe',
              cursor: 'pointer',
              fontSize: 11,
              padding: 0,
            }}
          ><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            清除 (Esc)
          </button>
        </div>
      ) : null}

      {snapshot.aliasSuggestions && snapshot.aliasSuggestions.length > 0 ? (
        <div
          data-testid="alias-suggestions-box"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '6px 7px',
            borderRadius: 6,
            border: '1px dashed rgba(251, 191, 36, 0.45)',
            background: 'rgba(251, 191, 36, 0.08)',
            fontSize: 11,
          }}
        >
          <div style={{ opacity: 0.85, fontWeight: 600 }}>
            合并建议 ({snapshot.aliasSuggestions.length})
          </div>
          {snapshot.aliasSuggestions.slice(0, 3).map((sug) => (
            <div
              key={`${sug.sourceName}→${sug.targetName}`}
              style={{ display: 'flex', alignItems: 'center', gap: 4 }}
              title={sug.reason}
            >
              <span className="truncate" style={{ flex: 1 }}>
                {sug.sourceName} → {sug.targetName}
              </span>
              <button
                type="button"
                className="fl-toolbar-btn"
                style={{ padding: '1px 5px', fontSize: 10 }}
                onClick={() => void api.mergeMaterialAlias(sug.sourceName, sug.targetName)}
              ><LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                合并
              </button>
              <button
                type="button"
                className="fl-toolbar-btn"
                style={{ padding: '1px 4px', fontSize: 10 }}
                aria-label={`忽略 ${sug.sourceName}`}
                onClick={() => void api.dismissMaterialAlias(sug.sourceName)}
              >
                <XIcon size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {primary.length === 0 ? (
          <div style={{ fontSize: 12, opacity: 0.65, padding: '8px 4px' }}>暂无匹配物料</div>
        ) : (
          primary.map((mat) => {
            const st = statusMeta(mat);
            const isLens = activeLens === mat.name;
            const hasBranches = mat.branches.length > 1;
            const isExpanded = expandedMats.has(mat.name);
            return (
              <div
                key={mat.name}
                data-material-name={mat.name}
                style={{
                  borderRadius: 6,
                  padding: '6px 7px',
                  cursor: 'pointer',
                  border: isLens
                    ? '1px solid rgba(96, 165, 250, 0.65)'
                    : '1px solid rgba(148, 163, 184, 0.14)',
                  background: isLens ? 'rgba(96, 165, 250, 0.12)' : 'rgba(15, 23, 42, 0.25)',
                }}
                onClick={() => api.toggleMaterialLens(mat.name)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {hasBranches ? (
                    <button
                      type="button"
                      aria-label={isExpanded ? '收起子分支' : '展开子分支'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpandMat(mat.name);
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'inherit',
                        cursor: 'pointer',
                        padding: 0,
                        fontSize: 10,
                        opacity: 0.75,
                      }}
                    >
                      {isExpanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                    </button>
                  ) : null}
                  {mat.code ? (
                    <span style={{ fontSize: 10, opacity: 0.55 }}>{mat.code}</span>
                  ) : null}
                  <span className="truncate" style={{ fontSize: 12, fontWeight: 500, flex: 1 }}>
                    {mat.name}
                  </span>
                  <span style={{ fontSize: 10, color: st.color, flexShrink: 0 }}>{st.label}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 5 }}>
                  {renderSlot('设', mat.latestDesignRelPath, '#93c5fd')}
                  {renderSlot('制', mat.latestProductionRelPath, '#d8b4fe')}
                  {renderSlot('单', mat.latestOrderRelPath, '#6ee7b7')}
                  {(() => {
                    const targetRel =
                      mat.latestOrderRelPath ??
                      mat.latestProductionRelPath ??
                      mat.latestDesignRelPath;
                    if (!targetRel) {
                      return null;
                    }
                    return (
                      <button
                        type="button"
                        title="记录发出或客户确认"
                        onClick={(e) => {
                          e.stopPropagation();
                          api.openDeliveryModal([targetRel], mat.name);
                        }}
                        style={{
                          padding: '1px 5px',
                          fontSize: 10,
                          borderRadius: 4,
                          border: '1px solid rgba(52, 211, 153, 0.35)',
                          background: 'transparent',
                          color: '#6ee7b7',
                          cursor: 'pointer',
                        }}
                      ><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                        发出
                      </button>
                    );
                  })()}
                  <span style={{ marginLeft: 'auto', fontSize: 10, opacity: 0.5 }}>
                    {mat.fileCount}
                  </span>
                </div>
                {hasBranches && isExpanded ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 6, paddingLeft: 10 }}>
                    {mat.branches.map((br) => (
                      <div
                        key={br.name}
                        style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, opacity: 0.85 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          locateRelPath(br.latestRelPath);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          if (br.latestRelPath) {
                            void api.openFileInSystemApp(br.latestRelPath);
                          }
                        }}
                        title={br.latestRelPath ?? br.name}
                      >
                        <span className="truncate" style={{ flex: 1 }}>
                          {br.name}
                        </span>
                        <span style={{ fontSize: 10, opacity: 0.7 }}>
                          {br.needsReview
                            ? '复核'
                            : br.delivered
                              ? '已发'
                              : WORK_STAGE_LABELS[br.highestStage]}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {auxiliary.length > 0 ? (
        <div style={{ marginTop: 4 }}>
          <button
            type="button"
            onClick={() => setAuxOpen((v) => !v)}
            style={{
              background: 'none',
              border: 'none',
              color: 'inherit',
              opacity: 0.65,
              fontSize: 11,
              cursor: 'pointer',
              padding: '2px 4px',
            }}
          >
            {auxOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />} 辅助 / 延展素材 ({auxiliary.length})
          </button>
          {auxOpen ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4 }}>
              {auxiliary.map((mat) => (
                <div
                  key={mat.name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 7px',
                    borderRadius: 5,
                    fontSize: 11,
                    cursor: 'pointer',
                    background:
                      activeLens === mat.name ? 'rgba(96, 165, 250, 0.14)' : 'transparent',
                  }}
                  onClick={() => api.toggleMaterialLens(mat.name)}
                >
                  <span className="truncate" style={{ flex: 1 }}>
                    {mat.name}
                  </span>
                  <span style={{ fontSize: 10, opacity: 0.5 }}>{mat.fileCount}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
