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
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '12vh',
        backgroundColor: 'rgba(15, 23, 42, 0.5)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
        }}
        style={{
          width: 'min(640px, 92vw)',
          maxHeight: '70vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 12,
          border: '1px solid rgba(148, 163, 184, 0.25)',
          backgroundColor: '#0f172a',
          color: '#f8fafc',
          boxShadow: '0 24px 48px rgba(0, 0, 0, 0.45)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '12px 14px',
            borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          }}
        >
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
            style={{
              flex: 1,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: '#f8fafc',
              fontSize: 15,
            }}
          />
          <button
            type="button"
            onClick={closeModal}
            style={{
              border: '1px solid rgba(148, 163, 184, 0.3)',
              background: 'transparent',
              color: '#cbd5e1',
              borderRadius: 6,
              padding: '2px 8px',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Esc
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 14px',
            fontSize: 12,
            color: '#94a3b8',
            borderBottom: '1px solid rgba(148, 163, 184, 0.12)',
          }}
        >
          <span>
            {matched.toLocaleString()} / {totalIndexed.toLocaleString()} matched
          </span>
          <span>
            {loading ? 'Searching...' : `${elapsedMs.toFixed(1)} ms`}
          </span>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 6 }}>
          {error ? (
            <div style={{ padding: 14, color: '#fca5a5', fontSize: 13 }}>{error}</div>
          ) : entries.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: '#64748b', fontSize: 13 }}>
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
                style={{
                  width: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 2,
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: 8,
                  background: 'transparent',
                  color: '#e2e8f0',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 500 }}>{entry.name}</span>
                <span
                  style={{
                    fontSize: 11,
                    color: '#64748b',
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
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
