import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { EyeIcon, FileTextIcon, GridIcon, ImageIcon, LayoutGridIcon, MinusIcon, PlusIcon, RotateCwIcon, SettingsIcon, ChevronDownIcon } from '@shared/icons';
import { IPC_COMMANDS, type TraceDrawBatchGenerateRequest, type TraceDrawBatchGenerateRow } from '@shared/protocol';
import { MAX_ROSTER_ROWS } from '../logic/rosterImport';
import './BatchLivePreview.css';

type Grid = NonNullable<TraceDrawBatchGenerateRequest['grid']>;
type Request = Pick<TraceDrawBatchGenerateRequest, 'rows' | 'grid'>;
type Mode = 'single' | 'sheet';
type Result = { key: string; attempt: number; url?: string; error?: string };

interface Props {
  ctx: Context;
  rows: TraceDrawBatchGenerateRow[];
  selectedId: string;
  grid: Grid;
  automatic: boolean;
  setAutomatic: (v: boolean) => void;
  updateGrid: (p: Partial<Grid>) => void;
}

const PREVIEW_DEBOUNCE_MS = 250;
const validRow = (row?: TraceDrawBatchGenerateRow): row is TraceDrawBatchGenerateRow =>
  !!row && row.outputFormat === 'tracedraw' &&
  (row.layout !== 'archive' || !!row.templatePath);

export function previewAutoColumns(count: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(count)));
}

/** Keep the preview's eligibility consistent with native batch_grid. */
export function previewCanImpose(rows: readonly TraceDrawBatchGenerateRow[]): boolean {
  const enabled = rows.filter(row => row.enabled);
  const first = enabled[0];
  return !!first?.templatePath && !!first.groupName && enabled.length <= MAX_ROSTER_ROWS &&
    enabled.every(row => validRow(row) && row.templatePath === first.templatePath &&
      row.groupName === first.groupName && row.targetSubdir === first.targetSubdir);
}

