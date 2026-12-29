import { ArrowLeftIcon, FolderOpenIcon, LayersIcon, XIcon, PanelRightCloseIcon, PanelRightIcon, FolderIcon, RotateCwIcon, LinkIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useCallback, useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore } from 'react';
import { FileCoverFlow } from '@shared/FileCoverFlow';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import { getFormatBadge, indexedEntryToPreviewItem, parseVersionEntries, versionFile } from './nodes/helpers';
import { NodeKindIcon } from './nodes/BaseCanvasNode';
import { VirtualScrollGrid } from '@shared/VirtualScrollGrid';
import type { FolderChildrenPage, QuickPeekMode } from '../types/workspaceActions';

export interface QuickPeekPopoverProps {
  docked?:boolean;
  onDockChange?:(value:boolean)=>void;
  item: CanvasItem;
  mode: QuickPeekMode;
  anchorX: number;
  anchorY: number;
  childrenItems: CanvasItem[];
  listFolderChildren?: (
    parentPath: string,
    offset?: number,
    limit?: number,
  ) => Promise<FolderChildrenPage>;
  requestFolderThumbnails?: (entries: readonly IndexedEntrySummary[]) => void;
  getLazyThumbMap?: () => ReadonlyMap<string, string>;
  subscribeLazyThumbs?: (listener: () => void) => () => void;
  onClose: () => void;
  onModeChange: (mode: QuickPeekMode) => void;
  onSelectVersion: (itemId: string, versionId: string) => void;
  onFileMenu?: import('../types/workspaceActions').WorkspaceActions['openFolderMenu'];
  onDragFile?: import('../types/workspaceActions').WorkspaceActions['startChildDrag'];
  onPinRef: (sourceFolderId: string, child: CanvasItem) => void;
  onOpenLightbox: (child: CanvasItem) => void;
}

const POPOVER_WIDTH = 320;
const POPOVER_HEIGHT = 380;
const LAZY_PAGE_SIZE = 60;
const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();

function leafName(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  return clean.split(/[\\/]/).filter(Boolean).pop() || clean;
}

/**
 * Unified Lattice QuickPeekPopover:
 * - Virtualized folder browser with lazy level-by-level loading and subfolder drill-down
 * - Switches between `folder` (速览) and `version` (版本封面) modes in a single component
 * - Clamps position inside the viewport
 */
