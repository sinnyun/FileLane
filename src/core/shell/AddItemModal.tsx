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
  { value: 'note', label: 'Note' },
  { value: 'file', label: 'File' },
  { value: 'image', label: 'Image' },
  { value: 'archive', label: 'Archive' },
  { value: 'group', label: 'Group' },
  { value: 'folder', label: 'Folder' },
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
  const heading = isFolder ? 'Add Folder' : 'Add Node';

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(isFolder ? 'Please enter a folder name.' : 'Please enter a node name.');
      return;
    }

    const itemKind: CanvasItemKind = isFolder ? 'folder' : kind;
    const state = kernel.state.getState();
    const index = state.items.size;
    const col = index % 5;
    const row = Math.floor(index / 5);
    const trimmedPath = sourcePath.trim();

    const newItem: CanvasItem = {
      id: nextItemId(itemKind),
      kind: itemKind,
      title: trimmedTitle,
      sourcePath: trimmedPath || null,
      archiveSource: null,
      mimeType: null,
      position: { x: 80 + col * 240, y: 80 + row * 160 },
      size: { width: isFolder ? 200 : 180, height: isFolder ? 120 : 110 },
      rotation: 0,
      zIndex: index,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: { manual: true },
    };

    kernel.state.enqueueUpserts([newItem]);
    kernel.state.flush();
    kernel.state.setSelection([newItem.id], false);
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
            Close
          </button>
        </div>

        <form className="fl-modal-body" onSubmit={handleSubmit}>
          <label className="fl-field">
            <span className="fl-field-label">{isFolder ? 'Folder name' : 'Node title'}</span>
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
              placeholder={isFolder ? 'e.g. References' : 'e.g. Design Note'}
            />
          </label>

          {!isFolder && (
            <label className="fl-field">
              <span className="fl-field-label">Node type</span>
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
            <span className="fl-field-label">Path (optional)</span>
            <input
              type="text"
              className="fl-input"
              value={sourcePath}
              onChange={(event) => setSourcePath(event.target.value)}
              placeholder={isFolder ? 'e.g. /photos/references' : 'e.g. /notes/idea.md'}
            />
          </label>

          {error && <div className="fl-plugin-error">{error}</div>}

          <div className="fl-modal-actions">
            <button type="button" className="fl-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="fl-btn fl-btn-primary">
              {isFolder ? 'Create Folder' : 'Create Node'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
