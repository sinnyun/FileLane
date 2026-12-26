import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { ThumbTaskDescriptor } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { buildStageTrackColumns } from '../logic/store';
import type { ProjectIntelligenceApi, TrackStageFile } from '../types';
import './MaterialTrackBoard.css';

const EXT_COLORS: Record<string, string> = {
  cdr: '#15803d',
  psd: '#0369a1',
  psb: '#075985',
  ai: '#c2410c',
  pdf: '#b91c1c',
  tif: '#4f46e5',
  tiff: '#4f46e5',
  jpg: '#a16207',
  jpeg: '#a16207',
  png: '#0f766e',
  blend: '#ea580c',
  zip: '#6b21a8',
};

function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function joinRootRel(rootPath: string, relPath: string): string {
  const sep = rootPath.includes('\\') && !rootPath.startsWith('/') ? '\\' : '/';
  const root = rootPath.replace(/[\\/]+$/, '');
  const rel = relPath.replace(/[\\/]+/g, sep);
  return `${root}${sep}${rel}`;
}

function openBottomLineageIfAvailable(ctx: Context): void {
  try {
    const panel = ctx.get('lineagePanel') as { setOpen?: (open: boolean) => void } | undefined;
    panel?.setOpen?.(true);
  } catch {
    // lineage plugin optional
  }
}

interface CardContextMenuState {
  file: TrackStageFile;
  x: number;
  y: number;
}

export interface MaterialTrackBoardProps {
  ctx: Context;
}