export function QuickPeekPopover({
  docked=false,onDockChange,
  item,
  mode,
  anchorX,
  anchorY,
  childrenItems,
  listFolderChildren,
  requestFolderThumbnails,
  getLazyThumbMap,
  subscribeLazyThumbs,
  onClose,
  onModeChange,
  onSelectVersion,
  onDragFile,
  onFileMenu,
  onPinRef,
  onOpenLightbox,
}: QuickPeekPopoverProps) {
  const [closing, setClosing] = useState(false);
  const isLazy = item.metadata.lazyDirectory === true && Boolean(item.sourcePath) && Boolean(listFolderChildren);
  const rootKey = `${item.id}::${item.sourcePath ?? ''}`;
  const [pathState, setPathState] = useState<{ rootKey: string; stack: string[] }>({
    rootKey,
    stack: [],
  });
  const pathStack = useMemo(
    () => (pathState.rootKey === rootKey ? pathState.stack : []),
    [pathState.rootKey, pathState.stack, rootKey],
  );
  const activePath =
    isLazy && pathStack.length > 0 ? pathStack[pathStack.length - 1]! : item.sourcePath ?? '';

  const requestKey = isLazy && mode === 'folder' && activePath ? activePath : '';
  const [lazyState, setLazyState] = useState<{
    requestKey: string;
    entries: IndexedEntrySummary[];
    total: number;
    failure?:string;
  }>({
    requestKey: '',
    entries: [],
    total: 0,
  });
  const [retry,setRetry]=useState(0);
  const pageRequest=useMemo(()=>({path:requestKey,attempt:retry,revision:item.metadata.scanRevision}),[requestKey,retry,item.metadata.scanRevision]);
  const [selectedPath,setSelectedPath]=useState<string|null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const firstPage=useEffectEvent((path:string)=>listFolderChildren!(path,0,LAZY_PAGE_SIZE));

  const handleClose = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 140);
  }, [onClose]);

  useEffect(() => {
    const path=pageRequest.path;
    if (!path) {
      return;
    }
    let cancelled = false;
    void firstPage(path)
      .then((page) => {
        if (cancelled) {
          return;
        }
        setLazyState((prev) => ({
          requestKey: path,
          entries: page.entries,
          total: page.totalCount,
          ...(prev.requestKey === path ? {} : {}),
        }));
      })
      .catch(() => {
        if (!cancelled) {
          setLazyState({ requestKey:path, entries: [], total: 0, failure:'目录读取失败，请检查访问权限。' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pageRequest]);

  const lazyMatched = Boolean(requestKey) && lazyState.requestKey === requestKey;
  const lazyEntries = useMemo(
    () => (lazyMatched ? lazyState.entries : []),
    [lazyMatched, lazyState.entries],
  );
  const lazyTotal = lazyMatched ? lazyState.total : 0;
  const isInitialLoading = Boolean(requestKey) && !lazyMatched;

  const loadMore = useCallback(() => {
    if (!requestKey || !listFolderChildren || loadingMore || !lazyMatched || lazyEntries.length >= lazyTotal) {
      return;
    }
    setLoadingMore(true);
    void listFolderChildren(requestKey, lazyEntries.length, LAZY_PAGE_SIZE)
      .then((page) => {
        setLazyState((prev) => {
          if (prev.requestKey !== requestKey) {
            return prev;
          }
          const seen = new Set(prev.entries.map((e) => e.id));
          const appended = page.entries.filter((e) => !seen.has(e.id));
          return {
            requestKey,
            entries: appended.length > 0 ? [...prev.entries, ...appended] : prev.entries,
            total: page.totalCount,
          };
        });
        setLoadingMore(false);
      })
      .catch(() => {
        setLazyState(prev=>prev.requestKey===requestKey?{...prev,failure:'下一页读取失败。'}:prev);
        setLoadingMore(false);
      });
  }, [lazyEntries.length, lazyMatched, lazyTotal, listFolderChildren, loadingMore, requestKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKey,true);
    return () => window.removeEventListener('keydown', onKey,true);
  }, [handleClose]);

  const lazyThumbMap = useSyncExternalStore(
    (listener) => (subscribeLazyThumbs ? subscribeLazyThumbs(listener) : () => {}),
    () => (getLazyThumbMap ? getLazyThumbMap() : EMPTY_THUMB_MAP),
    () => EMPTY_THUMB_MAP,
  );

  const effectiveItems = useMemo<CanvasItem[]>(() => {
    if (!isLazy) {
      return childrenItems.map((child) => {
        if (child.kind === 'image' && !child.displayUrl) {
          const cached = lazyThumbMap.get(child.id);
          if (cached) {
            return { ...child, displayUrl: cached, loadedLod: 'lod1' as const };
          }
        }
        return child;
      });
    }
    return lazyEntries.map((entry) =>
      indexedEntryToPreviewItem(entry, item.id, lazyThumbMap.get(entry.id) ?? null),
    );
  }, [childrenItems, isLazy, item.id, lazyEntries, lazyThumbMap]);

  const lazyEntryById = useMemo(() => {
    const map = new Map<string, IndexedEntrySummary>();
    for (const entry of lazyEntries) {
      map.set(entry.id, entry);
    }
    return map;
  }, [lazyEntries]);

  const handleVisibleChange = useCallback(
    (visible: readonly CanvasItem[]) => {
      if (!requestFolderThumbnails) {
        return;
      }
      const imgEntries: IndexedEntrySummary[] = [];
      for (const child of visible) {
        if (child.kind === 'image' && !child.displayUrl) {
          const entry = lazyEntryById.get(child.id);
          if (entry) {
            imgEntries.push(entry);
          } else if (child.sourcePath) {
            imgEntries.push({
              id: child.id,
              name: child.title,
              path: child.sourcePath,
              kind: child.kind,
              size: typeof child.metadata.size === 'number' ? child.metadata.size : 0,
              mtimeMs: typeof child.metadata.mtimeMs === 'number' ? child.metadata.mtimeMs : 0,
              mimeType: child.mimeType,
            });
          }
        }
      }
      if (imgEntries.length > 0) {
        requestFolderThumbnails(imgEntries);
      }
    },
    [lazyEntryById, requestFolderThumbnails],
  );


  const panelWidth = mode === 'version' ? 620 : POPOVER_WIDTH;
  const panelHeight = mode === 'version' ? 510 : POPOVER_HEIGHT;
  const left =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(anchorX, window.innerWidth - panelWidth - 12))
      : anchorX;
  const top =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(anchorY, window.innerHeight - panelHeight - 12))
      : anchorY;

  const versions = parseVersionEntries(item);
  const activeVersionId =
    typeof item.metadata.activeVersionId === 'string'
      ? item.metadata.activeVersionId
      : versions[0]?.id;

  return (
    <div
      data-canvas-drag-source=""
      className={closing ? 'fl-rf-quickpeek is-closing' : 'fl-rf-quickpeek'}
      style={{
        left: docked ? undefined : left,
        right: docked ? 12 : undefined,
        top: docked ? 60 : top,
        width: panelWidth,
        maxWidth: 'calc(100vw - 24px)',
        maxHeight: `min(${panelHeight}px, calc(100vh - 24px))`,
      }}
      role="dialog"
      aria-label="悬浮速览面板"
      data-testid="quick-peek-popover"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="fl-rf-quickpeek-header">
        <div className="fl-rf-quickpeek-title">
          {mode === 'folder' ? <FolderOpenIcon size={14} /> : <LayersIcon size={14} />}
          <span className="truncate">
            {pathStack.length > 0 ? leafName(activePath) : item.title}
          </span>
          {mode === 'folder' ? (
            <span className="fl-rf-folder-count">
              {isLazy ? lazyTotal : effectiveItems.length}
            </span>
          ) : null}
        </div>
        {mode === 'folder' && onDockChange && <button type="button" className="fl-rf-folder-mode-pill" onClick={() => onDockChange?.(!docked)}>{docked ? <PanelRightCloseIcon size={13} aria-hidden="true" />: <PanelRightIcon size={13} aria-hidden="true" />}{docked ? '浮窗' : '固定到右侧'}</button>}
        <button
          type="button"
          className="fl-rf-icon-btn"
          aria-label="收起悬浮面板"
          onClick={handleClose}
        >
          <XIcon size={13} />
        </button>
      </div>

      {item.kind === 'folder' && versions.length > 0 && <div className="fl-rf-quickpeek-tabs"  role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'folder'}
          className={mode === 'folder' ? 'fl-rf-qp-tab is-active' : 'fl-rf-qp-tab'}
          onClick={() => onModeChange('folder')}
        >
          <FolderIcon size={13} aria-hidden="true" />文件夹
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'version'}
          className={mode === 'version' ? 'fl-rf-qp-tab is-active' : 'fl-rf-qp-tab'}
          onClick={() => onModeChange('version')}
        >
          <LayersIcon size={13} aria-hidden="true" />版本封面
        </button>
      </div>}

      {mode === 'folder' ? (
        <div className="fl-rf-quickpeek-body fl-rf-quickpeek-body--virtual">
          {pathStack.length > 0 ? (
            <div className="fl-rf-folder-breadcrumb">
              <button
                type="button"
                className="fl-rf-folder-mode-pill"
                onClick={() =>
                  setPathState((prev) => ({
                    rootKey,
                    stack: prev.rootKey === rootKey ? prev.stack.slice(0, -1) : [],
                  }))
                }
              >
                <ArrowLeftIcon size={14} /> 上级
              </button>
              <span className="truncate">{pathStack.map(leafName).join(' / ')}</span>
            </div>
          ) : null}

          {lazyMatched && lazyState.failure && <div role="alert">{lazyState.failure}
            <button type="button" onClick={()=>{
              if(lazyEntries.length)loadMore();
              else {setLazyState({requestKey:'',entries:[],total:0});setRetry(n=>n+1);}
            }}><RotateCwIcon size={13} aria-hidden="true" />重试</button>
          </div>}
          {effectiveItems.length === 0 && lazyMatched && lazyState.failure ? null : effectiveItems.length === 0 ? (
            <div className="fl-rf-quickpeek-empty">
              {isInitialLoading || loadingMore ? '正在读取目录…' : '当前项目暂无子文件'}
            </div>
          ) : (
            <VirtualScrollGrid
              items={effectiveItems}
              columns={2}
              rowHeight={96}
              gap={6}
              className="fl-rf-quickpeek-virtual"
              getKey={(child) => child.id}
              onVisibleItemsChange={handleVisibleChange}
              onEndReached={lazyState.failure ? undefined : loadMore}
              renderItem={(child) => {
                const badge = getFormatBadge(child);
                const isSubFolder = (child.kind === 'folder' || child.kind === 'group') && Boolean(child.sourcePath);
                return (
                  <div
                    className="fl-rf-quickpeek-img-card"
                    onContextMenu={e=>onFileMenu?.(item.id,activePath,[child],e)}
                    style={selectedPath && selectedPath===child.sourcePath?{outline:'2px solid var(--primary, #5794ed)',outlineOffset:-2}:undefined}
                    title={
                      isSubFolder
                        ? `点击进入「${child.title}」`
                        : `${child.title}（点击放大，拖到画布创建引用）`
                    }
                    onPointerDown={(event) => {
                      if (!(event.target as Element).closest('button')) onDragFile?.(item.id, child, event);
                    }}
                    onClick={() => {
                      if (isSubFolder && isLazy && child.sourcePath) {
                        const nextPath = child.sourcePath;
                        setPathState((prev) => ({
                          rootKey,
                          stack: prev.rootKey === rootKey ? [...prev.stack, nextPath] : [nextPath],
                        }));
                      } else {
                        setSelectedPath(child.sourcePath);
                        onOpenLightbox(child);
                      }
                    }}
                  >
                    {child.kind === 'image' && child.displayUrl ? (
                      <img
                        src={child.displayUrl}
                        alt={child.title}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                      />
                    ) : (
                      <div className="fl-rf-quickpeek-img-ph">
                        <NodeKindIcon kind={child.kind} size={18} />
                        {badge ? (
                          <span
                            className="fl-rf-folder-tile-badge"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {badge.label}
                          </span>
                        ) : null}
                      </div>
                    )}
                    <button
                      type="button"
                      className="fl-rf-quickpeek-pin"
                      title="作为独立引用卡钉到画布（保留原文件）"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPinRef(item.id, child);
                      }}
                    >
                      <LinkIcon size={11} aria-hidden="true" />+引用
                    </button>
                    <MiddleEllipsis className="fl-rf-quickpeek-img-name" text={child.title}/>
                  </div>
                );
              }}
            />
          )}
        </div>
      ) : (
        <div className="fl-rf-quickpeek-body">
          {versions.length === 0 ? (
            <div className="fl-rf-quickpeek-empty">该节点尚未记录多版本历史</div>
          ) : (
            <FileCoverFlow
              items={versions}
              onContextMenu={(version,event)=>onFileMenu?.(item.id,activePath,[versionFile(item,version)],event)}
              onDragFile={(version, event) => onDragFile?.(item.id, versionFile(item, version), event)}
              selectedId={activeVersionId}
              cover={(v) => ({ id: v.id, name: v.label, format: v.ext, color: v.color, url: v.url })}
              onChoose={(v) => {
                if (v.id !== activeVersionId) onSelectVersion(item.id, v.id);
              }}
              renderDetails={(v) => <span>{v.timestamp} · 当前封面</span>}
            />
          )}
        </div>
      )}
    </div>
  );
}
