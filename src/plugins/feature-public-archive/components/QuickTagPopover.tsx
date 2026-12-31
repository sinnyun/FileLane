import { useMemo, useState } from 'react';
import type { PublicArchiveEntry, TagGroup } from '@shared/domain';
import { PlusIcon, TagIcon, XIcon } from '@shared/icons';
import {
  buildTagColorMap,
  computeSelectionTagSummary,
  getRecentTags,
  recordRecentTags,
} from '../logic/tagHelpers';

export interface QuickTagPopoverProps {
  allTags: ReadonlyArray<{ key: string; count: number }>;
  tagGroups?: readonly TagGroup[];
  selectedCount: number;
  selectedEntries?: readonly PublicArchiveEntry[];
  existingTags: string[];
  onApply: (change: { addTags?: string[]; removeTags?: string[] }) => Promise<void>;
  onClose: () => void;
}

export function QuickTagPopover({
  allTags,
  tagGroups = [],
  selectedCount,
  selectedEntries,
  existingTags,
  onApply,
  onClose,
}: QuickTagPopoverProps) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentTags, setRecentTags] = useState<string[]>(() => getRecentTags());

  const colorMap = useMemo(() => buildTagColorMap(tagGroups), [tagGroups]);
  const summary = useMemo(() => {
    if (selectedEntries && selectedEntries.length > 0) {
      return computeSelectionTagSummary(selectedEntries);
    }
    return { common: existingTags, partial: [] };
  }, [selectedEntries, existingTags]);

  const commonSet = useMemo(() => new Set(summary.common), [summary.common]);
  const partialMap = useMemo(
    () => new Map(summary.partial.map((p) => [p.tag, p.count])),
    [summary.partial],
  );

  const filtered = useMemo(() => {
    const q = input.trim().toLowerCase();
    const list = q
      ? allTags.filter((t) => t.key.toLowerCase().includes(q))
      : allTags;
    return list.slice(0, 50);
  }, [allTags, input]);

  const trimmed = input.trim();
  const exactExists = Boolean(trimmed) && allTags.some((t) => t.key === trimmed);
  const safeIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  const toggle = async (tag: string) => {
    const cleaned = tag.trim();
    if (busy || !cleaned) return;
    setBusy(true);
    try {
      if (commonSet.has(cleaned)) {
        await onApply({ removeTags: [cleaned] });
      } else {
        await onApply({ addTags: [cleaned] });
        setRecentTags(recordRecentTags([cleaned]));
      }
      setInput('');
      setActiveIndex(0);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="快速打标签"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="fl-vault-modal fl-vault-quick-pop" onClick={(e) => e.stopPropagation()}>
        <div className="fl-vault-modal-header">
          <strong>
            <TagIcon size={14} /> 快速标签 · {selectedCount} 项
          </strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        <input
          autoFocus
          type="search"
          aria-label="搜索或新建标签"
          placeholder="输入标签名，↑↓ 选择，回车添加/切换…"
          value={input}
          disabled={busy}
          onChange={(e) => {
            setInput(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (trimmed && !exactExists && filtered.length === 0) {
                void toggle(trimmed);
              } else if (filtered[safeIndex]) {
                void toggle(filtered[safeIndex]!.key);
              } else if (trimmed) {
                void toggle(trimmed);
              }
            }
          }}
        />

        {trimmed && !exactExists && (
          <button
            type="button"
            className="fl-bw-btn fl-bw-btn-accent"
            disabled={busy}
            onClick={() => void toggle(trimmed)}
          >
            <PlusIcon size={13} />
            新建并添加「{trimmed}」
          </button>
        )}

        {!trimmed && recentTags.length > 0 && (
          <div className="fl-vault-quick-recent">
            <span className="fl-vault-mini-label">最近使用</span>
            <div className="fl-pa-tags">
              {recentTags.map((tag) => {
                const active = commonSet.has(tag);
                const dotColor = colorMap.get(tag);
                return (
                  <button
                    key={`r-${tag}`}
                    type="button"
                    className="fl-bw-btn"
                    aria-pressed={active}
                    disabled={busy}
                    onClick={() => void toggle(tag)}
                  >
                    {dotColor && (
                      <span className="fl-vault-dot" style={{ backgroundColor: dotColor }} />
                    )}
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="fl-vault-quick-list">
          {filtered.map((tag, idx) => {
            const isCommon = commonSet.has(tag.key);
            const partialCount = partialMap.get(tag.key);
            const dotColor = colorMap.get(tag.key);
            return (
              <button
                key={tag.key}
                type="button"
                className={`fl-vault-quick-item${isCommon || idx === safeIndex ? ' is-active' : ''}`}
                disabled={busy}
                aria-pressed={isCommon}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => void toggle(tag.key)}
              >
                <span className="fl-vault-quick-label">
                  {dotColor && (
                    <span className="fl-vault-dot" style={{ backgroundColor: dotColor }} />
                  )}
                  {tag.key}
                </span>
                <small>
                  {isCommon
                    ? '已添加'
                    : partialCount
                      ? `部分 (${partialCount}/${selectedCount})`
                      : tag.count}
                </small>
              </button>
            );
          })}
          {filtered.length === 0 && !trimmed && (
            <p className="fl-vault-muted">暂无标签，直接输入名称并回车创建。</p>
          )}
        </div>
      </div>
    </div>
  );
}
