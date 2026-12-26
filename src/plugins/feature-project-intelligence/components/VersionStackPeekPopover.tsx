import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { IntelligenceSnapshot, ThumbTaskDescriptor } from '@shared/domain';

type IntelligenceFileEntry = IntelligenceSnapshot['files'][number];
import { IPC_COMMANDS } from '@shared/protocol';
import type { ProjectIntelligenceApi } from '../types';
import './MaterialTrackBoard.css';

const POPOVER_WIDTH = 344;
const POPOVER_HEIGHT = 420;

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

function joinRootRel(rootPath: string, relPath: string): string {
  const sep = rootPath.includes('\\') && !rootPath.startsWith('/') ? '\\' : '/';
  const root = rootPath.replace(/[\\/]+$/, '');
  const rel = relPath.replace(/[\\/]+/g, sep);
  return `${root}${sep}${rel}`;
}

function leafName(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/');
  return clean.split('/').pop() || clean;
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '—';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatTime(mtimeMs: number): string {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
    return '—';
  }
  const d = new Date(mtimeMs);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function openBottomLineageIfAvailable(ctx: Context): void {
  try {
    const panel = ctx.get('lineagePanel') as { setOpen?: (open: boolean) => void } | undefined;
    panel?.setOpen?.(true);
  } catch {
    // lineage plugin optional
  }
}

function classifyMemberRole(
  relPath: string,
  primaryRelPath: string,
  primaryInfo: IntelligenceFileEntry | undefined,
  info: IntelligenceFileEntry | undefined,
): { label: string; kind: 'latest' | 'backup' | 'export' | 'old' } {
  if (relPath === primaryRelPath) {
    return { label: '当前最新', kind: 'latest' };
  }
  const name = info?.name ?? leafName(relPath);
  if (info?.isBackup || /^backup_of_/i.test(name) || /\.bak$/i.test(name)) {
    return { label: '自动备份', kind: 'backup' };
  }
  const ext = (info?.ext ?? extOf(name)).toLowerCase();
  const isImageExport = ['png', 'jpg', 'jpeg', 'tif', 'tiff', 'webp'].includes(ext);
  const primaryExt = (primaryInfo?.ext ?? extOf(leafName(primaryRelPath))).toLowerCase();
  const primaryFolder = primaryInfo?.folderRelPath ?? primaryRelPath.split('/').slice(0, -1).join('/');
  const memberFolder = info?.folderRelPath ?? relPath.split('/').slice(0, -1).join('/');
  if (isImageExport && primaryExt !== ext && memberFolder.toLowerCase() === primaryFolder.toLowerCase()) {
    return { label: '同名导出', kind: 'export' };
  }
  return { label: '旧版本', kind: 'old' };
}

export interface VersionStackPeekPopoverProps {
  ctx: Context;
}

export function VersionStackPeekPopover({ ctx }: VersionStackPeekPopoverProps) {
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

  const target = api?.getVersionPeekTarget() ?? null;
  const snapshot = api?.getSnapshot() ?? null;
  const inspectedRel = api?.getInspectedFileRelPath() ?? null;

  const [thumbMap, setThumbMap] = useState<Map<string, string>>(() => new Map());
  const requestedIdsRef = useRef<Set<string>>(new Set());

  // Listen for lazily generated thumbnails.
  useEffect(() => {
    if (!target) {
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
  }, [ctx, target]);

  const rows = useMemo(() => {
    if (!target) {
      return [];
    }
    const fileByRel = new Map((snapshot?.files ?? []).map((f) => [f.relPath, f]));
    const primaryInfo = fileByRel.get(target.primaryRelPath);
    const orderedRels: string[] = [target.primaryRelPath];
    for (const rel of target.memberRelPaths) {
      if (rel !== target.primaryRelPath && !orderedRels.includes(rel)) {
        orderedRels.push(rel);
      }
    }
    const primaryRow = {
      relPath: target.primaryRelPath,
      info: primaryInfo,
      id: primaryInfo?.id ?? `vpeek:${target.primaryRelPath}`,
      name: primaryInfo?.name ?? leafName(target.primaryRelPath),
      ext: (primaryInfo?.ext ?? extOf(leafName(target.primaryRelPath))).toLowerCase(),
      mtimeMs: primaryInfo?.mtimeMs ?? 0,
      size: primaryInfo?.size ?? 0,
      delivered: primaryInfo?.delivered ?? false,
      needsReview: primaryInfo?.needsReview ?? false,
      isPackage: primaryInfo?.isPackage ?? false,
      role: classifyMemberRole(target.primaryRelPath, target.primaryRelPath, primaryInfo, primaryInfo),
    };
    const memberRows = orderedRels.slice(1).map((rel) => {
      const info = fileByRel.get(rel);
      const name = info?.name ?? leafName(rel);
      return {
        relPath: rel,
        info,
        id: info?.id ?? `vpeek:${rel}`,
        name,
        ext: (info?.ext ?? extOf(name)).toLowerCase(),
        mtimeMs: info?.mtimeMs ?? 0,
        size: info?.size ?? 0,
        delivered: info?.delivered ?? false,
        needsReview: info?.needsReview ?? false,
        isPackage: info?.isPackage ?? false,
        role: classifyMemberRole(rel, target.primaryRelPath, primaryInfo, info),
      };
    });
    memberRows.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return [primaryRow, ...memberRows];
  }, [snapshot, target]);

  // Queue thumbnail requests for visible stack members.
  useEffect(() => {
    if (!target || !snapshot || rows.length === 0) {
      return;
    }
    const batch: ThumbTaskDescriptor[] = [];
    for (const row of rows) {
      if (row.isPackage || requestedIdsRef.current.has(row.id) || thumbMap.has(row.id)) {
        continue;
      }
      requestedIdsRef.current.add(row.id);
      batch.push({
        id: row.id,
        sourcePath: joinRootRel(snapshot.rootPath, row.relPath),
        archiveSource: null,
        mtimeMs: row.mtimeMs,
        targetLod: 'lod1',
      });
    }
    if (batch.length > 0) {
      void ctx.bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, { items: batch.slice(0, 40) });
    }
  }, [ctx, rows, snapshot, target, thumbMap]);

  if (!api || !target) {
    return null;
  }

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const left = Math.max(12, Math.min(target.anchorX + 10, vw - POPOVER_WIDTH - 12));
  const top = Math.max(12, Math.min(target.anchorY - 12, vh - POPOVER_HEIGHT - 12));
  const isExpandedInFolder = api.isFoldGroupExpanded(target.primaryRelPath);

  return (
    <div
      className="fl-vpeek-backdrop"
      data-testid="version-stack-peek-backdrop"
      onClick={() => api.closeVersionPeek()}
    >
      <div
        className="fl-vpeek-popover"
        data-testid="version-stack-peek"
        role="dialog"
        aria-label={`${target.title} 版本速览`}
        style={{ left: `${left}px`, top: `${top}px`, width: `${POPOVER_WIDTH}px` }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="fl-vpeek-header">
          <div className="fl-vpeek-title-group">
            <span className="fl-vpeek-title" title={target.title}>
              {target.title}
            </span>
            <span className="fl-vpeek-count">{rows.length} 个版本/关联</span>
          </div>
          <button
            type="button"
            className="fl-vpeek-close"
            aria-label="关闭版本速览"
            onClick={() => api.closeVersionPeek()}
          >
            ×
          </button>
        </div>

        <div className="fl-vpeek-list">
          {rows.map((row) => {
            const thumbUrl = thumbMap.get(row.id);
            const badgeColor = EXT_COLORS[row.ext] ?? '#475569';
            const isSelected = inspectedRel === row.relPath;
            return (
              <div
                key={row.relPath}
                className={isSelected ? 'fl-vpeek-row is-selected' : 'fl-vpeek-row'}
                data-vpeek-file={row.relPath}
                title="单击在下方查看演化链 · 双击用系统软件打开"
                onClick={() => {
                  api.inspectFile(row.relPath);
                  openBottomLineageIfAvailable(ctx);
                }}
                onDoubleClick={() => {
                  void api.openFileInSystemApp(row.relPath);
                }}
              >
                <div className="fl-vpeek-thumb">
                  {thumbUrl ? (
                    <img src={thumbUrl} alt={row.name} loading="lazy" draggable={false} />
                  ) : (
                    <span className="fl-track-file-ext" style={{ background: badgeColor }}>
                      {(row.ext || 'FILE').toUpperCase()}
                    </span>
                  )}
                </div>
                <div className="fl-vpeek-info">
                  <div className="fl-vpeek-name" title={row.name}>
                    {row.name}
                  </div>
                  <div className="fl-vpeek-badges">
                    <span className={`fl-vpeek-role fl-vpeek-role--${row.role.kind}`}>
                      {row.role.label}
                    </span>
                    {row.needsReview ? (
                      <span className="fl-vpeek-status fl-vpeek-status--review">复核</span>
                    ) : row.delivered ? (
                      <span className="fl-vpeek-status fl-vpeek-status--delivered">已发</span>
                    ) : null}
                  </div>
                  <div className="fl-vpeek-meta">
                    <span>{formatTime(row.mtimeMs)}</span>
                    <span>·</span>
                    <span>{formatSize(row.size)}</span>
                  </div>
                </div>
                <div className="fl-vpeek-ops">
                  <button
                    type="button"
                    className="fl-track-mini-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      void api.openFileInSystemApp(row.relPath);
                    }}
                  >
                    打开
                  </button>
                  <button
                    type="button"
                    className="fl-track-mini-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      api.openDeliveryModal([row.relPath], row.name);
                    }}
                  >
                    发出
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="fl-vpeek-footer">
          <button
            type="button"
            className="fl-toolbar-btn"
            onClick={() => {
              api.toggleFoldGroup(target.primaryRelPath);
            }}
          >
            {isExpandedInFolder ? '在目录中收起全部' : '在目录中展开全部'}
          </button>
        </div>
      </div>
    </div>
  );
}
