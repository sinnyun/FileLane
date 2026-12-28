import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { analyzedFileItem } from '@shared/analyzedFileItem';
import { createPortal } from 'react-dom';
import type { Context } from 'cordis';
import type { CanvasCoordinates } from '@core/services/ui.service';
import type { Point2D } from '@shared/domain';
import { normalizePath } from '../logic/store';
import { WORK_STAGE_LABELS, type ProjectIntelligenceApi } from '../types';
import { MaterialTrackBoard } from './MaterialTrackBoard';
import { VersionStackPeekPopover } from './VersionStackPeekPopover';

export interface LooseFile {
  relPath: string;
  name: string;
  thumbUrl?: string;
  role: string;
  temporary?: boolean;
  sourceId?: string;
}

export interface CanvasFileActions {
  drag(event: ReactPointerEvent<HTMLElement>, file: LooseFile): void;
  place(file: LooseFile, anchor: DOMRect): void;
  has(rel: string): boolean;
  remove(rel: string): void;
}

interface Props {
  ctx: Context;
  canvas?: CanvasCoordinates;
}

export function ProjectCanvasLayer({ ctx, canvas }: Props) {
  const api = ctx.get('projectIntelligence') as ProjectIntelligenceApi;
  useSyncExternalStore(api.subscribe, api.getRevision);
  if (!canvas) return null;
  const root = normalizePath(api.getSnapshot()?.rootPath ?? '').toLowerCase();
  return <Layer key={root} ctx={ctx} canvas={canvas} api={api} />;
}

type Card = LooseFile & Point2D;
const width = 180;
const height = 142;

