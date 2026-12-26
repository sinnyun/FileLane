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

function readMetaString(item: CanvasItem, key: string): string {
  const val = item.metadata[key];
  return typeof val === 'string' ? val : '';
}

function SingleItemForm({ ctx, item, lodLabel, formattedSize }: SingleItemFormProps) {
  const [titleDraft, setTitleDraft] = useState(item.title);
  const [xDraft, setXDraft] = useState(String(Math.round(item.position.x)));
  const [yDraft, setYDraft] = useState(String(Math.round(item.position.y)));
  const [wDraft, setWDraft] = useState(String(Math.round(item.size.width)));
  const [hDraft, setHDraft] = useState(String(Math.round(item.size.height)));
  const [stageDraft, setStageDraft] = useState(() => readMetaString(item, 'stage'));
  const [tagsDraft, setTagsDraft] = useState(() => readMetaString(item, 'tags'));
  const [layersDraft, setLayersDraft] = useState(() => readMetaString(item, 'layers'));
  const [refsDraft, setRefsDraft] = useState(() => readMetaString(item, 'refs'));
  const [exportDraft, setExportDraft] = useState(() => readMetaString(item, 'export'));

  const commitMetaField = (key: string, rawValue: string): void => {
    const trimmed = rawValue.trim();
    const prev = readMetaString(item, key);
    if (trimmed === prev) {
      return;
    }
    const nextMeta = { ...item.metadata };
    if (trimmed) {
      nextMeta[key] = trimmed;
    } else {
      delete nextMeta[key];
    }
    ctx.canvasState.enqueuePatches([{ id: item.id, metadata: nextMeta }]);
    ctx.canvasState.flush();
  };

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
        <span className="fl-inspector-label text-[11px] text-muted-foreground">标题</span>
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
          <span className="fl-inspector-label text-[11px] text-muted-foreground">宽度</span>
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
          <span className="fl-inspector-label text-[11px] text-muted-foreground">高度</span>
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
        <dt>MIME 类型</dt>
        <dd>{item.mimeType ?? '—'}</dd>

        {formattedSize !== null && (
          <>
            <dt>文件大小</dt>
            <dd>{formattedSize}</dd>
          </>
        )}

        <dt>源路径</dt>
        <dd className="fl-inspector-path">{item.sourcePath ?? '—'}</dd>

        {item.archiveSource && (
          <>
            <dt>压缩包</dt>
            <dd className="fl-inspector-path">{item.archiveSource.archivePath}</dd>
            <dt>压缩包条目</dt>
            <dd className="fl-inspector-path">{item.archiveSource.entryPath}</dd>
          </>
        )}
      </dl>

      <div className="flex flex-col gap-2 border-t border-border/70 pt-2.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          轨道与 Schema 字段
        </span>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">所属轨道 (stage)</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="text"
            list="fl-inspector-track-options"
            placeholder="例如：01 设计主题 / 02 延展设计"
            value={stageDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setStageDraft(e.target.value)}
            onBlur={() => commitMetaField('stage', stageDraft)}
            onKeyDown={handleKeyDown(() => commitMetaField('stage', stageDraft))}
          />
          <datalist id="fl-inspector-track-options">
            <option value="00 默认空白" />
            <option value="01 设计主题" />
            <option value="02 延展设计" />
            <option value="03 制作文件" />
            <option value="04 下单文件" />
            <option value="05 归档打包" />
          </datalist>
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">标签 (tags)</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="text"
            placeholder="例如：封面, 主视觉"
            value={tagsDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setTagsDraft(e.target.value)}
            onBlur={() => commitMetaField('tags', tagsDraft)}
            onKeyDown={handleKeyDown(() => commitMetaField('tags', tagsDraft))}
          />
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">图层 (layers)</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="text"
            placeholder="例如：背景, 人物"
            value={layersDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setLayersDraft(e.target.value)}
            onBlur={() => commitMetaField('layers', layersDraft)}
            onKeyDown={handleKeyDown(() => commitMetaField('layers', layersDraft))}
          />
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">引用 (refs)</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="text"
            placeholder="例如：moodboard.png"
            value={refsDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setRefsDraft(e.target.value)}
            onBlur={() => commitMetaField('refs', refsDraft)}
            onKeyDown={handleKeyDown(() => commitMetaField('refs', refsDraft))}
          />
        </label>
        <label className="fl-inspector-field flex flex-col gap-1">
          <span className="fl-inspector-label text-[11px] text-muted-foreground">导出格式 (export)</span>
          <input
            className="fl-inspector-input rounded border border-input bg-popover px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
            type="text"
            placeholder="例如：png, webp"
            value={exportDraft}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setExportDraft(e.target.value)}
            onBlur={() => commitMetaField('export', exportDraft)}
            onKeyDown={handleKeyDown(() => commitMetaField('export', exportDraft))}
          />
        </label>
      </div>
    </div>
  );
}

export function InspectorPanel({ ctx }: InspectorPanelProps) {
  const canvasState = useSyncExternalStore(
    (onStoreChange) => ctx.canvasState.subscribeNonViewport(onStoreChange),
    () => ctx.canvasState.getNonViewportState(),
  );
  const model = buildInspectorViewModel(canvasState);

  if (model.mode === 'empty') {
    return (
      <div className="fl-inspector-panel text-xs text-foreground">
        <dl className="fl-inspector-meta m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 font-mono text-[11px] [&>dd]:m-0 [&>dd]:truncate [&>dd]:text-foreground [&>dt]:text-muted-foreground">
          <dt>工作区</dt>
          <dd>{model.workspaceName}</dd>

          <dt>根路径</dt>
          <dd className="fl-inspector-path">{model.rootPath ?? '—'}</dd>

          <dt>画布项目</dt>
          <dd>{model.canvasItemCount.toLocaleString()}</dd>

          <dt>已索引总数</dt>
          <dd>{model.indexedTotalCount.toLocaleString()}</dd>

          <dt>扫描状态</dt>
          <dd>{model.isScanning ? '正在扫描…' : '空闲'}</dd>
        </dl>
      </div>
    );
  }

  if (model.mode === 'multiple') {
    return (
      <div className="fl-inspector-panel flex flex-col gap-2 text-xs text-foreground">
        <p className="fl-inspector-summary m-0 text-muted-foreground">已选中 {model.count} 个项目</p>
        <button
          type="button"
          className="fl-inspector-danger-btn cursor-pointer rounded-md border border-destructive/45 bg-destructive/15 px-2.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/25"
          onClick={() => ctx.emit('intent:remove-items', { ids: model.selectedIds })}
        >
          删除所选 ({model.count})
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
