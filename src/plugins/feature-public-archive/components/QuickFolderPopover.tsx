import { useMemo, useState } from 'react';
import type { VirtualFolder } from '@shared/domain';
import { FolderIcon, FolderPlusIcon, XIcon } from '@shared/icons';

export interface QuickFolderPopoverProps {
  folders: ReadonlyArray<{ folder: VirtualFolder; depth: number; breadcrumb: string }>;
  selectedCount: number;
  existingFolderIds: string[];
  onApply: (change: { addFolderIds?: string[]; removeFolderIds?: string[] }) => Promise<void>;
  onCreateFolder?: (name: string) => Promise<void>;
  onClose: () => void;
}

export function QuickFolderPopover({
  folders,
  selectedCount,
  existingFolderIds,
  onApply,
  onCreateFolder,
  onClose,
}: QuickFolderPopoverProps) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const existingSet = useMemo(() => new Set(existingFolderIds), [existingFolderIds]);

  const filtered = useMemo(() => {
    const q = input.trim().toLowerCase();
    return q
      ? folders.filter((f) => f.breadcrumb.toLowerCase().includes(q))
      : folders;
  }, [folders, input]);

  const toggle = async (folderId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      if (existingSet.has(folderId)) {
        await onApply({ removeFolderIds: [folderId] });
      } else {
        await onApply({ addFolderIds: [folderId] });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="快速归类到虚拟文件夹"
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
            <FolderIcon size={14} /> 归类到文件夹 · {selectedCount} 项
          </strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        <input
          autoFocus
          type="search"
          aria-label="搜索虚拟文件夹"
          placeholder="搜索文件夹名，回车归类第一项…"
          value={input}
          disabled={busy}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && filtered[0]) {
              e.preventDefault();
              void toggle(filtered[0].folder.id);
            }
          }}
        />

        {input.trim() && onCreateFolder && !folders.some((f) => f.folder.name === input.trim()) && (
          <button
            type="button"
            className="fl-bw-btn"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onCreateFolder(input.trim())
                .then(() => setInput(''))
                .finally(() => setBusy(false));
            }}
          >
            <FolderPlusIcon size={13} />
            新建文件夹「{input.trim()}」
          </button>
        )}

        <div className="fl-vault-quick-list">
          {filtered.map(({ folder, breadcrumb }) => {
            const active = existingSet.has(folder.id);
            return (
              <button
                key={folder.id}
                type="button"
                className={`fl-vault-quick-item${active ? ' is-active' : ''}`}
                disabled={busy}
                aria-pressed={active}
                onClick={() => void toggle(folder.id)}
              >
                <span>{breadcrumb}</span>
                <small>{active ? '已归类' : '加入'}</small>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <p className="fl-vault-muted">没有匹配的虚拟文件夹。</p>
          )}
        </div>
      </div>
    </div>
  );
}