function Layer({ ctx, canvas, api }: Required<Props> & { api: ProjectIntelligenceApi }) {
  const [cards, setCards] = useState<Card[]>([]);

  const [ghost, setGhost] = useState<(Point2D & { name: string; valid: boolean }) | null>(null);
  const [board, setBoard] = useState<(Point2D & { scale: number }) | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  const showTracks = api.getCanvasDisplayMode() === 'tracks';
  const positionBoard = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      const rect = canvas.bounds();
      if (!rect) return;
      const size = Math.min(760, rect.width * 0.72, rect.height * 1.3);
      const p = canvas.toWorld({ x: rect.right - size - 24, y: rect.top + 64 });
      const end = canvas.toWorld({ x: rect.right - 24, y: rect.top + 64 });
      setBoard({ ...p, scale: (end.x - p.x) / 760 });
    },
    [canvas],
  );

  // Keep temporary references outside the saved graph and its undo history.
  const put = (file: LooseFile, point: Point2D) => {
    setCards((prev) => [...prev.filter((c) => c.relPath !== file.relPath), { ...file, ...point }]);
    api.closeVersionPeek();
    api.inspectFile(file.relPath);
  };
  const drag = (event: ReactPointerEvent, file?: LooseFile) => {
    if (event.button !== 0 || (event.target as Element).closest('button:not([data-vpeek-file]),input')) return;
    event.stopPropagation();
    cleanup.current?.();
    const start = { x: event.clientX, y: event.clientY };
    const origin = canvas.toWorld(start);
    const pointerId = event.pointerId;
    const existing = cards.find((card) => card.relPath === file?.relPath);
    const moving = event.currentTarget.hasAttribute('data-loose-file') ? existing : undefined;
    const source = event.currentTarget
      .closest('.fl-vpeek-popover, .fl-track-board')
      ?.getBoundingClientRect();
    let active = false;
    const inside = (e: PointerEvent, rect?: DOMRect | null) =>
      !!rect &&
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    const valid = (e: PointerEvent) => inside(e, canvas.bounds()) && !inside(e, source);
    const position = (e: PointerEvent) => {
      const point = canvas.toWorld({ x: e.clientX, y: e.clientY });
      const anchor = moving ?? (file ? null : board);
      return anchor
        ? { x: anchor.x + point.x - origin.x, y: anchor.y + point.y - origin.y }
        : { x: point.x - width / 2, y: point.y - height / 2 };
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!active && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
      active = true;
      e.preventDefault();
      if (!file && board) {
        if (inside(e, canvas.bounds())) setBoard({ ...board, ...position(e) });
      } else if (moving) {
        if (valid(e)) setCards(cards.map((c) => (c === moving ? { ...c, ...position(e) } : c)));
      } else if (file) {
        setGhost({ x: e.clientX, y: e.clientY, name: file.name, valid: valid(e) });
      }
    };
    const end = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape, true);
      cleanup.current = null;
      setGhost(null);

    };
    const cancel = () => {
      end();
      if (moving) setCards(cards);
      if (!file) setBoard(board);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancel();
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      end();
      if (!active) return;
      if (file && valid(e)) put(file, position(e));
      else if (moving) setCards(cards);
      const suppress = (click: MouseEvent) => {
        if (click.detail && click.clientX === e.clientX && click.clientY === e.clientY) {
          click.stopPropagation();
          click.preventDefault();
        }
      };
      window.addEventListener('click', suppress, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', suppress, true), 0);
    };
    cleanup.current = end;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape, true);
  };
  const files: CanvasFileActions = {
    drag: (event, file) => {
      if ((event.target as Element).closest('button:not([data-vpeek-file]),input')) return;
      if(file.temporary){drag(event,file); return;}
      const snapshot = api.getSnapshot();
      const entry = snapshot?.files.find((candidate) => candidate.relPath === file.relPath);
      if (!entry || !snapshot) return;
      const sep = snapshot.rootPath.includes('\\') ? '\\' : '/';
      const path = snapshot.rootPath.replace(/[\\/]+$/, '') + sep + file.relPath.replace(/[\\/]/g, sep);
      const item = analyzedFileItem(entry, path);
      if (file.thumbUrl) {
        item.displayUrl = file.thumbUrl;
        item.loadedLod = 'lod1';
      }
      const handled = ctx.ui.startCanvasFileDrag(event, {
        sourceId: file.sourceId,
        item,
        onPlaced: () => {
          api.closeVersionPeek();
          api.inspectFile(file.relPath);
        },
      });
      if (!handled) drag(event, file);
    },
    has: (rel) => cards.some((c) => c.relPath === rel),
    remove: (rel) => setCards((prev) => prev.filter((c) => c.relPath !== rel)),
    place: (file, anchor) => {
      const rect = canvas.bounds();
      if (!rect) return;
      const top = canvas.toWorld({ x: rect.left + 12, y: rect.top + 12 });
      const bottom = canvas.toWorld({ x: rect.right - 12, y: rect.bottom - 12 });
      const right = canvas.toWorld({ x: anchor.right + 16, y: anchor.top });
      const left = canvas.toWorld({ x: anchor.left - 16, y: anchor.top });
      const x = right.x + width <= bottom.x ? right.x : left.x - width;
      put(file, {
        x: Math.max(top.x, Math.min(x, bottom.x - width)),
        y: Math.max(top.y, Math.min(right.y + cards.length * 26, bottom.y - height)),
      });
    },
  };
  return (
    <>
      {showTracks && (
        <div
          ref={positionBoard}
          className="fl-track-anchor"
          style={
            board
              ? { left: board.x, top: board.y, transform: 'scale(' + board.scale + ')' }
              : { visibility: 'hidden' }
          }
        >
          <MaterialTrackBoard ctx={ctx} files={files} onMove={drag} />
        </div>
      )}
      {cards.map((card) => {
        const info = api.getFileStatus(card.relPath);
        return (
          <article
            key={card.relPath}
            data-loose-file={card.relPath}
            className="fl-loose-file nodrag nopan"
            style={{ left: card.x, top: card.y, width, height }}
            onPointerDown={(e) => drag(e, card)}
            onClick={() => api.inspectFile(card.relPath)}
            onDoubleClick={() => void api.openFileInSystemApp(card.relPath)}
            title={card.relPath + ' · 拖动移位，双击打开'}
          >
            <header>
              <span>
                {card.role}
                {info && WORK_STAGE_LABELS[info.stage] !== card.role
                  ? ' · ' + WORK_STAGE_LABELS[info.stage]
                  : ''}
              </span>
              <button
                type="button"
                className="fl-track-mini-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  files.remove(card.relPath);
                }}
              >
                收回
              </button>
            </header>
            {card.thumbUrl ? (
              <img src={card.thumbUrl} alt="" draggable={false} />
            ) : (
              <strong>{card.name.split('.').pop()?.toUpperCase()}</strong>
            )}
            <div>{card.name}</div>
          </article>
        );
      })}
      {createPortal(
        <VersionStackPeekPopover ctx={ctx} files={files} dragging={!!ghost} />,
        document.body,
      )}
      {ghost &&
        createPortal(
          <div className="fl-version-ghost" style={{ left: ghost.x + 12, top: ghost.y + 12 }}>
            {ghost.name}
            <div>{ghost.valid ? '松开放到画布 · 保留原文件' : '拖到画布空白处'}</div>
          </div>,
          document.body,
        )}
    </>
  );
}
