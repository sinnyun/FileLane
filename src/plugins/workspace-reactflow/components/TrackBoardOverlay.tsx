import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  getFormatBadge,
  isAudioItem,
  isColorSwatchItem,
  isVersionStackItem,
  LATTICE_STAGE_TRACKS,
  parseSwatchColors,
  parseVersionEntries,
} from './nodes/helpers';
import { NodeKindIcon } from './nodes/BaseCanvasNode';

export interface TrackBoardOverlayProps {
  items: ReadonlyMap<string, CanvasItem>;
  relations: ReadonlyMap<string, CanvasRelation>;
  onClose: () => void;
  onAddToTrack: (stage: string) => void;
  onAdvanceStage: (itemId: string) => void;
  onBranchItem: (itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
  onSelectItem: (itemId: string) => void;
  onOpenQuickPeek: (itemId: string, mode: 'folder' | 'version', x: number, y: number) => void;
}

interface WirePath {
  id: string;
  d: string;
  primary: boolean;
}

function buildRoundedOrthogonalPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.abs(dy) < 2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midX = (x1 + x2) / 2;
  const r = Math.min(10, Math.abs(midX - x1), Math.abs(dy) / 2);
  const dirX = dx >= 0 ? 1 : -1;
  const dirY = dy >= 0 ? 1 : -1;
  return [
    `M ${x1} ${y1}`,
    `L ${midX - dirX * r} ${y1}`,
    `Q ${midX} ${y1} ${midX} ${y1 + dirY * r}`,
    `L ${midX} ${y2 - dirY * r}`,
    `Q ${midX} ${y2} ${midX + dirX * r} ${y2}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

/**
 * Lattice canonical 6-stage TrackContainer workspace (`00 默认空白` → `05 归档打包`).
 *
 * Matches `lattice_2/code.html` & `lattice_9/code.html`:
 * - Translucent vertical stage tracks sitting directly on the dot-grid canvas
 * - Renders REAL specialized cards inside each track (dog-ear doc, version stack,
 *   color swatch, audio bar, image card, folder snapshot, minimal file card)
 * - 6×14px left/right edge ports with rounded 90° orthogonal SVG wires behind cards (`z-0`)
 * - Floating context menu beside the clicked card (advance / branch / remove)
 */
export function TrackBoardOverlay({
  items,
  relations,
  onClose,
  onAddToTrack,
  onAdvanceStage,
  onBranchItem,
  onRemoveItem,
  onSelectItem,
  onOpenQuickPeek,
}: TrackBoardOverlayProps) {
  const [doubleColByTrack, setDoubleColByTrack] = useState<Record<string, boolean>>({});
  const [focusedTrack, setFocusedTrack] = useState<string | null>(null);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [wires, setWires] = useState<WirePath[]>([]);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const inPortRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const outPortRefs = useRef<Map<string, HTMLSpanElement>>(new Map());

  const buckets = new Map<string, CanvasItem[]>();
  const childCountByFolder = new Map<string, number>();
  for (const stage of LATTICE_STAGE_TRACKS) {
    buckets.set(stage, []);
  }
  for (const item of items.values()) {
    if (item.parentGroupId) {
      childCountByFolder.set(item.parentGroupId, (childCountByFolder.get(item.parentGroupId) ?? 0) + 1);
    }
    const raw = typeof item.metadata.stage === 'string' ? item.metadata.stage.trim() : '';
    const key = LATTICE_STAGE_TRACKS.includes(raw) ? raw : LATTICE_STAGE_TRACKS[0]!;
    buckets.get(key)?.push(item);
  }

  const recomputeWires = useCallback(() => {
    const container = canvasRef.current;
    if (!container) {
      return;
    }
    const baseRect = container.getBoundingClientRect();
    const nextWires: WirePath[] = [];

    for (const rel of relations.values()) {
      const outEl = outPortRefs.current.get(rel.sourceId);
      const inEl = inPortRefs.current.get(rel.targetId);
      if (!outEl || !inEl) {
        continue;
      }
      const r1 = outEl.getBoundingClientRect();
      const r2 = inEl.getBoundingClientRect();
      const x1 = r1.left + r1.width / 2 - baseRect.left + container.scrollLeft;
      const y1 = r1.top + r1.height / 2 - baseRect.top + container.scrollTop;
      const x2 = r2.left + r2.width / 2 - baseRect.left + container.scrollLeft;
      const y2 = r2.top + r2.height / 2 - baseRect.top + container.scrollTop;
      const primary = rel.kind === 'derived' || rel.kind === 'link';
      nextWires.push({
        id: rel.id,
        d: buildRoundedOrthogonalPath(x1, y1, x2, y2),
        primary,
      });
    }
    setWires(nextWires);
  }, [relations]);

  useLayoutEffect(() => {
    const id = window.requestAnimationFrame(recomputeWires);
    return () => window.cancelAnimationFrame(id);
  }, [recomputeWires]);

  useEffect(() => {
    const onResize = () => recomputeWires();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [recomputeWires]);

  const activeItem = activeCardId ? items.get(activeCardId) : undefined;
  const activeStageIndex = activeItem
    ? Math.max(
        0,
        LATTICE_STAGE_TRACKS.indexOf(
          typeof activeItem.metadata.stage === 'string'
            ? activeItem.metadata.stage
            : LATTICE_STAGE_TRACKS[0]!,
        ),
      )
    : 0;

  const handleCardClick = (card: CanvasItem, e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onSelectItem(card.id);
    if (activeCardId === card.id) {
      setActiveCardId(null);
      setMenuPos(null);
      return;
    }
    const container = canvasRef.current;
    const cardEl = cardRefs.current.get(card.id);
    if (container && cardEl) {
      const br = container.getBoundingClientRect();
      const cr = cardEl.getBoundingClientRect();
      const left = Math.min(
        Math.max(8, cr.left - br.left + container.scrollLeft + 10),
        Math.max(8, container.scrollWidth - 204),
      );
      const top = Math.max(8, cr.bottom - br.top + container.scrollTop + 6);
      setMenuPos({ left, top });
    }
    setActiveCardId(card.id);
  };

  const renderRichCardBody = (card: CanvasItem) => {
    const badge = getFormatBadge(card);

    // 1. Dog-ear document card
    if (card.kind === 'note') {
      const text =
        (typeof card.metadata.content === 'string' && card.metadata.content) ||
        (typeof card.metadata.summary === 'string' && card.metadata.summary) ||
        '双击编辑文档摘要…';
      return (
        <div className="fl-tb-doc">
          <span className="fl-tb-doc-flap" aria-hidden="true" />
          <div className="fl-tb-doc-top">
            <NodeKindIcon kind="note" size={12} />
            {badge ? (
              <span
                className="fl-rf-folder-list-badge"
                style={{ background: badge.bg, color: badge.fg }}
              >
                {badge.label}
              </span>
            ) : null}
          </div>
          <p className="fl-tb-doc-excerpt">{text}</p>
          <div className="fl-tb-card-label truncate">{card.title}</div>
        </div>
      );
    }

    // 2. Version stack card (vertical 3-layer deck)
    if (isVersionStackItem(card)) {
      const versions = parseVersionEntries(card);
      const activeVerId =
        typeof card.metadata.activeVersionId === 'string'
          ? card.metadata.activeVersionId
          : versions[0]?.id;
      const activeVer = versions.find((v) => v.id === activeVerId) ?? versions[0];
      return (
        <div
          className="fl-tb-vstack"
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            onOpenQuickPeek(card.id, 'version', r.right + 10, r.top);
          }}
        >
          <div className="fl-tb-vstack-cover" style={{ background: activeVer?.color || '#004369' }}>
            <span>{activeVer?.label ?? 'v1'}</span>
          </div>
          <div className="fl-tb-vstack-meta">
            <span className="inline-flex items-center gap-1">
              <LayersIcon size={10} />
              {versions.length || 1} 版本
            </span>
            <span className="truncate">{card.title}</span>
          </div>
        </div>
      );
    }

    // 3. Color swatch card
    if (isColorSwatchItem(card)) {
      const swatches = parseSwatchColors(card).slice(0, 4);
      return (
        <div className="fl-tb-swatch">
          <div className="fl-tb-swatch-grid">
            {swatches.map((s, i) => (
              <span key={`${s.hex}-${i}`} style={{ background: s.hex }} title={s.hex} />
            ))}
          </div>
          <div className="fl-tb-card-label truncate">{card.title}</div>
        </div>
      );
    }

    // 4. Audio bar card
    if (isAudioItem(card)) {
      return (
        <div className="fl-tb-audio">
          <span className="fl-tb-audio-btn">▶</span>
          <div className="fl-tb-audio-bars" aria-hidden="true">
            <span style={{ height: '40%' }} />
            <span style={{ height: '80%' }} />
            <span style={{ height: '55%' }} />
            <span style={{ height: '95%' }} />
            <span style={{ height: '45%' }} />
            <span style={{ height: '70%' }} />
          </div>
          <div className="fl-tb-card-label truncate">{card.title}</div>
        </div>
      );
    }

    // 5. Image preview card
    if (card.kind === 'image') {
      return (
        <div className="fl-tb-image">
          <div className="fl-tb-image-box">
            {card.displayUrl ? (
              <img src={card.displayUrl} alt={card.title} draggable={false} />
            ) : (
              <NodeKindIcon kind="image" size={18} />
            )}
            {badge ? (
              <span
                className="fl-rf-folder-tile-badge"
                style={{ background: badge.bg, color: badge.fg }}
              >
                {badge.label}
              </span>
            ) : null}
          </div>
          <div className="fl-tb-card-label truncate">{card.title}</div>
        </div>
      );
    }

    // 6. Folder snapshot card (distinct container snapshot, NOT generic row)
    if (card.kind === 'folder' || card.kind === 'group') {
      const cnt = childCountByFolder.get(card.id) ?? 0;
      return (
        <div
          className="fl-tb-folder-snap"
          onDoubleClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            onOpenQuickPeek(card.id, 'folder', r.right + 10, r.top);
          }}
        >
          <div className="fl-tb-folder-head">
            <FolderIcon size={13} />
            <span className="truncate flex-1">{card.title}/</span>
            <span className="fl-rf-track-count">{cnt}</span>
          </div>
          <div className="fl-tb-folder-mini-grid" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      );
    }

    // 7. Minimal file card
    return (
      <div className="fl-tb-file">
        <div className="fl-tb-file-top">
          <NodeKindIcon kind={card.kind} size={14} />
          {badge ? (
            <span
              className="fl-rf-folder-list-badge"
              style={{ background: badge.bg, color: badge.fg }}
            >
              {badge.label}
            </span>
          ) : null}
        </div>
        <div className="fl-tb-card-label truncate">{card.title}</div>
      </div>
    );
  };

  return (
    <div
      className="fl-rf-track-board"
      data-testid="track-board-overlay"
      role="region"
      aria-label="6 阶段统一轨道视图"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => {
        setActiveCardId(null);
        setMenuPos(null);
      }}
    >
      <div className="fl-rf-track-board-topbar">
        <div className="fl-rf-track-board-title">
          <strong>6 阶段空间轨道</strong>
          <span className="fl-rf-track-board-sub">00 默认空白 → 05 归档打包 · 圆角正交连线</span>
        </div>
        <div className="fl-rf-track-board-actions">
          <button
            type="button"
            className="fl-rf-btn-xs"
            onClick={() => onAddToTrack(LATTICE_STAGE_TRACKS[0]!)}
          >
            + 新建文件到空白轨道
          </button>
          <button type="button" className="fl-rf-btn-xs" onClick={onClose}>
            <XIcon size={12} />
            返回自由画布
          </button>
        </div>
      </div>

      <div className="fl-tb-canvas" ref={canvasRef} onScroll={recomputeWires}>
        {/* Rounded 90° orthogonal SVG wires layer (z-0 behind cards) */}
        <svg className="fl-tb-wires" aria-hidden="true">
          <defs>
            <marker
              id="fl-tb-arrow-primary"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--primary, #004369)" />
            </marker>
            <marker
              id="fl-tb-arrow-secondary"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--muted-foreground, #9aa4b2)" />
            </marker>
          </defs>
          {wires.map((w) => (
            <path
              key={w.id}
              d={w.d}
              fill="none"
              stroke={w.primary ? 'var(--primary, #004369)' : 'var(--muted-foreground, #9aa4b2)'}
              strokeWidth={w.primary ? 1.75 : 1.25}
              strokeOpacity={w.primary ? 0.85 : 0.6}
              markerEnd={
                w.primary ? 'url(#fl-tb-arrow-primary)' : 'url(#fl-tb-arrow-secondary)'
              }
            />
          ))}
        </svg>

        <div className="fl-rf-track-columns">
          {LATTICE_STAGE_TRACKS.map((stage) => {
            const list = buckets.get(stage) ?? [];
            const isFocused = focusedTrack === stage;
            const isReceded = focusedTrack !== null && !isFocused;
            const isDouble = doubleColByTrack[stage] === true;
            const num = stage.slice(0, 2);
            const name = stage.slice(3);

            return (
              <section
                key={stage}
                className={[
                  'fl-rf-track-col',
                  isFocused ? 'is-focused' : '',
                  isReceded ? 'is-receded' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <header className="fl-rf-track-header">
                  <span className="fl-rf-track-num">{num}</span>
                  <span className="fl-rf-track-name truncate">{name}</span>
                  <span className="fl-rf-track-count">{list.length}</span>
                  <button
                    type="button"
                    className={isDouble ? 'fl-rf-track-icon-btn is-active' : 'fl-rf-track-icon-btn'}
                    title="切换单/双列布局"
                    onClick={() => {
                      setDoubleColByTrack((prev) => ({ ...prev, [stage]: !prev[stage] }));
                      window.requestAnimationFrame(recomputeWires);
                    }}
                  >
                    ⊞
                  </button>
                  <button
                    type="button"
                    className={isFocused ? 'fl-rf-track-icon-btn is-active' : 'fl-rf-track-icon-btn'}
                    title={isFocused ? '退出轨道聚焦' : '聚焦此轨道'}
                    onClick={() => {
                      setFocusedTrack(isFocused ? null : stage);
                      window.requestAnimationFrame(recomputeWires);
                    }}
                  >
                    ◎
                  </button>
                </header>

                <div className={isDouble ? 'fl-rf-track-list is-double' : 'fl-rf-track-list'}>
                  {list.length === 0 ? (
                    <button
                      type="button"
                      className="fl-rf-track-empty-btn"
                      onClick={() => onAddToTrack(stage)}
                    >
                      + 添加文件
                    </button>
                  ) : (
                    list.map((card) => {
                      const isSelected = activeCardId === card.id;
                      return (
                        <div
                          key={card.id}
                          ref={(el) => {
                            if (el) {
                              cardRefs.current.set(card.id, el);
                            } else {
                              cardRefs.current.delete(card.id);
                            }
                          }}
                          className={isSelected ? 'fl-tb-card is-selected' : 'fl-tb-card'}
                          onClick={(e) => handleCardClick(card, e)}
                        >
                          <span
                            ref={(el) => {
                              if (el) {
                                inPortRefs.current.set(card.id, el);
                              } else {
                                inPortRefs.current.delete(card.id);
                              }
                            }}
                            className="fl-tb-port fl-tb-port--in"
                            aria-hidden="true"
                          />
                          {renderRichCardBody(card)}
                          <span
                            ref={(el) => {
                              if (el) {
                                outPortRefs.current.set(card.id, el);
                              } else {
                                outPortRefs.current.delete(card.id);
                              }
                            }}
                            className="fl-tb-port fl-tb-port--out"
                            aria-hidden="true"
                          />
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>

        {/* Floating contextual menu beside the clicked card */}
        {activeItem && menuPos ? (
          <div
            className="fl-tb-ctx-menu"
            style={{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="fl-tb-ctx-head">
              <span className="truncate">{activeItem.title}</span>
              <span className="fl-rf-track-num">0{activeStageIndex}</span>
            </div>
            <button
              type="button"
              disabled={activeStageIndex >= LATTICE_STAGE_TRACKS.length - 1}
              onClick={() => {
                onAdvanceStage(activeItem.id);
                setActiveCardId(null);
                setMenuPos(null);
              }}
            >
              → 推进到下一阶段
            </button>
            <button
              type="button"
              onClick={() => {
                onBranchItem(activeItem.id);
                setActiveCardId(null);
                setMenuPos(null);
              }}
            >
              ⑂ 复制创建分支
            </button>
            <button
              type="button"
              className="is-danger"
              onClick={() => {
                onRemoveItem(activeItem.id);
                setActiveCardId(null);
                setMenuPos(null);
              }}
            >
              × 移除此文件
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
