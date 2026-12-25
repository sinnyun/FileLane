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
    <div className="fl-inspector-section flex flex-col gap-2.5 text-xs text-foreground">
      <div className="fl-inspector-row fl-inspector-badges flex items-center gap-1.5">
        <span className="fl-inspector-badge rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] uppercase text-secondary-foreground">
          {item.kind}
        </span>
        <span className="fl-inspector-badge fl-inspector-badge--lod rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] text-primary">
          {lodLabel}
        </span>
      </div>

      <label className="fl-inspector-field flex flex-col gap-1">
        <span className="fl-inspector-label text-[11px] text-muted-foreground">Title</span>
        <input
          className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
          type="text"
          value={titleDraft}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setTitleDraft(e.target.value)}
          onBlur={(_e: FocusEvent<HTMLInputElement>) => commitTitle()}
          onKeyDown={handleKeyDown(commitTitle)}
        />
      </label>

      <div className="fl-inspector-grid grid grid-cols-2 gap-2">
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">X</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="number"
            value={xDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setXDraft(e.target.value)}
            onBlur={commitPosition}
            onKeyDown={handleKeyDown(commitPosition)}
          />
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">Y</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="number"
            value={yDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setYDraft(e.target.value)}
            onBlur={commitPosition}
            onKeyDown={handleKeyDown(commitPosition)}
          />
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">Width</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="number"
            min={16}
            value={wDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setWDraft(e.target.value)}
            onBlur={commitSize}
            onKeyDown={handleKeyDown(commitSize)}
          />
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">Height</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="number"
            min={16}
            value={hDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setHDraft(e.target.value)}
            onBlur={commitSize}
            onKeyDown={handleKeyDown(commitSize)}
          />
        </label>
      </div>

      <dl className="fl-inspector-meta m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[11px] [&>dd]:m-0 [&>dd]:truncate [&>dd]:text-foreground [&>dt]:text-muted-foreground">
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
      <div className="fl-inspector-panel text-xs text-foreground">
        <dl className="fl-inspector-meta m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 font-mono text-[11px] [&>dd]:m-0 [&>dd]:truncate [&>dd]:text-foreground [&>dt]:text-muted-foreground">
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
      <div className="fl-inspector-panel flex flex-col gap-2 text-xs text-foreground">
        <p className="fl-inspector-summary m-0 text-muted-foreground">{model.count} items selected</p>
        <button
          type="button"
          className="fl-inspector-danger-btn cursor-pointer rounded-md border border-destructive/45 bg-destructive/15 px-2.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/25"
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
