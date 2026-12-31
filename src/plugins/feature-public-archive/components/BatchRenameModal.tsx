import { useMemo, useState } from 'react';
import type { PublicArchiveEntry } from '@shared/domain';
import type { BatchRenameRequest } from '@shared/protocol';
import { PencilIcon, XIcon } from '@shared/icons';
import { formatRenameTemplate } from '../logic/assetHelpers';

export interface BatchRenameModalProps {
  entries: readonly PublicArchiveEntry[];
  onRename: (req: BatchRenameRequest) => Promise<void>;
  onClose: () => void;
}

export function BatchRenameModal({ entries, onRename, onClose }: BatchRenameModalProps) {
  const [template, setTemplate] = useState('{title}_{seq}');
  const [startIndex, setStartIndex] = useState(1);
  const [padWidth, setPadWidth] = useState(3);
  const [renameFiles, setRenameFiles] = useState(false);
  const [busy, setBusy] = useState(false);

  const previews = useMemo(
    () =>
      entries.map((entry, idx) => ({
        id: entry.id,
        oldTitle: entry.title,
        newTitle: formatRenameTemplate(template, entry, idx, startIndex, padWidth),
      })),
    [entries, template, startIndex, padWidth],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!template.trim() || busy) return;
    setBusy(true);
    try {
      await onRename({
        ids: entries.map((en) => en.id),
        template: template.trim(),
        startIndex,
        padWidth,
        renameManagedFiles: renameFiles,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="批量重命名"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        className="fl-vault-modal fl-vault-modal-wide"
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-vault-modal-header">
          <strong>
            <PencilIcon size={14} /> 批量重命名（{entries.length} 项）
          </strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        <label className="fl-vault-field">
          <span>命名模板（可用 {'{title}'} / {'{seq}'} / {'{date}'} / {'{ext}'} / {'{category}'}）</span>
          <input
            autoFocus
            required
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            placeholder="例如：海报_{date}_{seq}"
          />
        </label>

        <div className="fl-vault-field-row">
          <label className="fl-vault-field">
            <span>起始编号</span>
            <input
              type="number"
              min={0}
              value={startIndex}
              onChange={(e) => setStartIndex(Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <label className="fl-vault-field">
            <span>编号位数</span>
            <input
              type="number"
              min={1}
              max={8}
              value={padWidth}
              onChange={(e) => setPadWidth(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
            />
          </label>
        </div>

        <label className="fl-vault-checkbox">
          <input
            type="checkbox"
            checked={renameFiles}
            onChange={(e) => setRenameFiles(e.target.checked)}
          />
          <span>同时重命名托管区内的磁盘文件（索引式原地文件保持不动）</span>
        </label>

        <div className="fl-vault-rename-preview">
          {previews.slice(0, 20).map((p) => (
            <div key={p.id} className="fl-vault-rename-row">
              <span>{p.oldTitle}</span>
              <small>→</small>
              <strong>{p.newTitle || '（空）'}</strong>
            </div>
          ))}
          {previews.length > 20 && (
            <small className="fl-vault-muted">… 其余 {previews.length - 20} 项省略预览</small>
          )}
        </div>

        <div className="fl-vault-modal-footer">
          <button type="button" className="fl-bw-btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="fl-bw-btn fl-bw-btn-accent" disabled={busy || !template.trim()}>
            应用重命名
          </button>
        </div>
      </form>
    </div>
  );
}
