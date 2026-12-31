import { CopyIcon, FolderInputIcon, LinkIcon, XIcon } from '@shared/icons';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  paths: readonly string[];
  destination: string;
  archive?: boolean;
  copyLabel?: string;
  onCopy: () => void;
  onAlternative: () => void;
  onCancel: () => void;
};

export function DropChoice({
  paths,
  destination,
  archive,
  copyLabel,
  onCopy,
  onAlternative,
  onCancel,
}: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prior = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true });
    };
  }, []);
  const title = archive ? '选择入库方式' : '选择文件操作';
  const first = paths[0]?.split(/[\\/]/).pop();
  return createPortal(
    <div
      className="fl-bw-modal-backdrop fl-drop-choice"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className="fl-bw-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Tab') {
            e.preventDefault();
            const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[(i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
          }
        }}
      >
        <h3>{title}</h3>
        <small>
          {first}
          {paths.length > 1 && ` 等 ${paths.length} 项`}
        </small>
        <small>目标：{destination}</small>
        <small>
          {archive
            ? '复制会保存独立副本。链接只记录原路径，移动或删除原文件会使链接失效。'
            : '复制保留原文件。移动会改变原文件的位置。'}
        </small>
        <div className="fl-bw-modal-actions">
          <button type="button" ref={cancel} onClick={onCancel}>
            <XIcon size={14} />
            取消
          </button>
          <button type="button" onClick={onAlternative}>
            {archive ? <LinkIcon size={14} /> : <FolderInputIcon size={14} />}
            {archive ? '链接入库' : '移动到此处'}
          </button>
          <button type="button" className="is-primary" onClick={onCopy}>
            <CopyIcon size={14} />
            {copyLabel ?? (archive ? '复制入库' : '复制到此处')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
