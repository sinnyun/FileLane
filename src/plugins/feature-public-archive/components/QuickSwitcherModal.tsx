import { useMemo, useState } from 'react';
import {
  FilterIcon,
  FolderIcon,
  HardDriveIcon,
  InboxIcon,
  SearchIcon,
  TagIcon,
  XIcon,
} from '@shared/icons';
import { filterQuickSwitcherItems, type QuickSwitcherItem } from '../logic/assetHelpers';

export interface QuickSwitcherModalProps {
  items: readonly QuickSwitcherItem[];
  onSelect: (item: QuickSwitcherItem) => void;
  onClose: () => void;
}

function itemIcon(kind: QuickSwitcherItem['kind']) {
  switch (kind) {
    case 'folder':
      return <FolderIcon size={14} />;
    case 'smart-folder':
      return <FilterIcon size={14} />;
    case 'tag':
    case 'tag-group':
      return <TagIcon size={14} />;
    case 'vault':
      return <HardDriveIcon size={14} />;
    default:
      return <InboxIcon size={14} />;
  }
}

export function QuickSwitcherModal({ items, onSelect, onClose }: QuickSwitcherModalProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => filterQuickSwitcherItems(items, query), [items, query]);
  const safeIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="资产库快速跳转"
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
            <SearchIcon size={14} /> 快速跳转 (Ctrl+K)
          </strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        <input
          autoFocus
          type="search"
          aria-label="跳转目标"
          placeholder="搜索文件夹、智能文件夹、标签、收件箱或资产库…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && filtered[safeIndex]) {
              e.preventDefault();
              onSelect(filtered[safeIndex]!);
              onClose();
            }
          }}
        />

        <div className="fl-vault-quick-list">
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className={`fl-vault-quick-item${idx === safeIndex ? ' is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => {
                onSelect(item);
                onClose();
              }}
            >
              <span className="fl-vault-quick-label">
                {itemIcon(item.kind)}
                {item.label}
              </span>
              {item.hint && <small>{item.hint}</small>}
            </button>
          ))}
          {filtered.length === 0 && <p className="fl-vault-muted">没有匹配的跳转目标。</p>}
        </div>
      </div>
    </div>
  );
}
