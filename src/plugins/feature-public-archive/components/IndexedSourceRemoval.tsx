import { useEffect, useRef, useState } from 'react';
import { CheckIcon, MinusIcon, XIcon } from '@shared/icons';
import type { AssetSourceRoot } from '@shared/domain';

export type IndexedSourceRemovalTarget = {
  vaultId: string;
  source: AssetSourceRoot & { count: number };
};

/** A source is a subscription to original files, not a physical directory owned by FileLane. */
export function IndexedSourceRemoval({
  target,
  returnFocusTo,
  onRemove,
  onCancel,
}: {
  target: IndexedSourceRemovalTarget;
  returnFocusTo: HTMLElement | null;
  onRemove: (target: IndexedSourceRemovalTarget) => Promise<void>;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const prior = returnFocusTo ?? document.activeElement;
    if (typeof el.showModal === 'function') el.showModal();
    else el.setAttribute('open', '');
    cancelButton.current?.focus();
    return () => {
      if (el.open && typeof el.close === 'function') el.close();
      queueMicrotask(() => {
        if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true });
      });
    };
  }, [returnFocusTo]);

  const cancel = () => {
    if (!locked.current) onCancel();
  };
  const confirm = async () => {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError('');
    try {
      await onRemove(target);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      locked.current = false;
      setPending(false);
    }
  };
  const source = target.source;
  return (
    <dialog
      ref={dialog}
      className="fl-bw-modal fl-eagle-confirm"
      aria-label="移除索引目录"
      aria-modal="true"
      aria-busy={pending}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      }}
    >
      <h3>
        <MinusIcon size={16} /> 移除索引目录
      </h3>
      <p>
        从当前资产库移除此来源和它的索引记录，并停止自动扫描。原始文件及文件夹不会被移动或删除（包括
        Eagle 原资源库）。
      </p>
      <dl>
        <dt>索引目录</dt>
        <dd>{source.name}</dd>
        <dt>原始位置</dt>
        <dd>{source.rootPath ?? '未记录原始位置'}</dd>
        <dt>当前素材索引</dt>
        <dd>{source.count.toLocaleString()} 项</dd>
      </dl>
      <p>
        移除也会清除对应素材在本库中的标签、评分、索引与 AI
        整理结果。之后可重新添加原目录，但本库附加的整理信息不会自动恢复。
      </p>
      {error && <p role="alert">{error}</p>}
      {pending && <p role="status">正在停止索引并移除记录，请稍候…</p>}
      <div className="fl-bw-modal-actions">
        <button type="button" ref={cancelButton} disabled={pending} onClick={cancel}>
          <XIcon size={14} />
          取消
        </button>
        <button
          type="button"
          className="is-primary"
          disabled={pending}
          onClick={() => void confirm()}
        >
          <CheckIcon size={14} />
          仅移除索引
        </button>
      </div>
    </dialog>
  );
}
