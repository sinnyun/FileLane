import { ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon, EyeIcon, LayersIcon, NetworkIcon, PlusIcon, UndoIcon, XIcon } from '@shared/icons';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FileCoverFlow } from '@shared/FileCoverFlow';
import type { Context } from 'cordis';
import type { IntelligenceSnapshot, ThumbTaskDescriptor } from '@shared/domain';

type IntelligenceFileEntry = IntelligenceSnapshot['files'][number];
import { IPC_COMMANDS } from '@shared/protocol';
import type { ProjectIntelligenceApi } from '../types';
import type { CanvasFileActions } from './ProjectCanvasLayer';
import './ProjectIntelligence.css';

const POPOVER_WIDTH = 680;
const POPOVER_HEIGHT = 520;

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
  const primaryFolder =
    primaryInfo?.folderRelPath ?? primaryRelPath.split('/').slice(0, -1).join('/');
  const memberFolder = info?.folderRelPath ?? relPath.split('/').slice(0, -1).join('/');
  if (
    isImageExport &&
    primaryExt !== ext &&
    memberFolder.toLowerCase() === primaryFolder.toLowerCase()
  ) {
    return { label: '同名导出', kind: 'export' };
  }
  return { label: '旧版本', kind: 'old' };
}

export interface VersionStackPeekPopoverProps {
  ctx: Context;
  files?: CanvasFileActions;
  dragging?: boolean;
}

