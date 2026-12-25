import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { IndexedEntrySummary } from '@shared/domain';
import { getPhotoWallController } from '../logic/controller';
import { entryToCanvasItem } from '../logic/layout';

const SEARCH_DEBOUNCE_MS = 80;
const SEARCH_LIMIT = 100;

export function OmniSearchModal({ ctx }: { ctx: Context }) {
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
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<IndexedEntrySummary[]>([]);
  const [matched, setMatched] = useState(0);
  const [totalIndexed, setTotalIndexed] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!open) {
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const timer = setTimeout(() => {
      const currentReq = requestIdRef.current + 1;
      requestIdRef.current = currentReq;
      setLoading(true);
      setError(null);

      ctx.bridge
        .invoke('fs:query-index', {
          query,
          limit: SEARCH_LIMIT,
        })
        .then((response) => {
          if (requestIdRef.current !== currentReq) {
            return;
          }
          setEntries(response.entries);
          setMatched(response.matched);
          setTotalIndexed(response.totalIndexed);
          setElapsedMs(response.elapsedMs);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (requestIdRef.current !== currentReq) {
            return;
          }
          setError(err instanceof Error ? err.message : 'Search failed');
          setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [ctx, open, query]);

  const closeModal = useCallback(() => {
    getPhotoWallController(ctx)?.setSearchOpen(false);
  }, [ctx]);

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
      aria-label="Omni-Search"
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
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeModal();
              } else if (e.key === 'Enter' && entries.length > 0) {
                const first = entries[0];
                if (first) {
                  e.preventDefault();
                  focusEntry(first);
                }
              }
            }}
            placeholder="Search indexed files, images, archives..."
            className="flex-1 border-0 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            onClick={closeModal}
            className="cursor-pointer rounded border border-border bg-transparent px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Esc
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-1.5 text-xs text-muted-foreground">
          <span>
            {matched.toLocaleString()} / {totalIndexed.toLocaleString()} matched
          </span>
          <span>
            {loading ? 'Searching...' : `${elapsedMs.toFixed(1)} ms`}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5">
          {error ? (
            <div className="p-3.5 text-[13px] text-destructive">{error}</div>
          ) : entries.length === 0 ? (
            <div className="p-5 text-center text-[13px] text-muted-foreground">
              {loading ? 'Querying index...' : 'No matching entries found.'}
            </div>
          ) : (
            entries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => {
                  focusEntry(entry);
                }}
                className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
              >
                <span className="text-[13px] font-medium">{entry.name}</span>
                <span className="max-w-full truncate text-[11px] text-muted-foreground">
                  {entry.path}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
