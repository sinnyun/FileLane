import { ArrowRightIcon, CopyIcon, FolderKanbanIcon, RotateCwIcon, XIcon } from '@shared/icons';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatFileDate, formatFileSize } from '../file-browser/logic/format';

export type ConflictChoice = 'replace' | 'keepBoth' | 'merge' | 'skip' | 'cancel';

export interface ConflictInfo {
  targetPath: string;
  canReplace: boolean;
  canMerge: boolean;
  isDir: boolean;
  srcSize?: number;
  dstSize?: number;
  srcMtime?: number;
  dstMtime?: number;
  remainingCount?: number;
}

export function TransferConflictDialog({
  conflict,
  onResolve,
}: {
  conflict: ConflictInfo;
  onResolve: (choice: ConflictChoice, applyAll: boolean) => void;
}) {
  const [applyAll, setApplyAll] = useState(false);
  const skipBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prior = document.activeElement;
    skipBtnRef.current?.focus();
    return () => {
      if (prior instanceof HTMLElement && prior.isConnected) {
        prior.focus({ preventScroll: true });
      }
    };
  }, []);

  const formatMeta = (size?: number, mtime?: number) => {
    const parts: string[] = [];
    if (!conflict.isDir && typeof size === 'number') parts.push(formatFileSize(size));
    if (typeof mtime === 'number' && mtime > 0) parts.push(formatFileDate(mtime));
    return parts.join(' · ') || '—';
  };

  return createPortal(
    <div
      className="fl-bw-modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onResolve('skip', false);
      }}
    >
      <div
        className="fl-bw-modal"
        role="dialog"
        aria-modal="true"
        aria-label="同名文件冲突"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            onResolve('skip', false);
          }
        }}
      >
        <h3>{conflict.isDir ? '目标已存在同名文件夹' : '目标已存在同名文件'}</h3>
        <small title={conflict.targetPath}>{conflict.targetPath}</small>

        {!conflict.isDir && (
          <dl className="fl-bw-preview-meta" style={{ marginTop: 8, marginBottom: 8 }}>
            <dt>源文件</dt>
            <dd>{formatMeta(conflict.srcSize, conflict.srcMtime)}</dd>
            <dt>目标现有</dt>
            <dd>{formatMeta(conflict.dstSize, conflict.dstMtime)}</dd>
          </dl>
        )}

        {(conflict.remainingCount ?? 0) > 0 && (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              margin: '8px 0',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={applyAll}
              onChange={(e) => setApplyAll(e.target.checked)}
            />
            对本次传输剩余 {conflict.remainingCount} 项冲突应用相同操作
          </label>
        )}

        <div className="fl-bw-modal-actions" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button type="button" onClick={() => onResolve('cancel', false)}>
            <XIcon size={14} aria-hidden="true" /> 取消剩余
          </button>
          <button ref={skipBtnRef} type="button" onClick={() => onResolve('skip', applyAll)}>
            <ArrowRightIcon size={14} aria-hidden="true" /> 跳过
          </button>
          <button type="button" onClick={() => onResolve('keepBoth', applyAll)}>
            <CopyIcon size={14} aria-hidden="true" /> 保留两者
          </button>
          {conflict.canMerge && (
            <button
              type="button"
              className="is-primary"
              onClick={() => onResolve('merge', applyAll)}
            >
              <FolderKanbanIcon size={14} aria-hidden="true" /> 合并文件夹
            </button>
          )}
          {conflict.canReplace && (
            <button
              type="button"
              className="is-primary"
              onClick={() => onResolve('replace', applyAll)}
            >
              <RotateCwIcon size={14} aria-hidden="true" /> 覆盖
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
