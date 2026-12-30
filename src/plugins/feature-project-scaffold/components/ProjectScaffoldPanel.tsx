import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { StudioPanel } from '@core/shell/StudioPanel';
import {
  SettingsIcon,
  GridIcon,
  EyeIcon,
  ClipboardIcon,
  CopyIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderPlusIcon,

  LayersIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from '@shared/icons';
import { createEmptyIntelligenceConfig } from '@shared/domain';
import type { PublicArchiveService } from '@shared/publicArchive';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import {
  DEFAULT_SCAFFOLD_DIRS,
  applyGlobalValuesToRows,
  buildPlannedMaterialNames,
  collectDynamicSlots,
  isNativeTemplate,
  layoutValues,
  usesArchive,
  createEmptyScaffoldRow,
  parsePastedManifestRows,
} from '../logic/tableModel';
import type { ScaffoldRow } from '../types';
import { MaterialInspector } from './MaterialInspector';
import { LayoutPreview } from './LayoutPreview';
import { SlotCellInput } from './SlotCellInput';
import './ProjectScaffoldPanel.css';

function getPublicArchive(ctx: Context): PublicArchiveService | undefined {
  return ctx.get('publicArchive') as PublicArchiveService | undefined;
}

export function ProjectScaffoldToolbarButton({ ctx }: { ctx: Context }) {
  const service = ctx.projectScaffold;
  const open = useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  if (!service) return null;
  return (
    <button
      type="button"
      className={open ? 'fl-btn is-active' : 'fl-btn'}
      aria-pressed={open}
      title="打开建项脚手架与模板批量生成"
      onClick={() => service.togglePanel()}
    >
      <FolderPlusIcon size={14} />
      <span>模板建项</span>
    </button>
  );
}

export function ProjectScaffoldPanel({ ctx, embedded = false }: { ctx: Context; embedded?: boolean }) {
  const service = ctx.projectScaffold;
  const pubArchive = getPublicArchive(ctx);

  useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  useSyncExternalStore(
    (cb) => pubArchive?.subscribe(cb) ?? (() => {}),
    () =>
      pubArchive
        ? pubArchive
            .getEntries()
            .map((e) => `${e.id}:${e.updatedAt}:${e.templateSlots?.length ?? 0}`)
            .join(',')
        : '',
    () => '',
  );

  const templates = pubArchive?.getTemplates() ?? [];
  const inputRoot = useRef<HTMLDivElement>(null);
  const project = useSyncExternalStore(cb => ctx.canvasState.subscribe(cb), () => ctx.canvasState.getState().workspaceName);
  const nativeTemplates = templates.filter(isNativeTemplate);
  const cdrTemplates = templates.filter(t => !isNativeTemplate(t));
  const assets = pubArchive?.getAssets() ?? [];
  const palettes = pubArchive?.getPalettes() ?? [];

  const [selectedDirs, setSelectedDirs] = useState<string[]>([...DEFAULT_SCAFFOLD_DIRS]);
  const [initialRow] = useState(() => createEmptyScaffoldRow());
  const [rows, setRows] = useState<ScaffoldRow[]>([initialRow]);
  const [selectedId, select] = useState(initialRow.id);
  const row = rows.find(r => r.id === selectedId) ?? rows[0];
  const [globalValues, setGlobalValues] = useState<Record<string, string | number | boolean>>({});
  const [saveToProject, setSaveToProject] = useState(true);
  const [combine, setCombine] = useState(false);
  const [grid, setGrid] = useState({ columns: 2, gapX: 5, gapY: 5, margin: 10 });
  const enabled = rows.filter(row => row.enabled);
  const first = enabled[0];
  const canCombine = first && enabled.length > 1 && first.groupName && enabled.every(row =>
    usesArchive(row) && row.templateId === first.templateId && row.groupName === first.groupName
    && row.targetSubdir === first.targetSubdir);
  const [exportPreview, setExportPreview] = useState(false);

  const [pasteText, setPasteText] = useState('');
  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [summary, setSummary] = useState('');

  const dynamicSlots = useMemo(() => collectDynamicSlots(rows, templates), [rows, templates]);

  if (!service || (!embedded && !service.isOpen())) return null;

  const toggleDir = (dir: string) => {
    setSelectedDirs((prev) =>
      prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir],
    );
  };

  const updateRow = (id: string, patch: Partial<ScaffoldRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch, lastResult: undefined } : r)));
  };

  const updateRowValue = (id: string, key: string, value: string | number | boolean) => {
    setRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, lastResult: undefined, values: { ...r.values, [key]: value } } : r)),
    );
  };

  const add = (format: 'cdr'|'tracedraw') => {
    const draft = createEmptyScaffoldRow(format === 'tracedraw' ? {outputFormat:format, layout:'poster', widthMm:420, fitToA3:false} : {});
    setRows(prev => format === 'tracedraw' && prev.length === 1 && prev[0] === initialRow ? [draft] : [...prev,draft]); select(draft.id);
  };
  const duplicateRow = (row: ScaffoldRow) => {
    const id = 'row-'+crypto.randomUUID(); select(id);
    setRows((prev) => [
      ...prev,
      { ...row, id, values: { ...row.values }, lastResult: undefined },
    ]);
  };

  const handleImportPaste = () => {
    const source = rows.length === 1 && rows[0]?.outputFormat === 'tracedraw' ? rows[0] : undefined;
    const parsed = parsePastedManifestRows(pasteText, cdrTemplates[0]?.id ?? '').map(row => source
      ? { ...source, id: row.id, outputName: row.outputName, widthMm: row.widthMm, heightMm: row.heightMm,
          values: { ...source.values, ...row.values }, lastResult: undefined }
      : row);
    if (parsed.length === 0) return;
    setRows((prev) => source && source.outputName === '新物料' && !source.lastResult ? parsed : [...prev, ...parsed]);
    setPasteText('');
    select(parsed[0]!.id);
  };

  const handleApplyGlobals = () => {
    setRows(prev => prev.map(item => {
      const slots = collectDynamicSlots([item],templates);
      const allowed = Object.fromEntries(slots.filter(s => s.key in globalValues).map(s => [s.key,globalValues[s.key]!]));
      return applyGlobalValuesToRows([item],allowed)[0]!;
    }));
  };

  const toWire = (row: ScaffoldRow, index: number, projectName: string) => ({
          id: row.id,
          enabled: row.enabled,
          outputFormat: row.outputFormat,
          saveToProject: row.outputFormat === 'tracedraw' && saveToProject,
          layout: row.outputFormat === 'tracedraw' ? row.layout : undefined,
          templatePath: row.outputFormat === 'cdr' || usesArchive(row) ? templates.find(t => t.id === row.templateId)?.sourcePath ?? null : null,
          outputName: row.outputName,
          targetSubdir: row.targetSubdir,
          values: row.outputFormat === 'tracedraw' ? layoutValues(row, projectName, index) : row.values,
          widthMm: row.widthMm,
          heightMm: row.heightMm,
          dpi: row.dpi,
          fitToA3: row.fitToA3,
          groupName: row.groupName,
          paletteColors: row.paletteColors,
          exportPreview: row.outputFormat === 'cdr' && exportPreview,

  });

  const handleGenerate = async () => {
    const state = ctx.canvasState.getState();
    const epoch = ctx.canvasState.getDocumentEpoch();
    if (!state.rootPath) {
      ctx.ui.pushToast('请先打开一个项目画布，再执行批量生成', 'warning');
      return;
    }
    if (running) return;
    setRunning(true);
    setSummary('');
    setProgressText('正在准备批量生成…');
    const taskId = ctx.tasks.startTask({ category: 'other', title: '模板批量建项', total: 1 });
    const dispose = ctx.on(IPC_EVENTS.TRACEDRAW_PROGRESS, (payload) => {
      if (payload?.message) {
        setProgressText(payload.message);
        ctx.tasks.updateTask(taskId, { detail: payload.message });
      }
    });

    try {
      for (const row of rows.filter(r => r.enabled && usesArchive(r))) {
        if (!nativeTemplates.some(t => t.id === row.templateId)) throw new Error('请选择公共档案中的 TraceDraw 母版');
      }
      const response = await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE, {
        projectRoot: state.rootPath,
        grid: canCombine && combine ? grid : undefined,
        createDirs: selectedDirs,
        rows: rows.map((item,index) => toWire(item,index,state.workspaceName)),
      });

      const byRowId = new Map(response.results.map((r) => [r.rowId, r]));
      setRows((prev) => prev.map((r) => rows.includes(r) ? { ...r, lastResult: byRowId.get(r.id) } : r));

      const current = ctx.canvasState.getState();
      const successful = rows.filter((row) => row.enabled && byRowId.get(row.id)?.ok);
      if (current.rootPath === state.rootPath && epoch === ctx.canvasState.getDocumentEpoch() && successful.length) {
        const config = current.intelligence ?? createEmptyIntelligenceConfig();
        ctx.canvasState.setIntelligenceConfig({
          ...config,
          plannedMaterials: buildPlannedMaterialNames(successful, config.plannedMaterials),
        });
      }

      const firstError = response.results.find(result => !result.ok)?.error;
      const msg = `生成完成：成功 ${response.succeeded} 项，失败 ${response.failed} 项，创建目录 ${response.createdDirs.length} 个`
        + (firstError ? `。原因：${firstError}` : '');
      setSummary(msg);
      ctx.ui.pushToast(msg, response.failed > 0 ? 'warning' : 'success');
      ctx.tasks.completeTask(taskId);
    } catch (err) {
      const msg = `批量生成失败：${String(err)}`;
      setSummary(msg);
      ctx.ui.pushToast(msg, 'error');
      ctx.tasks.failTask(taskId, msg);
    } finally {
      dispose();
      setRunning(false);
      setProgressText('');
    }
  };

  const previewGrid = canCombine && combine ? grid : undefined;
  const proofRows = previewGrid ? enabled : row ? [row] : [];
  const proofRequest = { rows: proofRows.map(item => ({...toWire(item,rows.indexOf(item),project),enabled:true})), grid:previewGrid };
  const pickField = (key: string) => {
    const field = Array.from(inputRoot.current?.querySelectorAll<HTMLElement>('[data-sc-slot]') ?? []).find(el => el.dataset.scSlot === key);
    field?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  };
  return <StudioPanel embedded={embedded} ctx={ctx} panelId="project-scaffold" mode="modeless" scope="window" collapsible
    ariaLabel="模板建项" header={<div className="fl-sc-header"><FolderPlusIcon size={17}/><strong>模板建项</strong>
      <span>物料工作台</span></div>} initialSize={{width:1120,height:700}} minSize={{width:460,height:360}} onClose={() => service.closePanel()}>
    <div className="fl-sc-root">
      <div className="sc-workbench">
        <section className="sc-rail" aria-label="物料列表">
          <header className="sc-section-head"><h3><LayersIcon size={15}/>物料</h3><span className="sc-count">{rows.length}</span></header>
          <div className="sc-rail-body">
            <ol className="sc-items">{rows.map((item,i) => <li key={item.id} className={row?.id === item.id ? 'is-selected' : ''}>
              <button type="button" aria-pressed={row?.id === item.id} onClick={() => select(item.id)} title={item.outputName}
                aria-label={'选择物料 '+(i+1)+'：'+(item.outputName || '未命名')}>
                <span className={'sc-doc-icon type-'+item.outputFormat} aria-hidden="true">{item.outputFormat === 'tracedraw' && typeof item.values['主图'] === 'string' && item.values['主图']
                  ? <img src={ctx.bridge.toAssetUrl(item.values['主图'])} alt="" loading="lazy"/>
                  : item.outputFormat === 'tracedraw' && item.layout && item.layout !== 'archive' ?
                    <span className={'sc-mini mini-'+item.layout}><i/><i/><i/></span> : <FileTextIcon size={18}/>}</span>
                <span className="sc-item-name"><strong>{item.outputName || '未命名物料'}</strong><small>
                  {item.outputFormat === 'tracedraw' ? 'TraceDraw' : item.outputFormat.toUpperCase()} · {item.lastResult ?
                    item.lastResult.ok ? item.outputFormat === 'tracedraw' && !item.lastResult.outputPath ? '已新建草稿' : '已生成' : '失败' :
                    item.enabled ? '待生成' : '已停用'}
                </small></span>
              </button>
              <input type="checkbox" aria-label={'启用 '+item.outputName} checked={item.enabled}
                onChange={e => updateRow(item.id,{enabled:e.target.checked})}/>
            </li>)}</ol>
            <button className="sc-add" onClick={() => add('tracedraw')}><PlusIcon size={15}/>新增 TraceDraw 草稿</button>
            <button className="sc-add sc-secondary" onClick={() => add('cdr')}><FileTextIcon size={14}/>新增 CDR / PSD</button>
            <details className="sc-details"><summary><ClipboardIcon size={14}/>粘贴清单导入</summary>
              <label className="sc-field"><small>每行一个物料：名称、尺寸、主标题。用逗号或制表符分隔。</small>
                <textarea rows={4} aria-label="粘贴物料清单" placeholder={'签到墙,4000×2400,欢迎莅临'} value={pasteText} onChange={e => setPasteText(e.target.value)}/></label>
              <button onClick={handleImportPaste} disabled={!pasteText.trim()}><FolderInputIcon size={14}/>导入清单</button>
            </details>
            <details className="sc-details"><summary><FolderPlusIcon size={14}/>建项目录</summary>
              {DEFAULT_SCAFFOLD_DIRS.map(dir => <label key={dir} className="sc-check"><input type="checkbox" checked={selectedDirs.includes(dir)}
                onChange={() => toggleDir(dir)}/>{dir}</label>)}</details>
            {rows.length > 1 && dynamicSlots.length > 0 && <details className="sc-details"><summary><CopyIcon size={14}/>批量填充</summary>
              {dynamicSlots.map(slot => <div className="sc-field" key={slot.kind+':'+slot.key}><span>{slot.label}</span>
                <SlotCellInput slot={slot} value={globalValues[slot.key]} assets={assets} palettes={palettes}
                  onChange={next => setGlobalValues(prev => ({...prev,[slot.key]:next}))}/></div>)}
              <button type="button" onClick={handleApplyGlobals}><CopyIcon size={14}/>填充到全部物料</button></details>}
            {pubArchive && <button className="sc-library" onClick={() => pubArchive.openPanel('template')}><LayersIcon size={14}/>公共档案模板</button>}
          </div>
        </section>
        <section className="sc-center" aria-label="版式预览">
          <header className="sc-section-head"><h3><EyeIcon size={15}/>版式预览</h3><span className="sc-current-name" title={row?.outputName}>{row?.outputName}</span></header>
          {row ? <LayoutPreview ctx={ctx} row={row} rows={rows} project={project} request={proofRequest} edit={pickField}
            changeLayout={layout => {if (row.layout !== layout) updateRow(row.id,{layout,templateId:'',groupName:''});}}/> :
            <div className="sc-no-selection"><LayersIcon size={32}/><strong>尚无物料</strong><span>在左侧新增一件物料开始排版。</span></div>}
          {canCombine && <div className="sc-imposition"><label className="sc-check"><input type="checkbox" checked={combine}
            onChange={e => setCombine(e.target.checked)}/><GridIcon size={14}/>合并为单页拼版</label>
            {combine && <div className="sc-grid-fields">{([['columns','列数'],['gapX','横向间距'],['gapY','纵向间距'],['margin','页边距']] as const).map(([key,label]) =>
              <label key={key}>{label}<input type="number" step={key === 'columns' ? 1 : .5} min={key === 'columns'?1:0} value={grid[key]}
                onChange={e => {const n=Number(e.target.value);setGrid(prev => ({...prev,[key]:key==='columns'?Math.max(1,Math.floor(n)):Math.max(0,n)}));}}/></label>)}<small>间距 / 边距：mm</small></div>}</div>}
        </section>
        <section className="sc-inspector" aria-label="当前物料设置">
          <header className="sc-section-head"><h3><SettingsIcon size={15}/>当前物料</h3><div className="sc-inline">
            {row && <><button aria-label={'复制物料 '+row.outputName} title="复制当前物料" onClick={() => duplicateRow(row)}><CopyIcon size={14}/></button>
              <button aria-label={'删除物料 '+row.outputName} title="删除当前物料" onClick={() => {const i=rows.indexOf(row);
                select((rows[i+1] ?? rows[i-1])?.id ?? '');setRows(prev => prev.filter(r=>r.id!==row.id));}}><TrashIcon size={14}/></button></>}
          </div></header>
          {row && <MaterialInspector key={row.id} row={row} templates={templates} assets={assets} palettes={palettes}
            saveToProject={saveToProject} setSaveToProject={setSaveToProject} exportPreview={exportPreview} setExportPreview={setExportPreview}
            inputRoot={inputRoot} update={p=>updateRow(row.id,p)} setValue={(k,v)=>updateRowValue(row.id,k,v)}
            openTemplates={pubArchive ? () => pubArchive.openPanel('template') : undefined}/>}
        </section>
      </div>
      <footer className="fl-sc-footer">
        <span className="sc-summary" role="status">{progressText || summary || `已启用 ${enabled.length} / ${rows.length} 件物料`}</span>
        <button className="primary" disabled={running || !enabled.length} onClick={() => void handleGenerate()}><PlayIcon size={15}/>
          {running ? '生成中…' : '一键批量生成'}</button>
      </footer>
    </div>
  </StudioPanel>;
}
