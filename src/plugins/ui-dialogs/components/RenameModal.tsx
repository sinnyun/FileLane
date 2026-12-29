import {
  CheckIcon,
  LinkIcon,
  PencilIcon,
  SaveIcon,
  XIcon,
} from '@shared/icons';
import {syncDisk} from '@core/file-tools/sync';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '@core/kernel/kernel';

export interface RenameModalProps {
  kernel: FrontendKernel;
  item: CanvasItem;
  onClose: () => void;
}

function getStemEndIndex(item: CanvasItem): number {
  if (item.kind === 'folder' || item.kind === 'group') {
    return item.title.length;
  }
  const dot = item.title.lastIndexOf('.');
  return dot > 0 ? dot : item.title.length;
}

function isInvalidDiskName(name: string): boolean {
  return (
    name.includes('\0') || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..'
  );
}

export function RenameModal({ kernel, item, onClose }: RenameModalProps) {
  const [name, setName] = useState(item.title);
  const [renameOnDisk, setRenameOnDisk] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const canRenameOnDisk =
    typeof item.sourcePath === 'string' &&
    item.sourcePath.trim().length > 0 &&
    item.archiveSource === null &&
    kernel.bridge.isTauri();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.setSelectionRange(0, getStemEndIndex(item));
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [item, onClose]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const trimmed = name.trim();
    if (!trimmed) {
      setError('请输入新名称。');
      return;
    }
    if (item.metadata.locked === true) {
      setError('节点已锁定，请先解锁后再重命名。');
      return;
    }
    if (trimmed === item.title) {
      onClose();
      return;
    }

    if (renameOnDisk && canRenameOnDisk && item.sourcePath) {
      if (isInvalidDiskName(trimmed)) {
        setError('磁盘文件名不能包含 \\ / : * ? " < > | 等非法字符。');
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_RENAME_ENTRY, {
          sourcePath: item.sourcePath,
          newName: trimmed,
        });
        syncDisk(kernel.state,[{from:item.sourcePath,to:res.newPath}]);
        kernel.ui.pushToast(`已重命名文件：${trimmed}`, 'success', 2000);
        onClose();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`重命名磁盘文件失败：${msg}`);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    kernel.state.commitGraph({
      patches: [{ id: item.id, title: trimmed }],
    });
    kernel.ui.pushToast(`已重命名为「${trimmed}」`, 'success', 1800);
    onClose();
  };

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="重命名节点"
      onClick={onClose}
    >
      <div
        className="fl-modal fl-modal-compact"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <div className="fl-modal-header">
          <h2 className="fl-modal-title"><PencilIcon size={14} aria-hidden="true" /> 重命名节点</h2>
          <button type="button" className="fl-btn" onClick={onClose} disabled={submitting}>
            <XIcon size={14} aria-hidden="true" /> 关闭
          </button>
        </div>

        <form className="fl-modal-body" onSubmit={(e) => void handleSubmit(e)}>
          <label className="fl-field">
            <span className="fl-field-label">节点名称</span>
            <input
              ref={inputRef}
              type="text"
              className="fl-input"
              value={name}
              disabled={submitting}
              onChange={(event) => {
                setName(event.target.value);
                if (error) {
                  setError(null);
                }
              }}
              placeholder="输入新名称"
            />
          </label>

          {canRenameOnDisk ? (
            <label className="fl-checkbox-field">
              <input
                type="checkbox"
                checked={renameOnDisk}
                disabled={submitting}
                onChange={(event) => {
                  setRenameOnDisk(event.target.checked);
                  if (error) {
                    setError(null);
                  }
                }}
              />
              <span>同时重命名磁盘文件</span>
            </label>
          ) : null}

          {error ? <div className="fl-plugin-error">{error}</div> : null}

          <div className="fl-modal-actions">
            <button type="button" className="fl-btn" onClick={onClose} disabled={submitting}>
              <XIcon size={14} aria-hidden="true" /> 取消
            </button>
            <button type="submit" className="fl-btn fl-btn-primary" disabled={submitting}>
              <CheckIcon size={14} aria-hidden="true" /> {submitting ? '重命名中…' : '确定'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface EdgeLabelModalProps {
  kernel: FrontendKernel;
  relation: CanvasRelation;
  onClose: () => void;
}

export function EdgeLabelModal({ kernel, relation, onClose }: EdgeLabelModalProps) {
  const [label, setLabel] = useState(relation.label ?? '');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = label.trim();
    const nextLabel = trimmed.length > 0 ? trimmed : null;
    if (nextLabel === (relation.label ?? null)) {
      onClose();
      return;
    }
    const current = kernel.state.getState().relations;
    const nextRelations = new Map(current);
    const existing = nextRelations.get(relation.id);
    if (!existing) {
      onClose();
      return;
    }
    nextRelations.set(relation.id, { ...existing, label: nextLabel });
    kernel.state.commitGraph({ relations: nextRelations });
    kernel.ui.pushToast(nextLabel ? `已更新连线标签：${nextLabel}` : '已清空连线标签', 'success', 1600);
    onClose();
  };

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑连线标签"
      onClick={onClose}
    >
      <div
        className="fl-modal fl-modal-compact"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <div className="fl-modal-header">
          <h2 className="fl-modal-title"><LinkIcon size={14} aria-hidden="true" /> 编辑连线标签</h2>
          <button type="button" className="fl-btn" onClick={onClose}>
            <XIcon size={14} aria-hidden="true" /> 关闭
          </button>
        </div>

        <form className="fl-modal-body" onSubmit={handleSubmit}>
          <label className="fl-field">
            <span className="fl-field-label">标签文字（留空清除）</span>
            <input
              ref={inputRef}
              type="text"
              className="fl-input"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="例如：参考图、衍生版本"
            />
          </label>

          <div className="fl-modal-actions">
            <button type="button" className="fl-btn" onClick={onClose}>
              <XIcon size={14} aria-hidden="true" /> 取消
            </button>
            <button type="submit" className="fl-btn fl-btn-primary">
              <SaveIcon size={14} aria-hidden="true" /> 保存
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
