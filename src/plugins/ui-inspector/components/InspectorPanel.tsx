import { useState, useSyncExternalStore, type ChangeEvent, type FocusEvent, type KeyboardEvent } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { buildInspectorViewModel, parseNumericInput } from '../logic/inspector';

interface InspectorPanelProps {
  ctx: Context;
}

interface SingleItemFormProps {
  ctx: Context;
  item: CanvasItem;
  lodLabel: string;
  formattedSize: string | null;
}

function SingleItemForm({ ctx, item, lodLabel, formattedSize }: SingleItemFormProps) {
  const [titleDraft, setTitleDraft] = useState(item.title);
  const [xDraft, setXDraft] = useState(String(Math.round(item.position.x)));
  const [yDraft, setYDraft] = useState(String(Math.round(item.position.y)));
  const [wDraft, setWDraft] = useState(String(Math.round(item.size.width)));
  const [hDraft, setHDraft] = useState(String(Math.round(item.size.height)));

  const commitTitle = (): void => {
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(item.title);
      return;
    }
    if (trimmed !== item.title) {
      ctx.canvasState.enqueuePatches([{ id: item.id, title: trimmed }]);
      ctx.canvasState.flush();
    }
  };

  const commitPosition = (): void => {
    const nextX = parseNumericInput(xDraft, Math.round(item.position.x));
    const nextY = parseNumericInput(yDraft, Math.round(item.position.y));
    setXDraft(String(nextX));
    setYDraft(String(nextY));
    if (nextX !== item.position.x || nextY !== item.position.y) {
      ctx.emit('intent:move-items', {
        moves: [{ id: item.id, position: { x: nextX, y: nextY } }],
      });
    }
  };

  const commitSize = (): void => {
    const nextW = parseNumericInput(wDraft, Math.round(item.size.width), 16);
    const nextH = parseNumericInput(hDraft, Math.round(item.size.height), 16);
    setWDraft(String(nextW));
    setHDraft(String(nextH));
    if (nextW !== item.size.width || nextH !== item.size.height) {
      ctx.emit('intent:resize-items', {
        resizes: [{ id: item.id, size: { width: nextW, height: nextH } }],
      });
    }
  };

  const handleKeyDown = (commit: () => void) => (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
      commit();
    }
  };

  return (
    <div className="fl-inspector-section">
      <div className="fl-inspector-row fl-inspector-badges">
        <span className="fl-inspector-badge">{item.kind}</span>
        <span className="fl-inspector-badge fl-inspector-badge--lod">{lodLabel}</span>
      </div>

      <label className="fl-inspector-field">
        <span className="fl-inspector-label">Title</span>
        <input
          className="fl-inspector-input"
          type="text"
          value={titleDraft}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setTitleDraft(e.target.value)}
          onBlur={(_e: FocusEvent<HTMLInputElement>) => commitTitle()}
          onKeyDown={handleKeyDown(commitTitle)}
        />
      </label>

      <div className="fl-inspector-grid">
        <label className="fl-inspector-field">
          <span className="fl-inspector-label">X</span>
          <input
            className="fl-inspector-input"
            type="number"
            value={xDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setXDraft(e.target.value)}
            onBlur={commitPosition}
            onKeyDown={handleKeyDown(commitPosition)}
          />
        </label>
        <label className="fl-inspector-field">
          <span className="fl-inspector-label">Y</span>
          <input
            className="fl-inspector-input"
            type="number"
            value={yDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setYDraft(e.target.value)}
            onBlur={commitPosition}
            onKeyDown={handleKeyDown(commitPosition)}
          />
        </label>
        <label className="fl-inspector-field">
          <span className="fl-inspector-label">Width</span>
          <input
            className="fl-inspector-input"
            type="number"
            min={16}
            value={wDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setWDraft(e.target.value)}
            onBlur={commitSize}
            onKeyDown={handleKeyDown(commitSize)}
          />
        </label>
        <label className="fl-inspector-field">
          <span className="fl-inspector-label">Height</span>
          <input
            className="fl-inspector-input"
            type="number"
            min={16}
            value={hDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setHDraft(e.target.value)}
            onBlur={commitSize}
            onKeyDown={handleKeyDown(commitSize)}
          />
        </label>
      </div>

      <dl className="fl-inspector-meta">
        <dt>MIME Type</dt>
        <dd>{item.mimeType ?? '—'}</dd>

        {formattedSize !== null && (
          <>
            <dt>File Size</dt>
            <dd>{formattedSize}</dd>
          </>
        )}

        <dt>Source Path</dt>
        <dd className="fl-inspector-path">{item.sourcePath ?? '—'}</dd>

        {item.archiveSource && (
          <>
            <dt>Archive</dt>
            <dd className="fl-inspector-path">{item.archiveSource.archivePath}</dd>
            <dt>Archive Entry</dt>
            <dd className="fl-inspector-path">{item.archiveSource.entryPath}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

export function InspectorPanel({ ctx }: InspectorPanelProps) {
  const canvasState = useSyncExternalStore(
    (onStoreChange) => ctx.canvasState.subscribe(onStoreChange),
    () => ctx.canvasState.getState(),
  );
  const model = buildInspectorViewModel(canvasState);

  if (model.mode === 'empty') {
    return (
      <div className="fl-inspector-panel">
        <dl className="fl-inspector-meta">
          <dt>Workspace</dt>
          <dd>{model.workspaceName}</dd>

          <dt>Root Path</dt>
          <dd className="fl-inspector-path">{model.rootPath ?? '—'}</dd>

          <dt>Canvas Items</dt>
          <dd>{model.canvasItemCount.toLocaleString()}</dd>

          <dt>Indexed Total</dt>
          <dd>{model.indexedTotalCount.toLocaleString()}</dd>

          <dt>Scan Status</dt>
          <dd>{model.isScanning ? 'Scanning…' : 'Idle'}</dd>
        </dl>
      </div>
    );
  }

  if (model.mode === 'multiple') {
    return (
      <div className="fl-inspector-panel">
        <p className="fl-inspector-summary">{model.count} items selected</p>
        <button
          type="button"
          className="fl-inspector-danger-btn"
          onClick={() => ctx.emit('intent:remove-items', { ids: model.selectedIds })}
        >
          Delete Selected ({model.count})
        </button>
      </div>
    );
  }

  const { item } = model;
  const formKey = `${item.id}:${item.title}:${item.position.x}:${item.position.y}:${item.size.width}:${item.size.height}`;

  return (
    <div className="fl-inspector-panel">
      <SingleItemForm
        key={formKey}
        ctx={ctx}
        item={item}
        lodLabel={model.lodLabel}
        formattedSize={model.formattedSize}
      />
    </div>
  );
}