export function MaterialTrackBoard({ ctx }: MaterialTrackBoardProps) {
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

  const [activeMaterialFilter, setActiveMaterialFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [ctxMenu, setCtxMenu] = useState<CardContextMenuState | null>(null);
  const [thumbMap, setThumbMap] = useState<Map<string, string>>(() => new Map());
  const requestedIdsRef = useRef<Set<string>>(new Set());

  const displayMode = api?.getCanvasDisplayMode() ?? 'spatial';
  const snapshot = api?.getSnapshot() ?? null;
  const analyzing = api?.isAnalyzing() ?? false;
  const activeRootPath = ctx.canvasState.getState().rootPath;
  const foldMode = api?.getFoldMode() ?? true;
  const inspectedRel = api?.getInspectedFileRelPath() ?? null;

  // Listen for generated thumbnails so cards show real design previews.
  useEffect(() => {
    if (displayMode !== 'tracks') {
      return;
    }
    const dispose = ctx.on('thumb:batch-ready', ({ items }) => {
      if (items.length === 0) {
        return;
      }
      setThumbMap((prev) => {
        const next = new Map(prev);
        let changed = false;
        for (const item of items) {
          const url = item.cachePath
            ? ctx.bridge.toAssetUrl(item.cachePath)
            : (item.assetUrl ?? '');
          if (url && next.get(item.id) !== url) {
            next.set(item.id, url);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      dispose();
    };
  }, [ctx, displayMode]);

  // Dismiss context menu or active material highlight with Escape.
  useEffect(() => {
    if (displayMode !== 'tracks') {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (ctxMenu) {
          setCtxMenu(null);
        } else if (activeMaterialFilter !== null) {
          setActiveMaterialFilter(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMaterialFilter, ctxMenu, displayMode]);

  // Expand selected material chip to include its sub-materials.
  const activeFilterSet = useMemo(() => {
    if (!activeMaterialFilter) {
      return null;
    }
    const names = new Set<string>([activeMaterialFilter]);
    const mat = snapshot?.materials.find((m) => m.name === activeMaterialFilter);
    if (mat) {
      for (const sub of mat.subMaterials) {
        names.add(sub);
      }
    }
    return names;
  }, [activeMaterialFilter, snapshot]);

  // When no filter chip is active, subtly highlight cards sharing a material with the selected file.
  const selectedMaterialSet = useMemo(() => {
    if (!inspectedRel || !snapshot) {
      return null;
    }
    const file = snapshot.files.find((f) => f.relPath === inspectedRel);
    if (!file || file.materials.length === 0) {
      return null;
    }
    return new Set(file.materials);
  }, [inspectedRel, snapshot]);

  const { columns, materialChips, visibleFiles } = useMemo(() => {
    if (!snapshot) {
      return { columns: [], materialChips: [], visibleFiles: [] as TrackStageFile[] };
    }
    const needle = query.trim().toLowerCase();
    const rawCols = buildStageTrackColumns(snapshot, foldMode);
    const cols = rawCols.map((col) => {
      if (!needle) {
        return col;
      }
      return {
        ...col,
        files: col.files.filter(
          (f) =>
            f.name.toLowerCase().includes(needle) ||
            f.folderRelPath.toLowerCase().includes(needle) ||
            f.materials.some((m) => m.toLowerCase().includes(needle)),
        ),
      };
    });

    const vFiles: TrackStageFile[] = [];
    for (const col of cols) {
      vFiles.push(...col.files);
    }

    const prim = snapshot.materials.filter((m) => !m.isAuxiliary);
    const aux = snapshot.materials.filter((m) => m.isAuxiliary);
    return {
      columns: cols,
      materialChips: [...prim, ...aux],
      visibleFiles: vFiles,
    };
  }, [snapshot, foldMode, query]);

  // Queue thumbnail requests once per visible file.
  useEffect(() => {
    if (displayMode !== 'tracks' || !snapshot || visibleFiles.length === 0) {
      return;
    }
    const batch: ThumbTaskDescriptor[] = [];
    for (const f of visibleFiles) {
      if (f.isPackage || requestedIdsRef.current.has(f.id) || thumbMap.has(f.id)) {
        continue;
      }
      requestedIdsRef.current.add(f.id);
      batch.push({
        id: f.id,
        sourcePath: joinRootRel(snapshot.rootPath, f.relPath),
        archiveSource: null,
        mtimeMs: f.mtimeMs,
        targetLod: 'lod1',
      });
    }
    if (batch.length > 0) {
      void ctx.bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, { items: batch.slice(0, 120) });
    }
  }, [ctx, displayMode, snapshot, visibleFiles, thumbMap]);

  if (!api || displayMode !== 'tracks') {
    return null;
  }

  const locateFolderInSpatial = (folderRelPath: string) => {
    if (!snapshot) {
      return;
    }
    api.setCanvasDisplayMode('spatial');
    const targetAbs = folderRelPath
      ? joinRootRel(snapshot.rootPath, folderRelPath)
      : snapshot.rootPath;
    const targetKey = normalizePathKey(targetAbs);
    const items = ctx.canvasState.getState().items;
    for (const item of items.values()) {
      if (
        (item.kind === 'folder' || item.kind === 'group') &&
        item.sourcePath &&
        normalizePathKey(item.sourcePath) === targetKey
      ) {
        ctx.canvasState.setSelection([item.id], false);
        window.setTimeout(() => {
          ctx.emit('intent:fit-view', { padding: 0.25, nodeIds: [item.id] });
        }, 40);
        return;
      }
    }
    ctx.ui.pushToast(`所在目录：${folderRelPath || '根目录'}`, 'info', 2000);
  };

  const renderFileCard = (file: TrackStageFile) => {
    const isSelected = inspectedRel === file.relPath;
    const isStacked = file.foldedCount > 0;
    const thumbUrl = thumbMap.get(file.id);
    const badgeColor = EXT_COLORS[file.ext] ?? '#475569';

    let isHighlighted = false;
    let isDimmed = false;
    let isRelated = false;
    if (activeFilterSet) {
      const matched = file.materials.some((m) => activeFilterSet.has(m));
      isHighlighted = matched;
      isDimmed = !matched;
    } else if (selectedMaterialSet && !isSelected) {
      isRelated = file.materials.some((m) => selectedMaterialSet.has(m));
    }

    const cardClass = [
      'fl-track-file-card',
      isSelected ? 'is-selected' : '',
      isStacked ? 'is-stacked' : '',
      isHighlighted ? 'is-highlighted' : '',
      isDimmed ? 'is-dimmed' : '',
      isRelated ? 'is-related' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        key={file.relPath}
        className={cardClass}
        data-track-file={file.relPath}
        data-stacked={isStacked ? 'true' : undefined}
        title={`${file.name}\n${file.folderRelPath || '根目录'}\n单击看关联 · 双击打开 · 右键更多操作`}
        onClick={() => {
          setCtxMenu(null);
          api.inspectFile(file.relPath);
          openBottomLineageIfAvailable(ctx);
        }}
        onDoubleClick={() => {
          void api.openFileInSystemApp(file.relPath);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setCtxMenu({ file, x: e.clientX, y: e.clientY });
        }}
      >
        {isStacked ? (
          <>
            <span className="fl-track-stack-layer fl-track-stack-layer--2" aria-hidden="true" />
            <span className="fl-track-stack-layer fl-track-stack-layer--1" aria-hidden="true" />
          </>
        ) : null}
        <div className="fl-track-file-card-front">
          <div className="fl-track-file-thumb">
            {file.needsReview ? (
              <span className="fl-track-badge fl-track-badge--review">复核</span>
            ) : file.delivered ? (
              <span className="fl-track-badge fl-track-badge--delivered">已发</span>
            ) : null}
            {isStacked ? (
              <button
                type="button"
                className="fl-track-badge fl-track-badge--fold fl-track-badge-btn"
                title={`点击展开速览 ${file.foldedCount + 1} 个版本/关联文件`}
                onClick={(e) => {
                  e.stopPropagation();
                  setCtxMenu(null);
                  const rect = e.currentTarget.getBoundingClientRect();
                  api.openVersionPeek({
                    primaryRelPath: file.relPath,
                    memberRelPaths: file.foldedRelPaths,
                    title: file.name,
                    anchorX: rect.right,
                    anchorY: rect.top,
                  });
                }}
              >
                ×{file.foldedCount + 1}
              </button>
            ) : null}
            {thumbUrl ? (
              <img src={thumbUrl} alt={file.name} loading="lazy" draggable={false} />
            ) : (
              <span className="fl-track-file-ext" style={{ background: badgeColor }}>
                {(file.ext || 'FILE').toUpperCase()}
              </span>
            )}
          </div>
          <div className="fl-track-file-name">{file.name}</div>
        </div>
      </div>
    );
  };

  return (
    <section
      className="fl-track-board"
      data-testid="material-track-board"
      aria-label="阶段泳道与物料高亮视图"
      onClick={() => {
        if (ctxMenu) {
          setCtxMenu(null);
        }
      }}
    >
      <div className="fl-track-toolbar">
        <button
          type="button"
          className="fl-toolbar-btn"
          onClick={() => api.setCanvasDisplayMode('spatial')}
          title="返回自由空间目录画布"
        >
          ← 空间目录
        </button>

        {materialChips.length > 0 ? (
          <div className="fl-track-mat-chips" role="tablist" aria-label="按物料高亮筛选">
            <button
              type="button"
              role="tab"
              aria-selected={activeMaterialFilter === null}
              className={activeMaterialFilter === null ? 'fl-track-chip is-active' : 'fl-track-chip'}
              onClick={() => setActiveMaterialFilter(null)}
            >
              全部
            </button>
            {materialChips.map((mat) => {
              const active = activeMaterialFilter === mat.name;
              return (
                <button
                  key={mat.name}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-material-chip={mat.name}
                  className={active ? 'fl-track-chip is-active' : 'fl-track-chip'}
                  title={mat.needsReview ? `${mat.name}（需复核）` : mat.delivered ? `${mat.name}（已发出）` : mat.name}
                  onClick={() => setActiveMaterialFilter(active ? null : mat.name)}
                >
                  {mat.needsReview ? (
                    <span className="fl-track-chip-dot is-review" />
                  ) : mat.delivered ? (
                    <span className="fl-track-chip-dot is-delivered" />
                  ) : null}
                  <span>{mat.name}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="fl-track-spacer" />
        )}

        <div className="fl-track-toolbar-right">
          <input
            type="search"
            className="fl-track-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选文件或物料…"
          />
          <button
            type="button"
            className="fl-toolbar-btn"
            disabled={analyzing}
            onClick={() => void api.analyzeNow()}
            title="重新扫描并分析当前目录"
          >
            {analyzing ? '分析中…' : '刷新'}
          </button>
        </div>
      </div>

      {snapshot?.aliasSuggestions && snapshot.aliasSuggestions.length > 0 ? (
        <div className="fl-track-alias-bar" data-testid="alias-suggestions-box">
          <strong>合并建议 ({snapshot.aliasSuggestions.length})：</strong>
          {snapshot.aliasSuggestions.slice(0, 4).map((sug) => (
            <span
              key={`${sug.sourceName}→${sug.targetName}`}
              className="fl-track-alias-chip"
              title={sug.reason}
            >
              <span>
                {sug.sourceName} → {sug.targetName}
              </span>
              <button
                type="button"
                className="fl-track-mini-btn"
                onClick={() => void api.mergeMaterialAlias(sug.sourceName, sug.targetName)}
              >
                合并
              </button>
              <button
                type="button"
                className="fl-track-mini-btn"
                aria-label={`忽略 ${sug.sourceName}`}
                onClick={() => void api.dismissMaterialAlias(sug.sourceName)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {!snapshot ? (
        <div className="fl-track-empty">
          {analyzing ? (
            <div>正在扫描并分析当前目录…</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
              <div>打开项目或本地文件夹后，文件卡片将按阶段列平铺在这里。</div>
              {activeRootPath ? (
                <button
                  type="button"
                  className="fl-toolbar-btn is-active"
                  onClick={() => void api.analyzeNow()}
                >
                  立即分析当前目录
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <div className="fl-swim-lanes">
          {columns.map((col, idx) => (
            <section
              key={col.stage}
              className={idx % 2 === 1 ? 'fl-swim-col is-alt' : 'fl-swim-col'}
              data-track-stage={col.stage}
              aria-label={`阶段列 ${col.label}`}
            >
              <header
                className="fl-swim-col-header"
                style={{ borderTopColor: col.accent }}
              >
                <span className="fl-swim-num" style={{ color: col.accent }}>
                  {col.num}
                </span>
                <span className="fl-swim-label">{col.label}</span>
                <span className="fl-swim-count">{col.files.length}</span>
              </header>
              <div className="fl-swim-col-body">
                {col.files.length === 0 ? (
                  <div className="fl-swim-empty">暂无文件</div>
                ) : (
                  <div className="fl-swim-grid">{col.files.map(renderFileCard)}</div>
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      {ctxMenu ? (
        <div
          className="fl-track-ctx-menu"
          data-testid="track-card-context-menu"
          role="menu"
          style={{
            left: Math.max(8, Math.min(ctxMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 210)),
            top: Math.max(8, Math.min(ctxMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 720) - 200)),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="fl-track-ctx-item"
            onClick={() => {
              const target = ctxMenu.file;
              setCtxMenu(null);
              void api.openFileInSystemApp(target.relPath);
            }}
          >
            用系统软件打开
          </button>
          {ctxMenu.file.foldedCount > 0 ? (
            <button
              type="button"
              role="menuitem"
              className="fl-track-ctx-item"
              onClick={() => {
                const { file, x, y } = ctxMenu;
                setCtxMenu(null);
                api.openVersionPeek({
                  primaryRelPath: file.relPath,
                  memberRelPaths: file.foldedRelPaths,
                  title: file.name,
                  anchorX: x,
                  anchorY: y,
                });
              }}
            >
              查看版本速览 (×{ctxMenu.file.foldedCount + 1})
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="fl-track-ctx-item"
            onClick={() => {
              const target = ctxMenu.file;
              setCtxMenu(null);
              api.openDeliveryModal([target.relPath], target.name);
            }}
          >
            记录发出 / 客户确认…
          </button>
          <button
            type="button"
            role="menuitem"
            className="fl-track-ctx-item"
            onClick={() => {
              const target = ctxMenu.file;
              setCtxMenu(null);
              locateFolderInSpatial(target.folderRelPath);
            }}
          >
            在空间目录中定位文件夹
          </button>
          {ctxMenu.file.materials[0] ? (
            <button
              type="button"
              role="menuitem"
              className="fl-track-ctx-item"
              onClick={() => {
                const matName = ctxMenu.file.materials[0]!;
                setCtxMenu(null);
                api.setActiveMaterialLens(matName);
                api.setCanvasDisplayMode('spatial');
              }}
            >
              在空间目录中透镜高亮「{ctxMenu.file.materials[0]}」
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
