import { FolderPlusIcon, PlusIcon, LayersIcon, XIcon } from '@shared/icons';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CanvasItem, CanvasItemKind } from '@shared/domain';
import type { FrontendKernel } from '../kernel/kernel';

export type AddItemMode = 'folder' | 'node';

export interface AddItemModalProps {
  kernel: FrontendKernel;
  mode: AddItemMode | null;
  onClose: () => void;
}

const NODE_KIND_OPTIONS: Array<{ value: CanvasItemKind; label: string }> = [
  { value: 'note', label: '笔记' },
  { value: 'file', label: '文件' },
  { value: 'image', label: '图片' },
  { value: 'archive', label: '压缩包' },
  { value: 'group', label: '分组' },
  { value: 'folder', label: '文件夹' },
];

let manualItemCounter = 0;

function nextItemId(kind: CanvasItemKind): string {
  manualItemCounter += 1;
  return `${kind}-${Date.now()}-${manualItemCounter}`;
}

export function AddItemModal({ kernel, mode, onClose }: AddItemModalProps) {
  const [title, setTitle] = useState('');
  const [sourcePath, setSourcePath] = useState('');
  const [kind, setKind] = useState<CanvasItemKind>(mode === 'folder' ? 'folder' : 'note');
  const [error, setError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!mode) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const frame = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [mode, onClose]);

  if (!mode) {
    return null;
  }

  const isFolder = mode === 'folder';
  const heading = isFolder ? '新建文件夹' : '新建节点';

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(isFolder ? '请输入文件夹名称。' : '请输入节点名称。');
      return;
    }

    const itemKind: CanvasItemKind = isFolder ? 'folder' : kind;
    const state = kernel.state.getState();
    const index = state.items.size;
    const col = index % 5;
    const row = Math.floor(index / 5);
    const trimmedPath = sourcePath.trim();

    const isLazyLocalFolder = itemKind === 'folder' && trimmedPath.length > 0;
    const newItem: CanvasItem = {
      id: nextItemId(itemKind),
      kind: itemKind,
      title: trimmedTitle,
      sourcePath: trimmedPath || null,
      archiveSource: null,
      mimeType: null,
      position: { x: 80 + col * 240, y: 80 + row * 160 },
      size: { width: isLazyLocalFolder ? 360 : isFolder ? 200 : 180, height: isLazyLocalFolder ? 280 : isFolder ? 120 : 110 },
      rotation: 0,
      zIndex: index,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: isLazyLocalFolder
        ? { manual: true, lazyDirectory: true, collapsed: true, scanRevision: 0 }
        : { manual: true },
    };

    kernel.state.enqueueUpserts([newItem]);
    kernel.state.flush();
    kernel.state.setSelection([newItem.id], false);
    kernel.ui.pushToast(isFolder ? `已创建文件夹：${trimmedTitle}` : `已创建节点：${trimmedTitle}`, 'success', 2000);
    onClose();
  };

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      onClick={onClose}
    >
      <div
        className="fl-modal fl-modal-compact"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <div className="fl-modal-header">
          <h2 className="fl-modal-title">{heading}</h2>
          <button type="button" className="fl-btn" onClick={onClose}>
            <XIcon size={14} />关闭
          </button>
        </div>

        <form className="fl-modal-body" onSubmit={handleSubmit}>
          <label className="fl-field">
            <span className="fl-field-label">{isFolder ? '文件夹名称' : '节点标题'}</span>
            <input
              ref={titleInputRef}
              type="text"
              className="fl-input"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (error) {
                  setError(null);
                }
              }}
              placeholder={isFolder ? '例如：参考资料' : '例如：设计笔记'}
            />
          </label>

          {!isFolder && (
            <label className="fl-field">
              <span className="fl-field-label"><LayersIcon size={14} />节点类型</span>
              <select
                className="fl-select fl-input"
                value={kind}
                onChange={(event) => setKind(event.target.value as CanvasItemKind)}
              >
                {NODE_KIND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="fl-field">
            <span className="fl-field-label">路径（可选）</span>
            <input
              type="text"
              className="fl-input"
              value={sourcePath}
              onChange={(event) => setSourcePath(event.target.value)}
              placeholder={isFolder ? '例如：/photos/references' : '例如：/notes/idea.md'}
            />
          </label>

          {error && <div className="fl-plugin-error">{error}</div>}

          <div className="fl-modal-actions">
            <button type="button" className="fl-btn" onClick={onClose}>
              <XIcon size={14} />取消
            </button>
            <button type="submit" className="fl-btn fl-btn-primary">
              {isFolder ? <FolderPlusIcon size={14} /> : <PlusIcon size={14} />}{isFolder ? '创建文件夹' : '创建节点'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
