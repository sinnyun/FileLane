import { MaterialDetails } from './MaterialDetails';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FileCoverFlow } from '@shared/FileCoverFlow';
import { createPortal } from 'react-dom';
import type { CSSProperties } from 'react';
import type { TrackState } from '../types';
import { analyzedFileItem } from '@shared/analyzedFileItem';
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

  const activeMaterialFilter = api?.getActiveMaterialLens() ?? null;
  const [query, setQuery] = useState('');
  const [ctxMenu, setCtxMenu] = useState<CardContextMenuState | null>(null);
  const [thumbMap, setThumbMap] = useState<Map<string, string>>(() => new Map());
  const requestedIdsRef = useRef<Set<string>>(new Set());

  const tracks = ctx.get('materialTracks') as TrackState;
  const displayMode = useSyncExternalStore(tracks.subscribe, tracks.mode);
  const snapshot = api?.getSnapshot() ?? null;
  const analyzing = api?.isAnalyzing() ?? false;
  const activeRootPath = ctx.canvasState.getState().rootPath;
  const foldMode = api?.getFoldMode() ?? true;
  const expanded = api?.getExpandedFoldKeys();
  const separate = api?.getSeparateMembers();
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
          if (item.lodLevel !== 'lod1' || !requestedIdsRef.current.has(item.id)) continue;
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

  useEffect(() => {
    if (!ctxMenu) return;
    const dismiss = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.('.fl-track-ctx-menu')) setCtxMenu(null);
    };
    window.addEventListener('pointerdown', dismiss, true);
    const unregister = ctx.ui.registerCommand({
      id: 'material-tracks.dismiss',
      label: '关闭物料菜单',
      matches: (event) => event.key === 'Escape',
      execute: () => setCtxMenu(null),
    });
    return () => {
      window.removeEventListener('pointerdown', dismiss, true);
      unregister();
    };
  }, [ctxMenu, ctx]);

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
    const file = api?.getFileStatus(inspectedRel);
    if (!file || file.materials.length === 0) {
      return null;
    }
    return new Set(file.materials);
  }, [api, inspectedRel, snapshot]);

  const {
    columns,
    rows: materialRows,
    visibleFiles: shownFiles,
  } = useMemo(() => {
    if (!snapshot || displayMode !== 'tracks') {
      return { columns: [], rows: [], visibleFiles: [] as TrackStageFile[] };
    }
    const needle = query.trim().toLowerCase();
    const cols = buildStageTrackColumns(snapshot, foldMode, expanded, separate);
    const buckets = new Map<string, TrackStageFile[][]>();
    const add = (name: string, col: number, file: TrackStageFile) => {
      let row = buckets.get(name);
      if (!row) {
        row = cols.map(() => []);
        buckets.set(name, row);
      }
      row[col]!.push(file);
    };
    const visibleFiles: TrackStageFile[] = [];
    cols.forEach((col, index) => {
      for (const file of col.files) {
        if (
          needle &&
          ![file.name, file.folderRelPath, ...file.materials].some((s) =>
            s.toLowerCase().includes(needle),
          )
        )
          continue;
        visibleFiles.push(file);
        if (!file.materials.length) add('', index, file);
        for (const name of new Set(file.materials)) add(name, index, file);
      }
    });
    const materials = new Map(snapshot.materials.map((m) => [m.name, m]));
    const names = [...new Set([...materials.keys(), ...buckets.keys()])].filter((name) =>
      buckets.has(name),
    );
    const rows = names.map((name) => {
      const mat = materials.get(name);
      const status = !mat
        ? ''
        : mat.needsReview
          ? '需复核'
          : mat.delivered
            ? '已发出'
            : mat.hasOrder
              ? '待发出'
              : mat.hasProduction
                ? '缺下单稿'
                : mat.hasDesign
                  ? '缺制作稿'
                  : '';
      return { name, status, cells: buckets.get(name)! };
    });
    return { columns: cols, rows, visibleFiles };
  }, [snapshot, foldMode, query, expanded, separate, displayMode]);

  // Queue thumbnail requests once per visible file.
  useEffect(() => {
    if (displayMode !== 'tracks' || !snapshot || shownFiles.length === 0) {
      return;
    }
    const batch: ThumbTaskDescriptor[] = [];
    for (const f of shownFiles) {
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
    for (let i = 0; i < batch.length; i += 120) {
      void ctx.bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, { items: batch.slice(i, i + 120) });
    }
  }, [ctx, displayMode, snapshot, shownFiles, thumbMap]);

  if (!api || displayMode !== 'tracks') {
    return null;
  }

  const locateFolderInSpatial = (folderRelPath: string) => {
    if (!snapshot) {
      return;
    }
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
    const isStacked =
      !api.isFoldGroupExpanded(file.relPath) &&
      file.foldedRelPaths.some((rel) => !api.getSeparateMembers().has(rel));
    const isSelected =
      !activeFilterSet &&
      (inspectedRel === file.relPath ||
        (isStacked &&
          inspectedRel &&
          file.foldedRelPaths.includes(inspectedRel) &&
          !api.getSeparateMembers().has(inspectedRel)));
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
      'fl-track-file-card nodrag nopan',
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
        data-canvas-drag-source=""
        data-track-file={file.relPath}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as Element).closest('button,input')) return;
          const entry = snapshot?.files.find((candidate) => candidate.relPath === file.relPath);
          if (!entry || !snapshot) return;
          const item = analyzedFileItem(entry, joinRootRel(snapshot.rootPath, file.relPath));
          if (thumbUrl) {
            item.displayUrl = thumbUrl;
            item.loadedLod = 'lod1';
          }
          ctx.ui.startCanvasFileDrag(e, {
            item,
            onPlaced: () => {
              api.closeVersionPeek();
              api.inspectFile(file.relPath);
            },
          });
        }}
        data-stacked={isStacked ? 'true' : undefined}
        title={`${file.name}\n${file.folderRelPath || '根目录'}\n单击看关联 · 拖到画布创建引用 · 双击打开 · 右键更多操作`}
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
        <div className="fl-track-file-card-front">
          <div className="fl-track-file-thumb">
            {file.needsReview ? (
              <span className="fl-track-badge fl-track-badge--review">复核</span>
            ) : file.delivered ? (
              <span className="fl-track-badge fl-track-badge--delivered">已发</span>
            ) : null}
            {file.foldedCount > 0 ? (
              <button
                type="button"
                className="fl-track-badge fl-track-badge--fold fl-track-badge-btn"
                title={`查看成员 · ${file.groupLabel ?? '相关文件'} ${file.foldedCount + 1}`}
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
                {(file.groupLabel ?? '相关文件') +
                  ' ' +
                  (file.foldedCount + 1) +
                  (isStacked ? '' : ' · 已展开')}
              </button>
            ) : null}
            {isStacked ? (
              <FileCoverFlow
                variant="mini"
                items={[
                  file.relPath,
                  ...file.foldedRelPaths
                    .filter((rel) => !api.getSeparateMembers().has(rel))
                    .slice(0, 4),
                ]}
                cover={(rel) => ({
                  id: rel,
                  name: rel.split('/').pop() ?? rel,
                  url: rel === file.relPath ? thumbUrl : undefined,
                })}
              />
            ) : thumbUrl ? (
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
      onContextMenu={(e) => e.stopPropagation()}
      data-testid="material-track-board"
      aria-label="画布物料看板"
      onClick={() => {
        if (ctxMenu) {
          setCtxMenu(null);
        }
      }}
    >
      <div className="fl-track-toolbar nodrag nopan">
        <div className="fl-track-title">
          物料看板
          <small>
            {materialRows.length} 行 · {shownFiles.length} 个文件
          </small>
        </div>
        {activeMaterialFilter && (
          <button
            type="button"
            className="fl-toolbar-btn is-active"
            onClick={() => api.setActiveMaterialLens(null)}
          >
            清除高亮 ×
          </button>
        )}
        {snapshot && (
          <MaterialDetails key={snapshot.rootPath} api={api} snapshot={snapshot} floating />
        )}
        <div className="fl-track-toolbar-right">
          <input
            type="search"
            className="fl-track-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选文件或物料…"
          />
          {analyzing && <span>分析中…</span>}
          <button
            type="button"
            className="fl-toolbar-btn"
            aria-label="隐藏物料看板"
            onClick={() => tracks.close()}
          >
            ×
          </button>
        </div>
      </div>

      {snapshot?.aliasSuggestions && snapshot.aliasSuggestions.length > 0 ? (
        <div className="fl-track-alias-bar nopan nodrag" data-testid="alias-suggestions-box">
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
            <div
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}
            >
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
          <div
            className="fl-track-matrix"
            style={{
              gridTemplateColumns: '132px repeat(' + columns.length + ', 208px)',
            }}
          >
            <div className="fl-swim-col-header fl-track-corner">物料 / 进度</div>
            {columns.map((col, index) => (
              <header
                key={col.stage}
                className="fl-swim-col-header"
                data-track-stage={col.stage}
                style={{ '--lane-accent': col.accent } as CSSProperties}
              >
                <span className="fl-swim-label">
                  {col.label}
                  {['production', 'order'].includes(col.stage) ? '文件' : ''}
                </span>
                <span className="fl-swim-count">
                  {
                    new Set(materialRows.flatMap((row) => row.cells[index]!.map((f) => f.relPath)))
                      .size
                  }
                </span>
              </header>
            ))}
            {materialRows.map(({ name, status, cells }) => (
              <div key={name} className="fl-material-row" data-track-material={name}>
                <div className="fl-material-name nopan nodrag">
                  {name ? (
                    <button
                      type="button"
                      data-material-chip={name}
                      aria-pressed={activeMaterialFilter === name}
                      onClick={() => api.toggleMaterialLens(name)}
                      title={'高亮目录内关联文件 · ' + name}
                    >
                      {name}
                    </button>
                  ) : (
                    <span>未归类</span>
                  )}
                  {status && <small data-status={status}>{status}</small>}
                </div>
                {cells.map((cell, i) => (
                  <div
                    key={columns[i]!.stage}
                    className="fl-track-cell"
                    style={{ '--lane-accent': columns[i]!.accent } as CSSProperties}
                  >
                    {cell.length ? (
                      cell.map(renderFileCard)
                    ) : (
                      <span className="fl-track-gap">—</span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {!materialRows.length && (
            <div className="fl-track-empty">{query ? '没有匹配的文件' : '暂无可关联的文件'}</div>
          )}
        </div>
      )}

      {ctxMenu
        ? createPortal(
            <div
              className="fl-track-ctx-menu"
              data-testid="track-card-context-menu"
              role="menu"
              style={{
                left: Math.max(
                  8,
                  Math.min(
                    ctxMenu.x,
                    (typeof window !== 'undefined' ? window.innerWidth : 1280) - 210,
                  ),
                ),
                top: Math.max(
                  8,
                  Math.min(
                    ctxMenu.y,
                    (typeof window !== 'undefined' ? window.innerHeight : 720) - 200,
                  ),
                ),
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
                  查看成员 (×{ctxMenu.file.foldedCount + 1})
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
                  }}
                >
                  在空间目录中透镜高亮「{ctxMenu.file.materials[0]}」
                </button>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}