export function BatchLivePreview({ ctx, rows, selectedId, grid, automatic, setAutomatic, updateGrid }: Props) {
  const [mode, setMode] = useState<Mode>('single');
  const [zoom, setZoom] = useState(100);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const [imageRatio, setImageRatio] = useState<{ url: string; ratio: number }>();

  const generation = useRef(0);
  // A long render must not create one native TraceDraw process per keystroke.
  // Queued requests check their generation and only the newest one is started.
  const queue = useRef<Promise<void>>(Promise.resolve());

  const enabled = rows.filter(row => row.enabled);
  const selected = rows.find(row => row.id === selectedId);
  const singleAvailable = validRow(selected);
  const sheetAvailable = previewCanImpose(rows);
  const autoColumns = previewAutoColumns(enabled.length);
  const effectiveGrid = automatic ? { ...grid, columns: autoColumns } : grid;
  useEffect(() => {
    if (automatic && grid.columns !== autoColumns) updateGrid({ columns: autoColumns });
  }, [automatic, grid.columns, autoColumns, updateGrid]);

  const request: Request | undefined = mode === 'sheet'
    ? sheetAvailable ? { rows: enabled, grid: effectiveGrid } : undefined
    : singleAvailable ? { rows: [{ ...selected, enabled: true }] } : undefined;
  const key = request ? JSON.stringify(request) : '';
  const current = result?.key === key && result.attempt === attempt;
  const pending = !!key && !current;
  const url = key ? result?.url : undefined;
  const error = current ? result?.error : undefined;

  useEffect(() => {
    const serial = ++generation.current;
    if (!key) return;
    const timeout = window.setTimeout(() => {
      queue.current = queue.current.catch(() => {}).then(async () => {
        if (generation.current !== serial) return;
        try {
          const png = await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT, JSON.parse(key) as Request);
          if (generation.current !== serial) return;
          if (!png?.startsWith('data:image/png;base64,')) throw new Error('实际校样需要桌面端 TraceDraw');
          setResult({ key, attempt, url: png });
        } catch (e) {
          if (generation.current !== serial) return;
          setResult(previous => ({ key, attempt, url: previous?.url, error: e instanceof Error ? e.message : String(e) }));
        }
      });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timeout);
      ++generation.current;
    };
  }, [ctx, key, attempt]);

  const naturalRatio = imageRatio?.url === url ? imageRatio?.ratio : undefined;
  const columns = Math.max(1, Math.min(effectiveGrid.columns, enabled.length));
  const lineCount = Math.ceil(enabled.length / columns);
  const unavailable = mode === 'sheet'
    ? '整页校样需要已启用的同一母版、样式组及输出目录。'
    : selected?.outputFormat && selected.outputFormat !== 'tracedraw'
      ? '当前格式暂不支持实际校样。' : '选择一件有效的 TraceDraw 物料后显示实际校样。';
  const summary = mode === 'sheet'
    ? sheetAvailable ? String(enabled.length) + ' 件 · ' + columns + ' 列 × ' + lineCount + ' 行' : unavailable
    : singleAvailable ? selected.outputName || '单件校样' : unavailable;
  const fieldChange = (field: keyof Grid, raw: string) => {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    updateGrid({ [field]: field === 'columns' ? Math.max(1, Math.min(MAX_ROSTER_ROWS, Math.floor(value))) : Math.max(0, Math.min(10000, value)) });
  };
  return <section className="sc-live-preview" aria-label="实时校样">
    <div className="sc-live-header">
      <h3><EyeIcon size={15}/>实时校样</h3>
      <div className="sc-live-badge"><span className={pending ? 'is-pending' : ''}/>{pending ? '更新中' : error ? '需重试' : 'TraceDraw'}</div>
    </div>
    <div className="sc-live-toolbar">
      <div className="sc-live-tools" role="group" aria-label="校样范围">
        <button type="button" aria-label="单件预览" aria-pressed={mode === 'single'} onClick={() => setMode('single')}><FileTextIcon size={14}/>单件</button>
        <button type="button" aria-label="整页预览" aria-pressed={mode === 'sheet'} disabled={!sheetAvailable} title={!sheetAvailable ? '需要同一母版、样式组及输出目录' : '实际渲染整页'} onClick={() => setMode('sheet')}><LayoutGridIcon size={14}/>整页</button>
      </div>
      <div className="sc-live-tools" role="group" aria-label="校样缩放">
        <button type="button" aria-label="缩小预览" disabled={zoom <= 50 || !url} onClick={() => setZoom(v => Math.max(50, v - 25))}><MinusIcon size={13}/></button>
        <button type="button" aria-label="适应画布" title="适应画布" disabled={!url} onClick={() => setZoom(100)}><GridIcon size={13}/>{zoom}%</button>
        <button type="button" aria-label="放大预览" disabled={zoom >= 250 || !url} onClick={() => setZoom(v => Math.min(250, v + 25))}><PlusIcon size={13}/></button>
      </div>
    </div>
    <div className="sc-live-viewport" aria-busy={pending}>
      {url ? <img className="sc-live-proof" src={url} alt="TraceDraw 实际预览" onLoad={e => {
        const { naturalWidth, naturalHeight } = e.currentTarget;
        if (naturalWidth && naturalHeight) setImageRatio({ url, ratio: naturalWidth / naturalHeight });
      }} style={naturalRatio ? { width: 'min(' + zoom * .88 + 'cqw, ' + zoom * .82 * naturalRatio + 'cqh)' }
        : { maxWidth: zoom * .88 + 'cqw', maxHeight: zoom * .82 + 'cqh' }}/> :
        <div className="sc-live-empty">
          <ImageIcon size={32}/><strong>{pending ? '正在渲染实际校样…' : '尚无校样'}</strong>
          <span>{pending ? '自动更新，无需手动生成项目文件' : error ? '渲染未成功，请重试' : unavailable}</span>
        </div>}
      {pending && url && <div className="sc-live-overlay">更新中 · 显示上次校样</div>}
    </div>
    <div className="sc-live-caption" aria-live="polite">
      {error ? <div className="sc-live-error" role="alert"><span>{url ? '更新失败，保留上次校样：' : ''}{error}</span>
        <button type="button" onClick={() => setAttempt(n => n + 1)}><RotateCwIcon size={14}/>重试</button></div> :
        pending ? '更新中 · ' + summary : summary}
    </div>
    <details className="sc-live-settings">
      <summary aria-label="拼版设置"><SettingsIcon size={15}/>拼版设置<ChevronDownIcon size={14}/></summary>
      <label className="sc-live-auto"><input type="checkbox" checked={automatic} aria-label="自动列数" onChange={e => setAutomatic(e.target.checked)}/>自动列数</label>
      <div className="sc-live-fields">
        {([['columns','列数'],['gapX','横向间距'],['gapY','纵向间距'],['margin','页边距']] as const).map(([field,label]) =>
          <label key={field}>{label}<input type="number" min={field === 'columns' ? 1 : 0} max={field === 'columns' ? MAX_ROSTER_ROWS : 10000}
            step={field === 'columns' ? 1 : .5} aria-label={label} value={effectiveGrid[field]}
            disabled={field === 'columns' && automatic} onChange={e => fieldChange(field,e.target.value)}/></label>)}
      </div>
      <small>间距与边距使用毫米（mm）</small>
    </details>
  </section>;
}
