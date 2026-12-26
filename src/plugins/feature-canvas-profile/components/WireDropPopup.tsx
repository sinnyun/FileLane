import { useEffect, useMemo, useRef, useState } from 'react';
import type { CanvasItemKind, CanvasRelationKind, Point2D } from '@shared/domain';
import {
  getWireDropCandidates,
  type InteractionProfile,
  type WireDropCandidate,
} from '../logic/profile';
import './CanvasProfile.css';

const RELATION_KIND_COLORS: Record<CanvasRelationKind, string> = {
  link: '#60a5fa',
  reference: '#fbbf24',
  contains: '#34d399',
  derived: '#c084fc',
};

const KIND_BADGE_MAP: Record<CanvasItemKind, string> = {
  image: 'IMG',
  file: 'DOC',
  folder: 'DIR',
  group: 'GRP',
  note: 'TXT',
  archive: 'ZIP',
};

function NodeKindIcon({ kind }: { kind: CanvasItemKind; size?: number }) {
  return (
    <span style={{ fontSize: 10, fontWeight: 700, opacity: 0.8 }} aria-hidden="true">
      {KIND_BADGE_MAP[kind] ?? 'ITEM'}
    </span>
  );
}

export interface PendingWireDrop {
  sourceNodeId: string;
  sourceHandle: string | null;
  handleType: 'source' | 'target';
  screenPos: Point2D;
  flowPos: Point2D;
  stageRect?: { left: number; top: number; right: number; bottom: number } | null;
}

export interface WireDropPopupProps {
  pending: PendingWireDrop;
  profile: InteractionProfile;
  sourceTitle: string;
  stageRect?: { left: number; top: number; right: number; bottom: number } | null;
  onSelect: (candidate: WireDropCandidate) => void;
  onCancel: () => void;
}

const POPUP_WIDTH = 292;
const POPUP_ESTIMATED_HEIGHT = 320;

function clampToViewport(
  pos: Point2D,
  stageRect?: { left: number; top: number; right: number; bottom: number } | null,
): { left: number; top: number } {
  const minLeft = stageRect ? stageRect.left + 12 : 12;
  const minTop = stageRect ? stageRect.top + 12 : 12;
  const maxRight =
    stageRect && stageRect.right > stageRect.left
      ? stageRect.right
      : typeof window !== 'undefined' && window.innerWidth > 0
        ? window.innerWidth
        : 1280;
  const maxBottom =
    stageRect && stageRect.bottom > stageRect.top
      ? stageRect.bottom
      : typeof window !== 'undefined' && window.innerHeight > 0
        ? window.innerHeight
        : 720;

  const maxLeft = Math.max(minLeft, maxRight - POPUP_WIDTH - 12);
  const maxTop = Math.max(minTop, maxBottom - POPUP_ESTIMATED_HEIGHT - 12);
  return {
    left: Math.max(minLeft, Math.min(pos.x, maxLeft)),
    top: Math.max(minTop, Math.min(pos.y, maxTop)),
  };
}

export function WireDropPopup({
  pending,
  profile,
  sourceTitle,
  stageRect,
  onSelect,
  onCancel,
}: WireDropPopupProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const candidates = useMemo(
    () => getWireDropCandidates(profile, query),
    [profile, query],
  );

  const safeActiveIndex =
    candidates.length === 0 ? 0 : Math.min(activeIndex, candidates.length - 1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) {
        return;
      }
      onCancel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onCancel]);

  const { left, top } = clampToViewport(pending.screenPos, stageRect);
  const relationColor = RELATION_KIND_COLORS[profile.defaultRelationKind];

  const handleKindIcon = (kind: CanvasItemKind) => <NodeKindIcon kind={kind} size={14} />;

  return (
    <div
      ref={panelRef}
      className="fl-rf-wiredrop nodrag nopan"
      data-testid="wire-drop-popup"
      role="dialog"
      aria-label="连线释放候选节点"
      style={{ left: `${left}px`, top: `${top}px`, width: `${POPUP_WIDTH}px` }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="fl-rf-wiredrop-header">
        <span className="fl-rf-wiredrop-title">
          {pending.handleType === 'source' ? '连接到新节点' : '从新节点连入'}
        </span>
        <span
          className="fl-rf-wiredrop-rel-badge"
          style={{ borderColor: relationColor, color: relationColor }}
        >
          {profile.shortLabel} · {profile.defaultRelationKind}
        </span>
      </div>
      <div className="fl-rf-wiredrop-source" title={sourceTitle}>
        {pending.handleType === 'source' ? '起点' : '终点'}：{sourceTitle}
      </div>
      <input
        ref={inputRef}
        type="text"
        className="fl-rf-wiredrop-search"
        placeholder="搜索节点类型… (↑↓ / Enter)"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((prev) =>
              candidates.length === 0 ? 0 : (prev + 1) % candidates.length,
            );
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((prev) =>
              candidates.length === 0
                ? 0
                : (prev - 1 + candidates.length) % candidates.length,
            );
          } else if (event.key === 'Enter') {
            event.preventDefault();
            const picked = candidates[safeActiveIndex];
            if (picked) {
              onSelect(picked);
            }
          }
        }}
      />
      <div className="fl-rf-wiredrop-list" role="listbox">
        {candidates.length === 0 ? (
          <div className="fl-rf-wiredrop-empty">没有匹配的节点类型</div>
        ) : (
          candidates.map((candidate, idx) => (
            <button
              key={candidate.kind}
              type="button"
              role="option"
              aria-selected={idx === safeActiveIndex}
              data-candidate-kind={candidate.kind}
              className={
                idx === safeActiveIndex
                  ? 'fl-rf-wiredrop-item is-active'
                  : 'fl-rf-wiredrop-item'
              }
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => onSelect(candidate)}
            >
              <span className={`fl-rf-wiredrop-icon fl-rf-folder-tile-icon--${candidate.kind}`}>
                {handleKindIcon(candidate.kind)}
              </span>
              <span className="fl-rf-wiredrop-meta">
                <span className="fl-rf-wiredrop-item-label">
                  {candidate.label}
                  {candidate.recommended ? (
                    <span className="fl-rf-wiredrop-rec">推荐</span>
                  ) : null}
                </span>
                <span className="fl-rf-wiredrop-item-desc">{candidate.description}</span>
              </span>
            </button>
          ))
        )}
      </div>
      <div className="fl-rf-wiredrop-footer">
        <span>Esc 取消</span>
        <span>单步可撤销</span>
      </div>
    </div>
  );
}
