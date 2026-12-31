import { ArchiveIcon, ExternalLinkIcon, FileIcon, FolderIcon, FolderOpenIcon, ImageIcon, SearchIcon, XIcon } from '@shared/icons';
import { searchLimit } from '@core/services/filePreferences';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { IndexedEntrySummary } from '@shared/domain';
import { getPhotoWallController } from '../logic/controller';
import { entryToCanvasItem } from '../logic/layout';

const SEARCH_DEBOUNCE_MS = 80;


export function OmniSearchModal({ ctx }: { ctx: Context }) {
  const [limitValue] = searchLimit.useValue();
  const limit = Number(limitValue);
  const subscribeController = useCallback(
    (onStoreChange: () => void) => {
      const activeController = getPhotoWallController(ctx);
      return activeController ? activeController.subscribe(onStoreChange) : () => {};
    },
    [ctx],
  );
  const open = useSyncExternalStore(
    subscribeController,
    () => getPhotoWallController(ctx)?.isSearchOpen() ?? false,
    () => false,
  );
  const windows = ctx.bridge.isTauri() && navigator.userAgent.includes('Windows');
  const [scope, setScope] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [result, setResult] = useState<{
    query: string;
    scope: string | null;
    entries: IndexedEntrySummary[];
    matched?: number;
    totalIndexed?: number;
    elapsedMs?: number;
    fallback?: boolean;
    hasMore?: boolean;
    error?: string;
  } | null>(null);
  const current = result?.query === query && result.scope === scope ? result : null;
  const loading = !current && (!scope || !!query.trim());
  const {
    entries = [],
    error,
    fallback,
    matched = 0,
    totalIndexed = 0,
    elapsedMs = 0,
    hasMore,
  } = current ?? {};
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pickScope = async () => {
    try {
      const { path } = await ctx.bridge.invoke('host:pick-directory', {
        title: '选择 Windows Search 搜索目录',
      });
      if (path) setScope(path);
      inputRef.current?.focus();
    } catch (err) {
      ctx.ui.pushToast(String(err), 'error', 3200);
    }
  };

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || (scope && !query.trim())) return;
    let active = true;
    const timer = setTimeout(
      async () => {
        try {
          const response = scope
            ? await ctx.bridge.invoke('fs:windows-search', {
                rootPath: scope,
                query,
                limit,
              })
            : await ctx.bridge.invoke('fs:query-index', { query, limit });
          if (active) setResult({ query, scope, ...response });
        } catch (err) {
          if (active)
            setResult({
              query,
              scope,
              entries: [],
              error: err instanceof Error ? err.message : String(err),
            });
        }
      },
      scope ? 250 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [ctx, open, query, scope, limit]);

  const closeModal = useCallback(() => {
    getPhotoWallController(ctx)?.setSearchOpen(false);
  }, [ctx]);

  const browseParent = useCallback(
    (entry: IndexedEntrySummary) => {
      const normalized = entry.path.replace(/\\/g, '/').replace(/\/+$/, '');
      const idx = normalized.lastIndexOf('/');
      const parent = idx > 0 ? normalized.slice(0, idx) : entry.path;
      ctx.emit('nav:open-browse', { path: parent, newTab: true });
      closeModal();
    },
    [ctx, closeModal],
  );

  const openEntryDefault = useCallback(
    (entry: IndexedEntrySummary) => {
      void ctx.bridge.invoke('fs:open-entry', { path: entry.path }).catch(() => {});
      closeModal();
    },
    [ctx, closeModal],
  );

  const clampedActive = entries.length > 0 ? Math.min(activeIndex, entries.length - 1) : 0;

  useEffect(() => {
    const btn = listRef.current?.querySelector<HTMLElement>(`[data-omni-idx="${clampedActive}"]`);
    btn?.scrollIntoView?.({ block: 'nearest' });
  }, [clampedActive]);

  const focusEntry = useCallback(
    (entry: IndexedEntrySummary) => {
      const state = ctx.canvasState.getState();
      let item = state.items.get(entry.id);
      if (!item) {
        item = entryToCanvasItem(entry, state.items.size);
        ctx.canvasState.enqueueUpserts([item]);
        ctx.canvasState.flush();
      }
      ctx.canvasState.setSelection([item.id], false);

      const { viewport } = ctx.canvasState.getState();
      const centerX = item.position.x + item.size.width / 2;
      const centerY = item.position.y + item.size.height / 2;
      const nextX = viewport.width / 2 - centerX * viewport.zoom;
      const nextY = viewport.height / 2 - centerY * viewport.zoom;
      const halfW = viewport.width / (2 * viewport.zoom);
      const halfH = viewport.height / (2 * viewport.zoom);

      ctx.canvasState.setViewport({
        ...viewport,
        x: nextX,
        y: nextY,
        bounds: {
          minX: centerX - halfW,
          minY: centerY - halfH,
          maxX: centerX + halfW,
          maxY: centerY + halfH,
        },
      });

      closeModal();
    },
    [closeModal, ctx],
  );

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全局搜索"
      onClick={closeModal}
      className="fixed inset-0 z-1000 flex items-start justify-center bg-background/60 pt-[12vh] backdrop-blur-sm"
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
        }}
        className="flex max-h-[70vh] w-[min(640px,92vw)] flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-3">
          <SearchIcon size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeModal();
              } else if (e.key === 'ArrowDown' && entries.length > 0) {
                e.preventDefault();
                setActiveIndex((prev) => (prev + 1) % entries.length);
              } else if (e.key === 'ArrowUp' && entries.length > 0) {
                e.preventDefault();
                setActiveIndex((prev) => (prev - 1 + entries.length) % entries.length);
              } else if (e.key === 'Enter' && entries.length > 0) {
                const picked = entries[clampedActive] ?? entries[0];
                if (picked) {
                  e.preventDefault();
                  if (e.altKey) browseParent(picked);
                  else if (e.ctrlKey || e.metaKey) openEntryDefault(picked);
                  else focusEntry(picked);
                }
              }
            }}
            placeholder={
              scope
                ? '搜索文件名或内容，支持 kind:picture、size:>10MB'
                : windows
                  ? '搜索已索引文件，支持 *.png、ext:psd'
                  : '搜索已索引的文件、图片、压缩包…'
            }
            className="flex-1 border-0 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            onClick={closeModal}
            aria-label="关闭全局搜索"
            title="关闭 (Esc)"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <XIcon size={14} aria-hidden="true" />
          </button>
        </div>

        {windows && (
          <div className="flex items-center gap-2 border-b border-border/60 px-3.5 py-2 text-xs">
            <button
              type="button"
              aria-pressed={!scope}
              onClick={() => setScope(null)}
              className="cursor-pointer rounded px-2 py-1 hover:bg-accent aria-pressed:bg-accent"
            ><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              FileLane 索引
            </button>
            <button
              type="button"
              aria-pressed={!!scope}
              onClick={() => void pickScope()}
              className="cursor-pointer rounded px-2 py-1 hover:bg-accent aria-pressed:bg-accent"
            ><FolderOpenIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              Windows Search · 选择目录
            </button>
            {scope && (
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={scope}>
                {scope}
              </span>
            )}
          </div>
        )}
        {fallback && (
          <div role="status" className="px-3.5 pt-2 text-xs text-muted-foreground">
            系统索引不可用，已改用此目录的 FileLane 文件名索引。内容和系统筛选条件无法使用。
          </div>
        )}
        <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-1.5 text-xs text-muted-foreground">
          <span>
            {scope
              ? `显示 ${entries.length} 项${hasMore ? '，请缩小搜索范围' : ''}`
              : `匹配 ${matched.toLocaleString()} / 共 ${totalIndexed.toLocaleString()} 项`}
          </span>
          <span>
            {loading ? '搜索中…' : elapsedMs < 0.1 ? '< 0.1 ms' : `${elapsedMs.toFixed(1)} ms`}
          </span>
        </div>

        <div ref={listRef} className="flex-1 overflow-y-auto p-1.5">
          {error ? (
            <div className="p-3.5 text-[13px] text-destructive">{error}</div>
          ) : entries.length === 0 ? (
            <div className="p-5 text-center text-[13px] text-muted-foreground">
              {loading
                ? '正在查询索引…'
                : scope && !query.trim()
                  ? '输入关键词以搜索所选目录及其子目录。'
                  : '未找到匹配的条目。'}
            </div>
          ) : (
            entries.map((entry, idx) => (
              <div
                key={entry.id}
                data-omni-idx={idx}
                className={[
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 transition-colors hover:bg-accent',
                  idx === clampedActive ? 'bg-primary/12 ring-1 ring-primary/30' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <button
                  type="button"
                  onClick={() => focusEntry(entry)}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 border-0 bg-transparent p-0 text-left text-foreground"
                >
                  <span className="text-[13px] font-medium">{entry.kind === 'folder' ? <FolderIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : entry.kind === 'image' ? <ImageIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : entry.kind === 'archive' ? <ArchiveIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" /> : <FileIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />}{entry.name}</span>
                  <span className="max-w-full truncate text-[11px] text-muted-foreground">
                    {windows ? entry.path.replaceAll('/', '\\') : entry.path}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => browseParent(entry)}
                  title="在浏览中定位所在目录 (Alt+Enter)"
                  className="cursor-pointer rounded border border-border bg-transparent px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                ><SearchIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  浏览定位
                </button>
                <button
                  type="button"
                  onClick={() => openEntryDefault(entry)}
                  title="默认程序打开 (Ctrl+Enter)"
                  className="cursor-pointer rounded border border-border bg-transparent px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                ><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                  打开
                </button>
              </div>
            ))
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/40 px-3.5 py-1.5 text-[11px] text-muted-foreground">
          <span>↑↓ 选择 · Enter 定位 · Alt+Enter 在浏览中打开 · Ctrl+Enter 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