export function VersionStackPeekPopover({ ctx, files, dragging }: VersionStackPeekPopoverProps) {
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

  const [thumbMap, setThumbMap] = useState<Map<string, string>>(() => new Map());
  const requestedIdsRef = useRef<Set<string>>(new Set());
  const popover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!target) return;
    const close = (e: PointerEvent) => {
      if (!popover.current?.contains(e.target as Node)) api?.closeVersionPeek();
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [api, target]);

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
          if (item.lodLevel !== 'lod1' || !requestedIdsRef.current.has(item.id)) continue;
          const url = item.cachePath
            ? ctx.bridge.toAssetUrl(item.cachePath, item.cacheVersion ?? item.mtimeMs)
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
    const atlas = snapshot?.folderFolds
      .flatMap((f) => f.atlasGroups)
      .find((a) => a.coverRelPath === target.primaryRelPath);
    const orderedRels = [...new Set([target.primaryRelPath, ...target.memberRelPaths])];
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
      role: atlas
        ? { label: '图集封面', kind: 'latest' }
        : classifyMemberRole(
            target.primaryRelPath,
            target.primaryRelPath,
            primaryInfo,
            primaryInfo,
          ),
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
        role: atlas?.memberRelPaths.includes(rel)
          ? { label: '图集成员', kind: 'export' }
          : classifyMemberRole(rel, target.primaryRelPath, primaryInfo, info),
      };
    });
    if (!atlas) memberRows.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return [primaryRow, ...memberRows];
  }, [snapshot, target]);

  // Only queue the visible covers. Larger stacks load as the user browses.
  const requestCovers = useCallback(
    (visible: readonly (typeof rows)[number][]) => {
      if (!snapshot) return;
      const batch: ThumbTaskDescriptor[] = [];
      for (const row of visible) {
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
      if (batch.length) {
        void ctx.bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, { items: batch });
      }
    },
    [ctx, snapshot, thumbMap],
  );

  if (!api || !target) {
    return null;
  }

  const looseFile = (row: (typeof rows)[number]) => ({
    relPath: row.relPath,
    name: row.name,
    thumbUrl: thumbMap.get(row.id),
    role: row.role.label,
    temporary:true,
    sourceId: target.sourceId,
  });
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const left = Math.max(12, Math.min(target.anchorX + 10, vw - POPOVER_WIDTH - 12));
  const top = Math.max(12, Math.min(target.anchorY - 12, vh - POPOVER_HEIGHT - 12));
  const isExpandedInFolder = api.isFoldGroupExpanded(target.primaryRelPath);

  return (
    <div
      className={dragging ? 'fl-vpeek-backdrop is-dragging' : 'fl-vpeek-backdrop'}
      data-testid="version-stack-peek-backdrop"
      onClick={() => api.closeVersionPeek()}
    >
      <div
        data-canvas-drag-source=""
        ref={popover}
        className="fl-vpeek-popover"
        data-testid="version-stack-peek"
        role="dialog"
        aria-label={`${target.title} 文件组成员`}
        style={{
          left: `min(${left}px, max(12px, 100vw - ${POPOVER_WIDTH + 12}px))`,
          top: `min(${top}px, max(12px, 100vh - ${POPOVER_HEIGHT + 12}px))`,
          width: POPOVER_WIDTH,
        }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="fl-vpeek-header">
          <div className="fl-vpeek-title-group">
            <span className="fl-vpeek-title" title={target.title}><LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              {target.title}
            </span>
            <span className="fl-vpeek-count">
              {rows.length} 个文件 · 拖到画布临时展开 · 双击打开
            </span>
          </div>
          <button
            type="button"
            className="fl-vpeek-close"
            aria-label="关闭成员详情"
            onClick={() => api.closeVersionPeek()}
          >
            <XIcon size={14} />
          </button>
        </div>

        <FileCoverFlow
          key={target.primaryRelPath}
          items={rows}
          onVisible={requestCovers}
          cover={(row) => ({
            id: row.relPath,
            name: row.name,
            format: row.ext,
            url: thumbMap.get(row.id),
            caption: row.name.replace(/\.[^.]+$/, ''),
          })}
          onChoose={(row) => api.inspectFile(row.relPath)}
          onOpen={(row) => void api.openFileInSystemApp(row.relPath)}
          onDragFile={(row, event) => files?.drag(event, looseFile(row))}
          renderDetails={(row) => (
            <div className="fl-vpeek-meta">
              <span className={`fl-vpeek-role fl-vpeek-role--${row.role.kind}`}>
                {row.role.label}
              </span>
              {row.needsReview ? (
                <span className="fl-vpeek-status fl-vpeek-status--review">复核</span>
              ) : row.delivered ? (
                <span className="fl-vpeek-status fl-vpeek-status--delivered">已发</span>
              ) : null}
              <span>{formatTime(row.mtimeMs)}</span> · <span>{formatSize(row.size)}</span>
            </div>
          )}
          renderActions={(row) => {
            const loose = files?.has(row.relPath);
            const separate = api.getSeparateMembers().has(row.relPath);
            return (
              <div className="fl-vpeek-ops">
                {files && (
                  <button
                    type="button"
                    className="fl-toolbar-btn is-active"
                    onClick={() => {
                      if (loose) files.remove(row.relPath);
                      else if (popover.current)
                        files.place(looseFile(row), popover.current.getBoundingClientRect());
                    }}
                  >{loose ? <UndoIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <PlusIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
                    {loose ? '从画布收回' : '放到画布'}
                  </button>
                )}
                {row.relPath !== target.primaryRelPath && (
                  <button
                    type="button"
                    className="fl-toolbar-btn"
                    aria-pressed={separate}
                    title="精简模式下，在原文件夹单独显示此文件"
                    onClick={() => api.toggleSeparateMember(row.relPath)}
                  >{separate ? <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <EyeIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
                    {separate ? '跟随折叠' : '单独显示'}
                  </button>
                )}
                <button
                  type="button"
                  className="fl-toolbar-btn"
                  onClick={() => void api.openFileInSystemApp(row.relPath)}
                ><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  打开
                </button>
                <button
                  type="button"
                  className="fl-toolbar-btn"
                  onClick={() => {
                    api.inspectFile(row.relPath);
                    openBottomLineageIfAvailable(ctx);
                  }}
                ><NetworkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  查看上下游
                </button>
                <button
                  type="button"
                  className="fl-toolbar-btn"
                  onClick={() => {
                    api.closeVersionPeek();
                    api.openDeliveryModal([row.relPath], row.name);
                  }}
                ><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  发出
                </button>
              </div>
            );
          }}
        />

        <div className="fl-vpeek-footer">
          <span>{api.getFoldMode() ? '精简模式' : '全部文件模式'}</span>
          {api.getFoldMode() && api.canFoldGroup(target.primaryRelPath) && <button type="button" className="fl-toolbar-btn"
            onClick={() => api.toggleFoldGroup(target.primaryRelPath)}>{isExpandedInFolder ? <ChevronUpIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <ChevronDownIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}
            {isExpandedInFolder ? '收起此组' : '展开此组'}
          </button>}
        </div>
      </div>
    </div>
  );
}
